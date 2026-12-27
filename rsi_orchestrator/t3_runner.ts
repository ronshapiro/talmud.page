import {ChildProcess} from "child_process";
import {
  AgentError,
  AgentOptions,
  AgentResult,
  AgentRunner,
  DEFAULT_AGENT_TIMEOUT_MS,
  execFileWithStreaming,
  ExecStreamingOptions,
  isCancelledError,
  isRateLimitMessage,
  preparePromptWithImages,
  registerActiveChildProcess,
  terminateChildProcess,
  ToolUseRecord,
} from "./agent_runner";

export const DEFAULT_T3_CLI_PATH = "t3";
export const T3_EXIT_WAITING_FOR_INPUT = 2;

export interface T3ModelSpec {
  provider?: string;
  model?: string;
  options: string[];
}

export interface T3CommandExecutorResult {
  stdout: string;
  stderr: string;
}

export type T3CommandExecutor = (
  file: string,
  args: string[],
  options: ExecStreamingOptions,
) => Promise<T3CommandExecutorResult>;

let t3CommandExecutor: T3CommandExecutor | undefined;

export function setT3CommandExecutorForTesting(executor?: T3CommandExecutor): void {
  t3CommandExecutor = executor;
}

function parseOptionAssignments(raw: string, sourceLabel: string): string[] {
  const entries = raw.split(/[&,]/).map(part => part.trim()).filter(Boolean);
  for (const entry of entries) {
    const separatorIndex = entry.indexOf("=");
    if (separatorIndex <= 0 || separatorIndex === entry.length - 1) {
      throw new AgentError(
        `Invalid T3 model option "${entry}" in ${sourceLabel}. Expected "id=value".`,
        undefined,
        "t3",
      );
    }
  }
  return entries;
}

function mergeOptions(baseOptions: string[], overrideOptions: string[]): string[] {
  const optionMap = new Map<string, string>();
  for (const entry of [...baseOptions, ...overrideOptions]) {
    const separatorIndex = entry.indexOf("=");
    const key = entry.slice(0, separatorIndex);
    const value = entry.slice(separatorIndex + 1);
    optionMap.set(key, value);
  }
  return Array.from(optionMap.entries()).map(([key, value]) => `${key}=${value}`);
}

/**
 * Parses a T3 model specification into CLI `--provider`, `--model`, and `--option` values.
 *
 * Supported forms:
 * - omitted or `"default"` (without `T3_PROVIDER`): use the project's default model in T3
 * - `"<provider>/<model>"` (e.g. `"claudeAgent/claude-sonnet-5-5"`)
 * - `"<provider>/<model>?effort=high&fastMode=true"` (optional query-style model options)
 * - `"<model>"` when `T3_PROVIDER` is set in the environment
 *
 * Additional default options may be supplied via `T3_MODEL_OPTIONS` (comma-separated `id=value`).
 */
export function parseT3ModelSpec(
  rawModel?: string,
  envProvider: string | undefined = process.env.T3_PROVIDER,
  envModelOptions: string | undefined = process.env.T3_MODEL_OPTIONS,
): T3ModelSpec {
  const trimmedModel = rawModel?.trim();
  const trimmedEnvProvider = envProvider?.trim() || undefined;
  const baseOptions = envModelOptions?.trim()
    ? parseOptionAssignments(envModelOptions, "T3_MODEL_OPTIONS")
    : [];

  if (!trimmedModel || trimmedModel === "default") {
    return {
      provider: undefined,
      model: undefined,
      options: [],
    };
  }

  let specBody = trimmedModel;
  let inlineOptions: string[] = [];
  const queryIndex = trimmedModel.indexOf("?");
  if (queryIndex !== -1) {
    specBody = trimmedModel.slice(0, queryIndex).trim();
    const queryString = trimmedModel.slice(queryIndex + 1).trim();
    if (queryString) {
      inlineOptions = parseOptionAssignments(queryString, `model "${rawModel}"`);
    }
  }

  let provider: string | undefined;
  let model: string;
  const slashIndex = specBody.indexOf("/");
  if (slashIndex !== -1) {
    provider = specBody.slice(0, slashIndex).trim();
    model = specBody.slice(slashIndex + 1).trim();
    if (!provider || !model) {
      throw new AgentError(
        `Invalid T3 model "${rawModel}". Expected "<provider>/<model>".`,
        undefined,
        "t3",
      );
    }
  } else {
    provider = trimmedEnvProvider;
    model = specBody;
  }

  if (!provider) {
    throw new AgentError(
      `The t3 backend requires both a provider instance ID and model (e.g. `
      + `"<provider>/<model>" or T3_PROVIDER=<provider> with --model "${model}"), `
      + `or "default" to use the project's default model.`,
      undefined,
      "t3",
    );
  }

  return {
    provider,
    model,
    options: mergeOptions(baseOptions, inlineOptions),
  };
}

