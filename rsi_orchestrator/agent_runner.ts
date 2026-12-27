import {ChildProcess, spawn} from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {appendImageAttachmentsToPrompt, DecodedImage} from "./base64_images";
import {runGeminiApi} from "./gemini_runner";
import {TaskLogger} from "./parallel_logger";
import {runT3} from "./t3_runner";

export {appendImageAttachmentsToPrompt, TaskLogger};

export type AgentBackend =
  | "claude"
  | "agy"
  | "claude-long-thread"
  | "agy-long-thread"
  | "ollama"
  | "gemini-api"
  | "t3";

export interface ToolUseRecord {
  name: string;
  input: unknown;
}

export interface AgentOptions {
  cwd?: string;
  timeoutMs?: number;
  model?: string;
  allowedTools?: string[];
  backend?: AgentBackend;
  dangerouslySkipPermissions?: boolean;
  debug?: boolean;
  logger?: TaskLogger;
  onActivity?: (detail?: string) => void;
  onToolUse?: (toolUse: ToolUseRecord) => void;
  sessionId?: string;
  resumeSession?: boolean;
  signal?: AbortSignal;
  onChild?: (child: ChildProcess) => void;
  images?: DecodedImage[];
}

export interface AgentResult {
  text: string;
  model: string | undefined;
  costUsd: number | undefined;
  toolUses: ToolUseRecord[];
  durationSeconds?: number;
  sessionId?: string;
  totalTokens?: number;
}

export type AgentRunner = (prompt: string, options?: AgentOptions) => Promise<AgentResult>;

export const DEFAULT_AGENT_TIMEOUT_MS = 10 * 60 * 1000;

const RATE_LIMIT_MESSAGE_PATTERN = new RegExp(
  [
    "rate.?limit",
    "quota.?(?:exceeded|reached)",
    "resource.?exhausted",
    "(?:session|usage|5-hour|weekly|spending)\\s+limit",
    "hit\\s+your\\s+limit",
    "limit\\s+reached",
    "out\\s+of\\s+extra\\s+usage",
  ].join("|"),
  "i",
);

export function isRateLimitMessage(message: string): boolean {
  return RATE_LIMIT_MESSAGE_PATTERN.test(message);
}

/**
 * Unified error thrown when an agent runner CLI fails.
 * `isRateLimited` flags whether the error is due to session limits, quotas, or 429 status.
 * `isCancelled` flags whether execution was aborted/cancelled via signal or process stop.
 */
export class AgentError extends Error {
  public readonly isRateLimited: boolean;
  public readonly isCancelled: boolean;

  constructor(
    message: string,
    public readonly apiErrorStatus?: number,
    public readonly backend?: AgentBackend,
    isCancelled = false,
  ) {
    super(message);
    Object.setPrototypeOf(this, AgentError.prototype);
    this.name = "AgentError";
    this.isCancelled = isCancelled;
    this.isRateLimited = !isCancelled && (apiErrorStatus === 429 || isRateLimitMessage(message));
  }
}

const activeChildProcesses = new Set<ChildProcess>();
const detachedChildProcessIds = new Set<number>();

/**
 * Terminates a tracked child process, signaling its entire process group if it was spawned
 * detached on a POSIX platform so subprocesses (e.g. context fetches) are also stopped.
 */
export function terminateChildProcess(
  child: ChildProcess,
  signal: NodeJS.Signals = "SIGTERM",
  isDetached = child.pid !== undefined && detachedChildProcessIds.has(child.pid),
): void {
  if (isDetached && child.pid !== undefined) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      // Fall back to signaling the direct child if the process group has already exited
    }
  }
  try {
    child.kill(signal);
  } catch {
    // ignore
  }
}

/**
 * Registers an active agent child process in the global tracking registry.
 * Returns an unregister cleanup function.
 */
export function registerActiveChildProcess(
  child: ChildProcess,
  options?: {detached?: boolean},
): () => void {
  activeChildProcesses.add(child);
  const childProcessId = child.pid;
  if (options?.detached && childProcessId !== undefined) {
    detachedChildProcessIds.add(childProcessId);
  }
  const cleanup = () => {
    activeChildProcesses.delete(child);
    if (childProcessId !== undefined) {
      detachedChildProcessIds.delete(childProcessId);
    }
  };
  child.once("close", cleanup);
  child.once("exit", cleanup);
  return cleanup;
}

/**
 * Sends a termination signal (default: SIGTERM) to all currently running agent child processes.
 * Returns the number of processes signaled.
 */
export function stopAllActiveAgents(signal: NodeJS.Signals = "SIGTERM"): number {
  let count = 0;
  for (const child of Array.from(activeChildProcesses)) {
    terminateChildProcess(child, signal);
    count++;
  }
  activeChildProcesses.clear();
  detachedChildProcessIds.clear();
  return count;
}

/**
 * Returns the number of currently tracked active agent child processes.
 */
export function getActiveAgentCount(): number {
  return activeChildProcesses.size;
}

/**
 * Clears the active agent child process registry (primarily for test resets).
 */
export function clearActiveAgentRegistry(): void {
  activeChildProcesses.clear();
  detachedChildProcessIds.clear();
}

/**
 * Checks whether an error represents process cancellation or termination via signal.
 */