export function deriveT3ThreadTitle(prompt: string): string {
  const refMatch = /(?:Rashi|Tosafot)\s+on\s+[^\n:]+(?::\d+){1,2}/.exec(prompt);
  if (refMatch) {
    return `RSI: ${refMatch[0].trim()}`.slice(0, 80);
  }
  const firstLine = prompt.split("\n").map(line => line.trim()).find(Boolean) ?? "RSI translation";
  const prefix = "RSI: ";
  const maxBodyLength = 80 - prefix.length;
  const body = firstLine.length > maxBodyLength
    ? `${firstLine.slice(0, maxBodyLength - 3)}...`
    : firstLine;
  return `${prefix}${body}`;
}

export interface BuildT3ThreadArgsOptions {
  project: string;
  baseDir?: string;
  title?: string;
  modelSpec?: T3ModelSpec;
  sessionId?: string;
  resumeSession?: boolean;
  outputSchemaPath?: string;
}

/**
 * Builds argv for `t3 thread start` or `t3 thread send`, always passing `-` so the prompt is
 * read from stdin (avoiding ARG_MAX limits and leading-dash parsing issues).
 */
export function buildT3ThreadArgs(options: BuildT3ThreadArgsOptions): string[] {
  const isResume = Boolean(options.resumeSession && options.sessionId);
  const args = isResume
    ? ["thread", "send"]
    : ["thread", "start"];

  if (options.baseDir) {
    args.push("--base-dir", options.baseDir);
  }

  if (!isResume) {
    if (options.title) {
      args.push("--title", options.title);
    }
    if (options.modelSpec?.provider && options.modelSpec?.model) {
      args.push("--provider", options.modelSpec.provider, "--model", options.modelSpec.model);
      for (const option of options.modelSpec.options) {
        args.push("--option", option);
      }
    }
  }

  if (options.outputSchemaPath) {
    args.push("--output-schema", options.outputSchemaPath);
  }

  args.push("--wait", "--json");

  if (isResume) {
    args.push(options.sessionId!, "-");
  } else {
    args.push(options.project, "-");
  }

  return args;
}

export function buildT3ThreadShowArgs(threadId: string, baseDir?: string, messages = 5): string[] {
  const args = ["thread", "show"];
  if (baseDir) {
    args.push("--base-dir", baseDir);
  }
  args.push("--messages", String(messages), "--json", threadId);
  return args;
}

interface T3Message {
  role?: string;
  type?: string;
  text?: string;
  content?: string;
}

interface T3ThreadInfo {
  threadId?: string;
  id?: string;
  model?: string;
  providerInstanceId?: string;
  status?: string;
}

interface T3JsonPayload {
  threadId?: string;
  id?: string;
  thread?: T3ThreadInfo;
  model?: string;
  providerInstanceId?: string;
  output?: unknown;
  reply?: string;
  response?: string;
  text?: string;
  message?: T3Message | string;
  messages?: T3Message[];
  error?: string | {message?: string} | null;
  toolUses?: ToolUseRecord[];
  costUsd?: number;
  durationSeconds?: number;
  totalTokens?: number;
}

export interface ParsedT3ThreadResponse {
  threadId?: string;
  text?: string;
  model?: string;
  toolUses: ToolUseRecord[];
  costUsd?: number;
  durationSeconds?: number;
  totalTokens?: number;
  error?: string;
}

function extractErrorString(error: T3JsonPayload["error"]): string | undefined {
  if (!error) return undefined;
  if (typeof error === "string") return error;
  if (typeof error === "object" && typeof error.message === "string") return error.message;
  return String(error);
}