export function isCancelledError(error: unknown): boolean {
  if (!error) return false;
  if (error instanceof AgentError && error.isCancelled) return true;
  const err = error as {killed?: boolean; signal?: string; message?: string; code?: string};
  if (err.code === "ETIMEDOUT" || (err.message && /etimedout|timed? ?out/i.test(err.message))) {
    return false;
  }
  if (err.killed || err.signal === "SIGTERM" || err.signal === "SIGKILL" || err.signal === "SIGINT") {
    return true;
  }
  if (err.message && /cancelled|aborted|sigterm|sigkill|sigint/i.test(err.message)) {
    return true;
  }
  return false;
}

/* eslint-disable camelcase */
interface AgyStepUpdate {
  step_index?: number;
  state?: string;
  step_type?: string;
  tool_name?: string;
  tool_info?: {
    name?: string;
    parameters?: Record<string, unknown>;
  };
}

interface AgyResultEvent {
  conversation_id?: string;
  status: "SUCCESS" | "ERROR";
  response?: string;
  error?: string;
  duration_seconds?: number;
  num_turns?: number;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    thinking_tokens?: number;
    cache_read_tokens?: number;
    total_tokens?: number;
  };
}

interface AgyStreamLine {
  event?: string;
  step_update?: AgyStepUpdate;
  result?: AgyResultEvent;
}
/* eslint-enable camelcase */

/**
 * Parses `agy -p --output-format stream-json` lines.
 * Extracts tool use records from `step_update` events and the final result from the `result` event.
 */
export function parseAgyStreamJsonLines(stdout: string): {
  toolUses: ToolUseRecord[];
  result: AgyResultEvent | undefined;
} {
  const toolUses: ToolUseRecord[] = [];
  const seenStepIndices = new Set<number>();
  let result: AgyResultEvent | undefined;

  for (const line of stdout.split("\n")) {
    if (!line.trim()) continue;
    let parsed: AgyStreamLine;
    try {
      parsed = JSON.parse(line) as AgyStreamLine;
    } catch {
      continue;
    }

    if (parsed.event === "step_update" && parsed.step_update) {
      const step = parsed.step_update;
      const stepIndex = step.step_index;
      const isNewStep = stepIndex === undefined || !seenStepIndices.has(stepIndex);
      if (step.step_type === "tool" && step.tool_info && isNewStep) {
        if (stepIndex !== undefined) seenStepIndices.add(stepIndex);
        const toolName = step.tool_name ?? step.tool_info.name ?? "unknown";
        const rawParams = step.tool_info.parameters ?? {};
        // Normalize CommandLine to also include `command` for Claude tool readers compatibility
        const input = {
          ...rawParams,
          ...(rawParams.CommandLine && !rawParams.command
            ? {command: rawParams.CommandLine}
            : {}),
        };
        toolUses.push({name: toolName, input});
      }
    } else if (parsed.event === "result" && parsed.result) {
      result = parsed.result;
    }
  }

  return {toolUses, result};
}

export function asAgyCliError(error: unknown): AgentError | undefined {
  const stdout = (error as {stdout?: string} | undefined)?.stdout;
  const stderr = (error as {stderr?: string} | undefined)?.stderr;
  if (stdout) {
    const {result} = parseAgyStreamJsonLines(stdout);
    if (result && result.status === "ERROR") {
      return new AgentError(result.error || "Agy error", undefined, "agy");
    }
  }
  const message = stderr || (error as Error | undefined)?.message;
  if (message && isRateLimitMessage(message)) {
    return new AgentError(message, 429, "agy");
  }
  return undefined;
}

export function getSubcommandFromToolUse(toolUse: ToolUseRecord): string | undefined {
  const input = toolUse.input as {command?: string; CommandLine?: string} | undefined;
  return input?.command ?? input?.CommandLine;
}

export function matchesWildcardPattern(command: string, pattern: string): boolean {
  const regexStr = "^" + pattern
    .split("*")
    .map(segment => segment.replace(/[$()+.?[\\\]^{|}]/g, "\\$&"))
    .join(".*") + "$";
  return new RegExp(regexStr).test(command);
}

/**
 * Checks whether a command is allowed according to the allowedTools patterns.
 * Explicitly rejects any command targeting sefaria.org or starting with python.
 */
export function isCommandAllowed(command: string, allowedTools?: string[]): boolean {
  // External lookups to sefaria.org are strictly forbidden regardless
  if (/sefaria\.org/i.test(command)) return false;
  // Block any command starting with python
  if (/(?:^|[&;|]\s*)(?:.*\/)?python/i.test(command.trim())) return false;
  if (!allowedTools || allowedTools.length === 0) return true;

  for (const toolPattern of allowedTools) {
    const bashMatch = toolPattern.match(/^Bash\((.*)\)$/);
    if (bashMatch) {
      const pattern = bashMatch[1].trim();
      if (matchesWildcardPattern(command, pattern)) return true;
    }
  }
  return false;
}

export interface ToolFilterShims {
  shimDir: string;
  cleanup: () => void;
}

function findExecutableInPath(name: string, searchPath: string): string | undefined {
  for (const dir of searchPath.split(path.delimiter)) {
    if (!dir) continue;
    const fullPath = path.join(dir, name);
    try {
      if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
        return fullPath;
      }
    } catch {
      // ignore
    }
  }
  return undefined;
}

/**
 * Creates temporary executable shims prepended to PATH when running headless agents.
 * Blocks anything starting with python, arbitrary node execution (allowing only context_fetch_cli),
 * and blocks curl/wget targeting sefaria.org.
 */
export function createToolFilterShims(): ToolFilterShims {
  const shimDir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-tool-shims-"));
  const originalPath = process.env.PATH ?? "";
  const realNode = process.execPath;

  const pythonShim = "#!/bin/sh\n"
    + "echo \"Blocked: python execution is forbidden. External lookups to sefaria.org and scripting are not allowed.\" >&2\n"
    + "exit 1\n";

  // Dynamically block anything in PATH that starts with python
  const pythonBinaries = new Set(["python", "python3"]);
  for (const dir of originalPath.split(path.delimiter)) {
    try {
      if (!fs.existsSync(dir)) continue;
      for (const entry of fs.readdirSync(dir)) {
        if (entry.startsWith("python")) {
          pythonBinaries.add(entry);
        }
      }
    } catch {
      // Ignore inaccessible directories
    }
  }
  for (const bin of pythonBinaries) {
    fs.writeFileSync(path.join(shimDir, bin), pythonShim, {mode: 0o755});
  }

  const nodeShim = "#!/bin/sh\n"
    + "allowed=0\n"
    + "for arg in \"$@\"; do\n"
    + "  case \"$arg\" in\n"
    + "    *context_fetch_cli*|*ts-node*|*npx*|*npm*)\n"
    + "      allowed=1\n"
    + "      ;;\n"
    + "    -e|--eval)\n"
    + "      allowed=0\n"
    + "      break\n"
    + "      ;;\n"
    + "  esac\n"
    + "done\n"
    + "if [ \"$allowed\" -eq 0 ]; then\n"
    + "  echo \"Blocked: arbitrary node execution is forbidden. Only context_fetch_cli is permitted.\" >&2\n"
    + "  exit 1\n"
    + "fi\n"
    + `exec "${realNode}" "$@"\n`;
  fs.writeFileSync(path.join(shimDir, "node"), nodeShim, {mode: 0o755});

  const realCurl = findExecutableInPath("curl", originalPath);
  const curlShim = realCurl
    ? "#!/bin/sh\n"
      + "for arg in \"$@\"; do\n"
      + "  case \"$arg\" in\n"
      + "    *sefaria.org*)\n"
      + "      echo \"Blocked: lookups to sefaria.org are forbidden.\" >&2\n"
      + "      exit 1\n"
      + "      ;;\n"
      + "  esac\n"
      + "done\n"
      + `exec "${realCurl}" "$@"\n`
    : "#!/bin/sh\n"
      + "echo \"Blocked: curl is not available.\" >&2\n"
      + "exit 1\n";
  fs.writeFileSync(path.join(shimDir, "curl"), curlShim, {mode: 0o755});

  const realWget = findExecutableInPath("wget", originalPath);
  const wgetShim = realWget
    ? "#!/bin/sh\n"
      + "for arg in \"$@\"; do\n"
      + "  case \"$arg\" in\n"
      + "    *sefaria.org*)\n"
      + "      echo \"Blocked: lookups to sefaria.org are forbidden.\" >&2\n"
      + "      exit 1\n"
      + "      ;;\n"
      + "  esac\n"
      + "done\n"
      + `exec "${realWget}" "$@"\n`
    : "#!/bin/sh\n"
      + "echo \"Blocked: wget is not available.\" >&2\n"
      + "exit 1\n";
  fs.writeFileSync(path.join(shimDir, "wget"), wgetShim, {mode: 0o755});

  return {
    shimDir,
    cleanup: () => {
      try {
        fs.rmSync(shimDir, {recursive: true, force: true});
      } catch {
        // Best-effort cleanup
      }
    },
  };
}

export const createAgyToolFilterShims = createToolFilterShims;

export interface ExecStreamingOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  stdin?: string;
  timeout?: number;
  maxBuffer?: number;
  onStdoutLine?: (line: string) => void;
  onChild?: (child: ChildProcess) => void;
  shouldTerminateOnStdoutLine?: (line: string) => boolean;
}