function extractLastAssistantText(messages?: T3Message[]): string | undefined {
  if (!Array.isArray(messages)) return undefined;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (!message) continue;
    const role = message.role ?? message.type;
    if (role === "assistant") {
      if (typeof message.text === "string") return message.text;
      if (typeof message.content === "string") return message.content;
    }
  }
  return undefined;
}

/**
 * Parses JSON output from `t3 thread start --wait --json`, `t3 thread send --wait --json`, or
 * `t3 thread show --json`.
 */
export function parseT3ThreadResponse(stdout: string): ParsedT3ThreadResponse | undefined {
  const trimmed = stdout.trim();
  if (!trimmed) return undefined;

  let parsed: T3JsonPayload;
  try {
    parsed = JSON.parse(trimmed) as T3JsonPayload;
  } catch {
    return undefined;
  }

  if (!parsed || typeof parsed !== "object") {
    return undefined;
  }

  const threadId = parsed.threadId ?? parsed.thread?.threadId ?? parsed.id ?? parsed.thread?.id;
  const error = extractErrorString(parsed.error);

  let text: string | undefined;
  if (parsed.output !== undefined) {
    text = typeof parsed.output === "string" ? parsed.output : JSON.stringify(parsed.output);
  } else if (typeof parsed.reply === "string") {
    text = parsed.reply;
  } else if (typeof parsed.response === "string") {
    text = parsed.response;
  } else if (typeof parsed.text === "string") {
    text = parsed.text;
  } else if (typeof parsed.message === "string") {
    text = parsed.message;
  } else if (parsed.message && typeof parsed.message.text === "string") {
    text = parsed.message.text;
  } else {
    text = extractLastAssistantText(parsed.messages);
  }

  const model = parsed.model ?? parsed.thread?.model;
  const toolUses = Array.isArray(parsed.toolUses) ? parsed.toolUses : [];

  return {
    threadId,
    text,
    model,
    toolUses,
    costUsd: parsed.costUsd,
    durationSeconds: parsed.durationSeconds,
    totalTokens: parsed.totalTokens,
    error,
  };
}

export function asT3CliError(error: unknown): AgentError | undefined {
  const executionError = error as {
    code?: number | string | null;
    stdout?: string;
    stderr?: string;
    message?: string;
  } | undefined;

  if (executionError?.code === T3_EXIT_WAITING_FOR_INPUT) {
    const detail = executionError.stderr?.trim() || executionError.stdout?.trim();
    return new AgentError(
      `T3 thread stopped waiting for user input${detail ? `: ${detail}` : ""}`,
      undefined,
      "t3",
    );
  }

  if (executionError?.stdout) {
    const parsed = parseT3ThreadResponse(executionError.stdout);
    if (parsed?.error) {
      return new AgentError(
        parsed.error,
        isRateLimitMessage(parsed.error) ? 429 : undefined,
        "t3",
      );
    }
  }

  const message = executionError?.stderr?.trim()
    || executionError?.stdout?.trim()
    || executionError?.message;
  if (message) {
    return new AgentError(
      message,
      isRateLimitMessage(message) ? 429 : undefined,
      "t3",
    );
  }
  return undefined;
}

export interface T3RunOptions extends AgentOptions {
  project?: string;
  baseDir?: string;
  title?: string;
  outputSchemaPath?: string;
}

/**
 * Invokes T3 Code via the `t3` CLI (`t3 thread start --wait --json` / `t3 thread send`).
 * Reuses `execFileWithStreaming` so timeouts, process-group cleanup, and SIGINT/SIGTERM
 * cancellation integrate with the RSI signal handler.
 */