export function execFileWithStreaming(
  file: string,
  args: string[],
  options: ExecStreamingOptions,
): Promise<{stdout: string; stderr: string}> {
  return new Promise((resolve, reject) => {
    let lineBuffer = "";
    let accumulatedStdout = "";
    let accumulatedStderr = "";
    let accumulatedStdoutBytes = 0;
    let accumulatedStderrBytes = 0;
    let streamError: Error | undefined;
    let terminatedDueToCompletion = false;
    let settled = false;
    let timedOut = false;
    let maxBufferExceeded = false;
    let killedBySignal: NodeJS.Signals | undefined;
    let timeoutTimer: NodeJS.Timeout | undefined;
    let forceKillTimer: NodeJS.Timeout | undefined;

    // Isolate agent subprocesses into their own process group on POSIX so a first terminal Ctrl-C
    // (SIGINT to the foreground process group) only hits the orchestrator and lets the active
    // comment finish instead of killing the agent mid-flight.
    const useDetachedGroup = process.platform !== "win32";
    const maxBufferBytes = options.maxBuffer ?? 1024 * 1024;

    const child = spawn(file, args, {
      cwd: options.cwd,
      env: options.env,
      detached: useDetachedGroup,
      stdio: [options.stdin !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
    });

    if (options.stdin !== undefined && child.stdin) {
      child.stdin.on("error", () => {
        // Ignore write errors (e.g. EPIPE) if the child exits before consuming stdin.
      });
      child.stdin.end(options.stdin);
    }

    const killSpawnedChild = (signal: NodeJS.Signals) => {
      terminateChildProcess(child, signal, useDetachedGroup);
    };

    const clearTimers = () => {
      if (timeoutTimer) {
        clearTimeout(timeoutTimer);
        timeoutTimer = undefined;
      }
      if (forceKillTimer) {
        clearTimeout(forceKillTimer);
        forceKillTimer = undefined;
      }
    };

    if (options.timeout && options.timeout > 0) {
      timeoutTimer = setTimeout(() => {
        timedOut = true;
        killedBySignal = "SIGTERM";
        killSpawnedChild("SIGTERM");
        forceKillTimer = setTimeout(() => {
          killSpawnedChild("SIGKILL");
        }, 1500);
        if (typeof forceKillTimer?.unref === "function") {
          forceKillTimer.unref();
        }
      }, options.timeout);
      if (typeof timeoutTimer?.unref === "function") {
        timeoutTimer.unref();
      }
    }

    options.onChild?.(child);

    child.on("error", spawnError => {
      if (settled) return;
      settled = true;
      clearTimers();
      const executionError = spawnError as Error & {stdout?: string; stderr?: string};
      executionError.stdout = accumulatedStdout;
      executionError.stderr = accumulatedStderr;
      reject(executionError);
    });

    child.on("close", (exitCode, terminationSignal) => {
      if (settled) return;
      settled = true;
      clearTimers();

      if (options.onStdoutLine && lineBuffer.trim() && !streamError && !maxBufferExceeded) {
        try {
          options.onStdoutLine(lineBuffer);
        } catch (lineError) {
          streamError = lineError as Error;
        }
        lineBuffer = "";
      }

      if (streamError) {
        reject(streamError);
      } else if (terminatedDueToCompletion) {
        resolve({stdout: accumulatedStdout, stderr: accumulatedStderr});
      } else if (timedOut) {
        const timeoutError = new Error(
          `Command timed out after ${options.timeout}ms`,
        ) as Error & {
          code?: string;
          killed?: boolean;
          signal?: NodeJS.Signals;
          stdout?: string;
          stderr?: string;
        };
        timeoutError.code = "ETIMEDOUT";
        timeoutError.killed = true;
        timeoutError.signal = killedBySignal ?? "SIGTERM";
        timeoutError.stdout = accumulatedStdout;
        timeoutError.stderr = accumulatedStderr;
        reject(timeoutError);
      } else if (maxBufferExceeded) {
        const bufferError = new Error("stdout/stderr maxBuffer length exceeded") as Error & {
          code?: string;
          killed?: boolean;
          signal?: NodeJS.Signals;
          stdout?: string;
          stderr?: string;
        };
        bufferError.code = "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
        bufferError.killed = true;
        bufferError.signal = killedBySignal ?? "SIGTERM";
        bufferError.stdout = accumulatedStdout;
        bufferError.stderr = accumulatedStderr;
        reject(bufferError);
      } else if (exitCode !== 0 || terminationSignal !== null) {
        const signalDescription = terminationSignal ? ` with signal ${terminationSignal}` : "";
        const exitDescription = exitCode !== null ? ` with exit code ${exitCode}` : "";
        const executionError = new Error(
          `Command failed${exitDescription}${signalDescription}: ${file}`,
        ) as Error & {
          code?: number | null;
          killed?: boolean;
          signal?: NodeJS.Signals | null;
          stdout?: string;
          stderr?: string;
        };
        executionError.code = exitCode;
        executionError.killed = terminationSignal !== null;
        executionError.signal = terminationSignal;
        executionError.stdout = accumulatedStdout;
        executionError.stderr = accumulatedStderr;
        reject(executionError);
      } else {
        resolve({stdout: accumulatedStdout, stderr: accumulatedStderr});
      }
    });

    const handleStdoutLine = (line: string) => {
      if (!line.trim()) return;
      try {
        options.onStdoutLine?.(line);
      } catch (lineError) {
        streamError = lineError as Error;
        return;
      }
      if (options.shouldTerminateOnStdoutLine?.(line) && !terminatedDueToCompletion) {
        terminatedDueToCompletion = true;
        killSpawnedChild("SIGTERM");
        forceKillTimer = setTimeout(() => {
          killSpawnedChild("SIGKILL");
        }, 1500);
        if (typeof forceKillTimer?.unref === "function") {
          forceKillTimer.unref();
        }
      }
    };

    child.stdout?.on("data", (chunk: Buffer | string) => {
      const text = chunk.toString();
      const chunkByteLength = Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(text);
      accumulatedStdoutBytes += chunkByteLength;
      if (accumulatedStdoutBytes > maxBufferBytes) {
        maxBufferExceeded = true;
        killedBySignal = "SIGTERM";
        killSpawnedChild("SIGTERM");
        return;
      }
      accumulatedStdout += text;
      if (streamError) return;
      lineBuffer += text;
      const lines = lineBuffer.split("\n");
      lineBuffer = lines.pop() ?? "";
      for (const line of lines) {
        handleStdoutLine(line);
        if (streamError) break;
      }
    });

    child.stderr?.on("data", (chunk: Buffer | string) => {
      const text = chunk.toString();
      const chunkByteLength = Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(text);
      accumulatedStderrBytes += chunkByteLength;
      if (accumulatedStderrBytes > maxBufferBytes) {
        maxBufferExceeded = true;
        killedBySignal = "SIGTERM";
        killSpawnedChild("SIGTERM");
        return;
      }
      accumulatedStderr += text;
    });
  });
}

let processIsolatedAgyHomeDirectory: string | undefined;

/**
 * Creates or retrieves a temporary isolated home directory for Antigravity executions.
 * Symlinks only necessary authentication tokens and installation identifiers so that
 * the CLI authenticates properly while completely isolating execution from machine-local
 * customizations (~/.gemini/config, user skills, user plugins, MCP servers, and global rules).
 */
export function getOrCreateIsolatedAgyHomeDirectory(): string {
  if (processIsolatedAgyHomeDirectory && fs.existsSync(processIsolatedAgyHomeDirectory)) {
    return processIsolatedAgyHomeDirectory;
  }
  const isolatedHomeDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "agy-isolated-home-"));
  const originalHomeDirectory = process.env.HOME || os.homedir();

  function copyTokenSource(...pathParts: string[]): void {
    const source = path.join(originalHomeDirectory, ...pathParts);
    if (!fs.existsSync(source)) return;
    const destination = path.join(isolatedHomeDirectory, ...pathParts);
    const destinationDirectory = path.dirname(destination);
    fs.mkdirSync(destinationDirectory, {recursive: true});
    try {
      fs.symlinkSync(source, destination);
    } catch {
      fs.copyFileSync(source, destination);
    }
  }

  copyTokenSource(".gemini", "antigravity-cli", "antigravity-oauth-token");
  copyTokenSource(".gemini", "antigravity-cli", "installation_id");
  copyTokenSource(".gemini", "installation_id");
  copyTokenSource(".gemini", "jetski-standalone-oauth-token");

  processIsolatedAgyHomeDirectory = isolatedHomeDirectory;
  return isolatedHomeDirectory;
}

/**
 * Cleans up the temporary isolated Antigravity home directory if one was created.
 */
export function cleanupIsolatedAgyHomeDirectory(): void {
  if (processIsolatedAgyHomeDirectory) {
    try {
      fs.rmSync(processIsolatedAgyHomeDirectory, {recursive: true, force: true});
    } catch {
      // Best-effort cleanup
    }
    processIsolatedAgyHomeDirectory = undefined;
  }
}

process.on("exit", () => {
  cleanupIsolatedAgyHomeDirectory();
});

export interface PreparedPromptWithImages {
  effectivePrompt: string;
  imageDirectories: string[];
}

/**
 * Ensures decoded image files exist on disk, appends `@<filePath>` references to the prompt for
 * CLI agents (`claude` and `agy`), and returns the unique image directories so `claude` can grant
 * access via `--add-dir`.
 */
export function preparePromptWithImages(
  prompt: string,
  images?: DecodedImage[],
): PreparedPromptWithImages {
  if (!images || images.length === 0) {
    return {
      effectivePrompt: prompt,
      imageDirectories: [],
    };
  }
  const imageDirectories = new Set<string>();
  for (const image of images) {
    const directoryPath = path.dirname(image.filePath);
    imageDirectories.add(directoryPath);
    if (!fs.existsSync(image.filePath)) {
      fs.mkdirSync(directoryPath, {recursive: true});
      fs.writeFileSync(image.filePath, image.buffer);
    }
  }
  return {
    effectivePrompt: appendImageAttachmentsToPrompt(prompt, images),
    imageDirectories: Array.from(imageDirectories),
  };
}

/**
 * Builds CLI arguments for headless Antigravity execution with slash commands disabled.
 */
export function buildAgyArgs(prompt: string, options: AgentOptions = {}): string[] {
  const args = [
    "-p", prompt,
    "--output-format", "stream-json",
    "--disable-slash-commands",
  ];
  if (options.sessionId) {
    args.push("--conversation", options.sessionId);
  }
  if (options.dangerouslySkipPermissions !== false) {
    args.push("--dangerously-skip-permissions");
  }
  if (options.model) {
    const model = options.model.startsWith("claude-")
      && !/-(?:low|medium|high|xhigh|max)$/.test(options.model)
      ? `${options.model}-high`
      : options.model;
    args.push("--model", model);
  }
  const timeoutMilliseconds = options.timeoutMs ?? DEFAULT_AGENT_TIMEOUT_MS;
  if (timeoutMilliseconds > 0) {
    args.push("--print-timeout", `${Math.ceil(timeoutMilliseconds / 1000)}s`);
  }
  return args;
}

/**
 * Invokes the Antigravity CLI in headless mode (`agy -p`).
 */