export const runT3: AgentRunner = async (
  prompt: string,
  options: T3RunOptions = {},
): Promise<AgentResult> => {
  if (options.signal?.aborted) {
    throw new AgentError("Agent execution was cancelled", undefined, "t3", true);
  }

  const {effectivePrompt} = preparePromptWithImages(prompt, options.images);
  const modelSpec = parseT3ModelSpec(options.model);
  const cliPath = process.env.T3_CLI_PATH?.trim() || DEFAULT_T3_CLI_PATH;
  const project = options.project ?? process.env.T3_PROJECT?.trim() ?? options.cwd ?? process.cwd();
  const baseDir = options.baseDir ?? (process.env.T3_BASE_DIR?.trim() || undefined);
  const title = options.title ?? deriveT3ThreadTitle(prompt);
  const args = buildT3ThreadArgs({
    project,
    baseDir,
    title,
    modelSpec,
    sessionId: options.sessionId,
    resumeSession: options.resumeSession,
    outputSchemaPath: options.outputSchemaPath,
  });

  const logger = options.logger ?? console;
  if (options.debug) {
    const modelLabel = modelSpec.provider && modelSpec.model
      ? `${modelSpec.provider}/${modelSpec.model}`
      : "default";
    logger.log(`  [agent] Running t3 (model: ${modelLabel})...`);
  }

  const effectiveTimeoutMilliseconds = options.timeoutMs ?? DEFAULT_AGENT_TIMEOUT_MS;
  const execute = t3CommandExecutor ?? execFileWithStreaming;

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

  const startTimeMilliseconds = Date.now();
  let stdout: string;
  try {
    ({stdout} = await execute(cliPath, args, {
      cwd: options.cwd,
      env: process.env,
      stdin: effectivePrompt,
      timeout: effectiveTimeoutMilliseconds,
      maxBuffer: 1024 * 1024 * 32,
      onStdoutLine: () => {
        options.onActivity?.();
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
    }));
  } catch (error) {
    if (options.signal?.aborted) {
      throw new AgentError("Agent execution was cancelled", undefined, "t3", true);
    }
    const executionError = error as {code?: string; message?: string} | undefined;
    if (
      executionError?.code === "ETIMEDOUT"
      || (executionError?.message && /timed? ?out/i.test(executionError.message))
    ) {
      throw new AgentError(
        `Agent execution timed out after ${effectiveTimeoutMilliseconds / 1000}s`,
        undefined,
        "t3",
      );
    }
    if (isCancelledError(error)) {
      throw new AgentError("Agent execution was cancelled", undefined, "t3", true);
    }
    throw asT3CliError(error) ?? error;
  } finally {
    if (options.signal) {
      options.signal.removeEventListener("abort", abortListener);
    }
    unregisterChild?.();
  }

  let parsed = parseT3ThreadResponse(stdout);
  if (!parsed) {
    throw new AgentError("T3 CLI call produced non-JSON output", undefined, "t3");
  }
  if (parsed.error) {
    throw new AgentError(
      parsed.error,
      isRateLimitMessage(parsed.error) ? 429 : undefined,
      "t3",
    );
  }

  if (parsed.text === undefined && parsed.threadId) {
    const showArgs = buildT3ThreadShowArgs(parsed.threadId, baseDir);
    try {
      const showResult = await execute(cliPath, showArgs, {
        cwd: options.cwd,
        env: process.env,
        timeout: effectiveTimeoutMilliseconds,
        maxBuffer: 1024 * 1024 * 32,
      });
      const showParsed = parseT3ThreadResponse(showResult.stdout);
      if (showParsed) {
        parsed = {
          ...parsed,
          text: showParsed.text ?? parsed.text,
          model: parsed.model ?? showParsed.model,
          error: parsed.error ?? showParsed.error,
        };
      }
    } catch (error) {
      if (options.signal?.aborted || isCancelledError(error)) {
        throw new AgentError("Agent execution was cancelled", undefined, "t3", true);
      }
      throw asT3CliError(error) ?? error;
    }
  }

  if (parsed.error) {
    throw new AgentError(
      parsed.error,
      isRateLimitMessage(parsed.error) ? 429 : undefined,
      "t3",
    );
  }

  if (parsed.text === undefined) {
    throw new AgentError("T3 CLI call produced no assistant reply", undefined, "t3");
  }

  for (const toolUse of parsed.toolUses) {
    options.onToolUse?.(toolUse);
  }

  const configuredModelLabel = modelSpec.provider && modelSpec.model
    ? `${modelSpec.provider}/${modelSpec.model}`
    : undefined;
  const durationSeconds = parsed.durationSeconds ?? (Date.now() - startTimeMilliseconds) / 1000;

  return {
    text: parsed.text,
    model: parsed.model ?? configuredModelLabel ?? options.model,
    costUsd: parsed.costUsd,
    toolUses: parsed.toolUses,
    durationSeconds,
    sessionId: parsed.threadId ?? options.sessionId,
    totalTokens: parsed.totalTokens,
  };
};