export const runHeadlessAgy: AgentRunner = async (prompt, options = {}) => {
  if (options.signal?.aborted) {
    throw new AgentError("Agent execution was cancelled", undefined, "agy", true);
  }

  const {effectivePrompt} = preparePromptWithImages(prompt, options.images);
  const args = buildAgyArgs(effectivePrompt, options);
  const effectiveTimeoutMilliseconds = options.timeoutMs ?? DEFAULT_AGENT_TIMEOUT_MS;

  let shims: ToolFilterShims | undefined;
  if (options.allowedTools && options.allowedTools.length > 0) {
    shims = createToolFilterShims();
  }

  const isolatedHomeDirectory = getOrCreateIsolatedAgyHomeDirectory();

  const executionEnvironment: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: isolatedHomeDirectory,
    ...(shims ? {PATH: `${shims.shimDir}:${process.env.PATH ?? ""}`} : {}),
  };

  const logger = options.logger ?? console;
  const seenStepIndices = new Set<number>();
  let childProcess: ChildProcess | undefined;
  let unregisterChild: (() => void) | undefined;
  const abortListener = () => {
    if (childProcess) {
      terminateChildProcess(childProcess, "SIGTERM");
    }
  };
  if (options.signal) {
    options.signal.addEventListener("abort", abortListener, {once: true});
  }

  let stdout: string;
  try {
    ({stdout} = await execFileWithStreaming("agy", args, {
      cwd: options.cwd,
      env: executionEnvironment,
      timeout: effectiveTimeoutMilliseconds,
      maxBuffer: 1024 * 1024 * 32,
      shouldTerminateOnStdoutLine: (line) => {
        try {
          const parsed = JSON.parse(line) as AgyStreamLine;
          return parsed.event === "result" && parsed.result !== undefined;
        } catch {
          return false;
        }
      },
      onChild: (child) => {
        childProcess = child;
        unregisterChild = registerActiveChildProcess(child, {
          detached: process.platform !== "win32",
        });
        options.onChild?.(child);
        if (options.signal?.aborted) {
          terminateChildProcess(child, "SIGTERM");
        }
      },
      onStdoutLine: (line) => {
        options.onActivity?.();
        let parsed: AgyStreamLine;
        try {
          parsed = JSON.parse(line) as AgyStreamLine;
        } catch {
          return;
        }
        if (parsed.event === "step_update" && parsed.step_update) {
          const step = parsed.step_update;
          const stepIndex = step.step_index;
          const isNewStep = stepIndex === undefined || !seenStepIndices.has(stepIndex);
          if (step.step_type === "tool" && step.tool_info && isNewStep) {
            if (stepIndex !== undefined) seenStepIndices.add(stepIndex);
            const toolName = step.tool_name ?? step.tool_info.name ?? "unknown";
            const rawParams = step.tool_info.parameters ?? {};
            const input = {
              ...rawParams,
              ...(rawParams.CommandLine && !rawParams.command
                ? {command: rawParams.CommandLine}
                : {}),
            };
            const toolUse = {name: toolName, input};
            const cmd = getSubcommandFromToolUse(toolUse);
            if (cmd) {
              if (options.allowedTools && !isCommandAllowed(cmd, options.allowedTools)) {
                if (options.debug) {
                  logger.log(`    [subcommand blocked] ${cmd}`);
                }
                if (childProcess) {
                  terminateChildProcess(childProcess, "SIGKILL");
                }
                throw new AgentError(
                  `Disallowed command attempted: "${cmd}". Python scripts and external lookups to sefaria.org are blocked.`,
                  undefined,
                  "agy",
                );
              }
              if (options.debug) {
                logger.log(`    [subcommand] ${cmd}`);
              }
            }
            options.onToolUse?.(toolUse);
          }
        }
      },
    }));
  } catch (error) {
    if (options.signal?.aborted) {
      throw new AgentError("Agent execution was cancelled", undefined, "agy", true);
    }
    const executionError = error as {code?: string; message?: string} | undefined;
    if (executionError?.code === "ETIMEDOUT" || (executionError?.message && /timed? ?out/i.test(executionError.message))) {
      throw new AgentError(
        `Agent execution timed out after ${effectiveTimeoutMilliseconds / 1000}s`,
        undefined,
        "agy",
      );
    }
    if (isCancelledError(error)) {
      throw new AgentError("Agent execution was cancelled", undefined, "agy", true);
    }
    throw asAgyCliError(error) ?? error;
  } finally {
    if (options.signal) {
      options.signal.removeEventListener("abort", abortListener);
    }
    unregisterChild?.();
    shims?.cleanup();
  }

  const {toolUses, result} = parseAgyStreamJsonLines(stdout);
  if (!result) {
    throw new Error("Headless agy call produced no result event");
  }
  if (result.status === "ERROR") {
    throw new AgentError(result.error || "Agy returned an error", undefined, "agy");
  }

  const filteredToolUses = options.allowedTools
    ? toolUses.filter(t => {
      const cmd = getSubcommandFromToolUse(t);
      return !cmd || isCommandAllowed(cmd, options.allowedTools);
    })
    : toolUses;

  const totalTokens = result.usage?.total_tokens
    ?? (result.usage
      ? ((result.usage.input_tokens ?? 0) + (result.usage.output_tokens ?? 0))
      : undefined);

  return {
    text: result.response ?? "",
    model: options.model,
    costUsd: undefined,
    toolUses: filteredToolUses,
    durationSeconds: result.duration_seconds,
    sessionId: result.conversation_id ?? options.sessionId,
    totalTokens,
  };
};

/* ============================================================================
 * Claude CLI Runner (`claude -p`)
 * ============================================================================ */

interface ClaudeCliResultLine {
  type: "result";
  result: string;
  is_error: boolean; // eslint-disable-line camelcase
  total_cost_usd?: number; // eslint-disable-line camelcase
  api_error_status?: number; // eslint-disable-line camelcase
  modelUsage?: Record<string, {costUSD?: number}>;
}

interface ClaudeCliAssistantLine {
  type: "assistant";
  message: {
    content: Array<{type: string; name?: string; input?: unknown}>;
  };
}

export function primaryClaudeModel(
  modelUsage: ClaudeCliResultLine["modelUsage"],
): string | undefined {
  if (!modelUsage) return undefined;
  const entries = Object.entries(modelUsage);
  if (entries.length === 0) return undefined;
  return entries.reduce((a, b) => ((b[1].costUSD ?? 0) > (a[1].costUSD ?? 0) ? b : a))[0];
}

/**
 * `--output-format stream-json` writes one JSON object per line: assistant turns (which carry
 * tool_use blocks), tool results, system events, and a trailing `type: "result"` line.
 */
export function parseClaudeStreamJsonLines(stdout: string): {
  toolUses: ToolUseRecord[];
  result: ClaudeCliResultLine | undefined;
} {
  const toolUses: ToolUseRecord[] = [];
  let result: ClaudeCliResultLine | undefined;
  for (const line of stdout.split("\n")) {
    if (!line.trim()) continue;
    let parsed: {type?: string};
    try {
      parsed = JSON.parse(line) as {type?: string};
    } catch {
      continue;
    }
    if (parsed.type === "assistant") {
      for (const block of (parsed as unknown as ClaudeCliAssistantLine).message.content) {
        if (block.type === "tool_use" && block.name) {
          toolUses.push({name: block.name, input: block.input});
        }
      }
    } else if (parsed.type === "result") {
      result = parsed as unknown as ClaudeCliResultLine;
    }
  }
  return {toolUses, result};
}

export function asClaudeCliError(error: unknown): AgentError | undefined {
  const stdout = (error as {stdout?: string} | undefined)?.stdout;
  const stderr = (error as {stderr?: string} | undefined)?.stderr;
  if (stdout) {
    const {result} = parseClaudeStreamJsonLines(stdout);
    if (result) {
      return new AgentError(result.result, result.api_error_status, "claude");
    }
  }
  const message = stderr || (error as Error | undefined)?.message;
  if (message && isRateLimitMessage(message)) {
    return new AgentError(message, 429, "claude");
  }
  return undefined;
}

const DEFAULT_CLAUDE_ALLOWED_TOOLS = ["Read", "Grep", "Glob"];

/**
 * Builds CLI arguments for headless Claude execution with safe mode enabled,
 * slash commands disabled, strict MCP config enforced, and user/local settings excluded.
 */
export function buildClaudeArgs(
  prompt: string,
  options: AgentOptions = {},
  additionalDirectories: string[] = [],
): string[] {
  const claudeArgs = [
    "-p", prompt,
    "--output-format", "stream-json",
    "--verbose",
    "--safe-mode",
    "--disable-slash-commands",
    "--strict-mcp-config",
    "--setting-sources", "project",
    "--allowedTools", (options.allowedTools ?? DEFAULT_CLAUDE_ALLOWED_TOOLS).join(","),
    ...(options.model ? ["--model", options.model] : []),
  ];
  for (const directory of additionalDirectories) {
    claudeArgs.push("--add-dir", directory);
  }
  if (options.sessionId) {
    if (options.resumeSession) {
      claudeArgs.push("--resume", options.sessionId);
    } else {
      claudeArgs.push("--session-id", options.sessionId);
    }
  }
  return claudeArgs;
}

export const runHeadlessClaude: AgentRunner = async (prompt, options = {}) => {
  if (options.signal?.aborted) {
    throw new AgentError("Agent execution was cancelled", undefined, "claude", true);
  }

  const {effectivePrompt, imageDirectories} = preparePromptWithImages(prompt, options.images);
  const claudeArgs = buildClaudeArgs(effectivePrompt, options, imageDirectories);
  const effectiveTimeoutMilliseconds = options.timeoutMs ?? DEFAULT_AGENT_TIMEOUT_MS;

  let shims: ToolFilterShims | undefined;
  if (options.allowedTools && options.allowedTools.length > 0) {
    shims = createToolFilterShims();
  }

  const executionEnvironment: NodeJS.ProcessEnv = {
    ...process.env,
    CLAUDE_CODE_SAFE_MODE: "1",
    ...(shims ? {PATH: `${shims.shimDir}:${process.env.PATH ?? ""}`} : {}),
  };

  const logger = options.logger ?? console;
  let childProcess: ChildProcess | undefined;
  let unregisterChild: (() => void) | undefined;
  const abortListener = () => {
    if (childProcess) {
      terminateChildProcess(childProcess, "SIGTERM");
    }
  };
  if (options.signal) {
    options.signal.addEventListener("abort", abortListener, {once: true});
  }

  let stdout: string;
  try {
    ({stdout} = await execFileWithStreaming(
      "claude",
      claudeArgs,
      {
        cwd: options.cwd,
        env: executionEnvironment,
        timeout: effectiveTimeoutMilliseconds,
        maxBuffer: 1024 * 1024 * 32,
        onChild: (child) => {
          childProcess = child;
          unregisterChild = registerActiveChildProcess(child, {
            detached: process.platform !== "win32",
          });
          options.onChild?.(child);
          if (options.signal?.aborted) {
            terminateChildProcess(child, "SIGTERM");
          }
        },
        onStdoutLine: (line) => {
          options.onActivity?.();
          let parsed: {type?: string};
          try {
            parsed = JSON.parse(line) as {type?: string};
          } catch {
            return;
          }
          if (parsed.type === "assistant") {
            for (const block of (parsed as unknown as ClaudeCliAssistantLine).message.content) {
              if (block.type === "tool_use" && block.name) {
                const toolUse = {name: block.name, input: block.input};
                const cmd = getSubcommandFromToolUse(toolUse);
                if (cmd) {
                  if (options.allowedTools && !isCommandAllowed(cmd, options.allowedTools)) {
                    if (options.debug) {
                      logger.log(`    [subcommand blocked] ${cmd}`);
                    }
                    if (childProcess) {
                      terminateChildProcess(childProcess, "SIGKILL");
                    }
                    throw new AgentError(
                      `Disallowed command attempted: "${cmd}". Python scripts and external lookups to sefaria.org are blocked.`,
                      undefined,
                      "claude",
                    );
                  }
                  if (options.debug) {
                    logger.log(`    [subcommand] ${cmd}`);
                  }
                }
                options.onToolUse?.(toolUse);
              }
            }
          }
        },
      },
    ));
  } catch (error) {
    if (options.signal?.aborted) {
      throw new AgentError("Agent execution was cancelled", undefined, "claude", true);
    }
    const executionError = error as {code?: string; message?: string} | undefined;
    if (executionError?.code === "ETIMEDOUT" || (executionError?.message && /timed? ?out/i.test(executionError.message))) {
      throw new AgentError(
        `Agent execution timed out after ${effectiveTimeoutMilliseconds / 1000}s`,
        undefined,
        "claude",
      );
    }
    if (isCancelledError(error)) {
      throw new AgentError("Agent execution was cancelled", undefined, "claude", true);
    }
    throw asClaudeCliError(error) ?? error;
  } finally {
    if (options.signal) {
      options.signal.removeEventListener("abort", abortListener);
    }
    unregisterChild?.();
    shims?.cleanup();
  }
  const {toolUses, result} = parseClaudeStreamJsonLines(stdout);
  if (!result) {
    throw new Error("Headless Claude call produced no result line");
  }
  if (result.is_error) {
    throw new AgentError(result.result, result.api_error_status, "claude");
  }
  const filteredToolUses = options.allowedTools
    ? toolUses.filter(t => {
      const cmd = getSubcommandFromToolUse(t);
      return !cmd || isCommandAllowed(cmd, options.allowedTools);
    })
    : toolUses;

  return {
    text: result.result,
    model: primaryClaudeModel(result.modelUsage),
    costUsd: result.total_cost_usd,
    toolUses: filteredToolUses,
    sessionId: options.sessionId,
  };
};

/* ============================================================================
 * Ollama Runner
 * ============================================================================ */

export const DEFAULT_OLLAMA_HOST = "http://localhost:11434";

/* eslint-disable camelcase */
interface OllamaChatResponse {
  message?: {content?: string};
  total_duration?: number; // nanoseconds
  prompt_eval_count?: number;
  eval_count?: number;
}
/* eslint-enable camelcase */

/**
 * Runs a prompt against a local Ollama server (`OLLAMA_HOST`, default localhost:11434). Local
 * models have no tool access, so `allowedTools` is ignored and the model must answer from the
 * prompt alone. Output is constrained to JSON, and `durationSeconds` is Ollama's own measured
 * total inference time (load + prompt eval + generation) so callers can compare models.
 */
export const runOllama: AgentRunner = async (prompt, options = {}) => {
  if (options.signal?.aborted) {
    throw new AgentError("Agent execution was cancelled", undefined, "ollama", true);
  }
  if (!options.model) {
    throw new AgentError("The ollama backend requires a model (e.g. gemma4:e4b)", undefined, "ollama");
  }
  const logger = options.logger ?? console;
  const host = (process.env.OLLAMA_HOST ?? DEFAULT_OLLAMA_HOST).replace(/\/$/, "");
  const baseUrl = /^https?:\/\//.test(host) ? host : `http://${host}`;
  if (options.debug) {
    logger.log(`  [agent] Running ollama (model: ${options.model})...`);
  }
  const userMessage: {role: "user"; content: string; images?: string[]} = {
    role: "user",
    content: prompt,
    ...(options.images && options.images.length > 0
      ? {images: options.images.map(image => image.base64Data)}
      : {}),
  };
  let response: Response;
  try {
    response = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify({
        model: options.model,
        messages: [userMessage],
        stream: false,
        format: "json",
        think: false,
        options: {temperature: 0},
      }),
      signal: options.signal,
    });
  } catch (e) {
    if (options.signal?.aborted) {
      throw new AgentError("Agent execution was cancelled", undefined, "ollama", true);
    }
    throw new AgentError(`Could not reach ollama at ${baseUrl}: ${e}`, undefined, "ollama");
  }
  if (!response.ok) {
    throw new AgentError(
      `Ollama returned ${response.status}: ${await response.text()}`, response.status, "ollama");
  }
  const body = await response.json() as OllamaChatResponse;
  return {
    text: body.message?.content ?? "",
    model: options.model,
    costUsd: 0,
    toolUses: [],
    durationSeconds: body.total_duration === undefined ? undefined : body.total_duration / 1e9,
    totalTokens: (body.prompt_eval_count ?? 0) + (body.eval_count ?? 0),
  };
};

/* ============================================================================
 * Runner Factory
 * ============================================================================ */

/**
 * Returns an AgentRunner implementation for the specified backend.
 */
export function getAgentRunner(backend: AgentBackend = "claude"): AgentRunner {
  switch (backend) {
    case "gemini-api":
      return runGeminiApi;
    case "t3":
      return runT3;
    case "ollama":
      return runOllama;
    case "agy":
    case "agy-long-thread":
      return runHeadlessAgy;
    case "claude":
    case "claude-long-thread":
      return runHeadlessClaude;
    default:
      throw new Error(`Unknown agent backend: "${String(backend)}"`);
  }
}
