import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {sanitizeRefForFilename} from "./base64_images";

export interface TaskLogger {
  log: (message: string) => void;
  error: (message: string) => void;
}

export const DEFAULT_PARALLEL_CONCURRENCY = 4;
export const DEFAULT_INACTIVITY_THRESHOLD_MILLISECONDS = 2 * 60 * 1000; // 2 minutes
export const DEFAULT_LONG_RUNNING_THRESHOLD_MILLISECONDS = 5 * 60 * 1000; // 5 minutes
export const DEFAULT_EXCESSIVE_TOOL_CALLS_THRESHOLD = 10;
export const DEFAULT_REPEATED_COMMAND_THRESHOLD = 3;
export const DEFAULT_WATCHDOG_CHECK_INTERVAL_MILLISECONDS = 15 * 1000; // 15 seconds
export const DEFAULT_WARNING_REPEAT_INTERVAL_MILLISECONDS = 2 * 60 * 1000; // 2 minutes

const MAX_ACTIVITY_DETAIL_LENGTH = 160;

export type ConversationFinishStatus =
  | "saved"
  | "skipped"
  | "error"
  | "rate-limited"
  | "cancelled"
  | "stopped";

export interface ConversationWatchdogConfig {
  /** Warn if a conversation has no recorded activity for at least this long. */
  inactivityThresholdMilliseconds?: number;
  /** Warn if a conversation runs longer than this total duration. */
  longRunningThresholdMilliseconds?: number;
  /** Warn if a conversation issues at least this many subcommand/tool calls. */
  excessiveToolCallsThreshold?: number;
  /** Warn if a conversation repeats the exact same subcommand at least this many times. */
  repeatedCommandThreshold?: number;
  /** How often the background watchdog checks active conversations. */
  checkIntervalMilliseconds?: number;
  /** Minimum interval before repeating a warning with the same reason(s). */
  warningRepeatIntervalMilliseconds?: number;
}

export interface ConversationHealthWarning {
  conversationId: string;
  ref: string;
  workerId: number;
  tempLogPath: string;
  elapsedMilliseconds: number;
  idleMilliseconds: number;
  toolCallCount: number;
  reasons: string[];
  lastActivityDetail: string;
  message: string;
}

export interface ConversationSnapshot {
  conversationId: string;
  ref: string;
  workerId: number;
  tempLogPath: string;
  startedAtMilliseconds: number;
  lastActivityAtMilliseconds: number;
  lastActivityDetail: string;
  toolCallCount: number;
  hasWarned: boolean;
  finished: boolean;
}

export interface ParallelLogCoordinatorOptions {
  outputLogger?: TaskLogger;
  tempDirectory?: string;
  watchdog?: ConversationWatchdogConfig;
  now?: () => number;
  enableWatchdogTimer?: boolean;
  onWarning?: (warning: ConversationHealthWarning) => void;
}

/**
 * Resolves the effective worker concurrency from `--concurrency` and `--parallel` CLI options.
 * Supports `--parallel` (defaults to DEFAULT_PARALLEL_CONCURRENCY), `--parallel 4`,
 * or `--concurrency 4`. Returns 1 when neither option enables parallelism.
 */
export function resolveParallelConcurrency(options: {
  concurrency?: number;
  parallel?: unknown;
}): number {
  const parsePositiveInteger = (rawValue: unknown, flagName: string): number => {
    const parsedNumber = typeof rawValue === "number" ? rawValue : Number(rawValue);
    if (!Number.isInteger(parsedNumber) || parsedNumber < 1) {
      throw new Error(
        `Invalid ${flagName} value "${String(rawValue)}": expected a positive integer >= 1.`,
      );
    }
    return parsedNumber;
  };

  if (options.concurrency !== undefined) {
    return parsePositiveInteger(options.concurrency, "--concurrency");
  }

  if (options.parallel === undefined || options.parallel === false) {
    return 1;
  }

  if (options.parallel === true || options.parallel === "") {
    return DEFAULT_PARALLEL_CONCURRENCY;
  }

  return parsePositiveInteger(options.parallel, "--parallel");
}

/**
 * Formats a millisecond duration into a concise human-readable string (e.g. "42.3s", "3m 15s").
 */
export function formatDuration(milliseconds: number): string {
  const clampedMilliseconds = Math.max(0, milliseconds);
  if (clampedMilliseconds < 60_000) {
    return `${(clampedMilliseconds / 1000).toFixed(1)}s`;
  }
  const totalSeconds = Math.floor(clampedMilliseconds / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}h ${minutes}m ${seconds}s`;
  }
  return `${minutes}m ${seconds}s`;
}

function summarizeActivityDetail(detail: string): string {
  const firstNonEmptyLine = detail
    .split("\n")
    .map(line => line.trim())
    .find(line => line.length > 0);
  if (!firstNonEmptyLine) {
    return "";
  }
  if (firstNonEmptyLine.length <= MAX_ACTIVITY_DETAIL_LENGTH) {
    return firstNonEmptyLine;
  }
  return `${firstNonEmptyLine.slice(0, MAX_ACTIVITY_DETAIL_LENGTH - 3)}...`;
}

/**
 * Promise-chain mutex guaranteeing mutually exclusive execution of critical sections
 * (such as atomically posting a finished conversation's full temp log to stdout/stderr).
 */
export class AsyncLock {
  private tail: Promise<void> = Promise.resolve();

  public async runExclusive<T>(callback: () => T | Promise<T>): Promise<T> {
    const previous = this.tail;
    let releaseLock!: () => void;
    this.tail = new Promise<void>(resolve => {
      releaseLock = resolve;
    });
    await previous;
    try {
      return await callback();
    } finally {
      releaseLock();
    }
  }
}

interface InternalConversationState {
  conversationId: string;
  ref: string;
  workerId: number;
  tempLogPath: string;
  startedAtMilliseconds: number;
  lastActivityAtMilliseconds: number;
  lastActivityDetail: string;
  toolCallCount: number;
  commandCounts: Map<string, number>;
  hasWrittenOutput: boolean;
  hasWarned: boolean;
  lastWarnedAtMilliseconds?: number;
  lastWarnedReasonKey?: string;
  finished: boolean;
}

export interface ConversationLogSession {
  readonly conversationId: string;
  readonly ref: string;
  readonly workerId: number;
  readonly tempLogPath: string;
  readonly logger: TaskLogger;
  recordActivity: (detail?: string) => void;
  recordSubcommand: (command: string) => void;
  finish: (
    status: ConversationFinishStatus,
    progress?: {completed: number; total: number},
  ) => Promise<void>;
  getSnapshot: () => ConversationSnapshot;
}

/**
 * Coordinates per-conversation temporary log files, locked full-log flushing upon conversation
 * completion, and background watchdog alerts when any conversation shows signs of being stuck
 * or running too long.
 */
export class ParallelLogCoordinator {
  public readonly tempDirectory: string;
  public readonly outputLock = new AsyncLock();

  private readonly outputLogger: TaskLogger;
  private readonly now: () => number;
  private readonly ownsTempDirectory: boolean;
  private readonly inactivityThresholdMilliseconds: number;
  private readonly longRunningThresholdMilliseconds: number;
  private readonly excessiveToolCallsThreshold: number;
  private readonly repeatedCommandThreshold: number;
  private readonly checkIntervalMilliseconds: number;
  private readonly warningRepeatIntervalMilliseconds: number;
  private readonly onWarning?: (warning: ConversationHealthWarning) => void;
  private readonly activeConversations = new Map<string, InternalConversationState>();
  private sequenceNumber = 0;
  private watchdogTimer: NodeJS.Timeout | undefined;
  private disposed = false;
  private readonly exitCleanupHandler: () => void;

  constructor(options: ParallelLogCoordinatorOptions = {}) {
    this.outputLogger = options.outputLogger ?? console;
    this.now = options.now ?? Date.now;
    this.onWarning = options.onWarning;

    const watchdog = options.watchdog ?? {};
    this.inactivityThresholdMilliseconds = watchdog.inactivityThresholdMilliseconds
      ?? DEFAULT_INACTIVITY_THRESHOLD_MILLISECONDS;
    this.longRunningThresholdMilliseconds = watchdog.longRunningThresholdMilliseconds
      ?? DEFAULT_LONG_RUNNING_THRESHOLD_MILLISECONDS;
    this.excessiveToolCallsThreshold = watchdog.excessiveToolCallsThreshold
      ?? DEFAULT_EXCESSIVE_TOOL_CALLS_THRESHOLD;
    this.repeatedCommandThreshold = watchdog.repeatedCommandThreshold
      ?? DEFAULT_REPEATED_COMMAND_THRESHOLD;
    this.checkIntervalMilliseconds = watchdog.checkIntervalMilliseconds
      ?? DEFAULT_WATCHDOG_CHECK_INTERVAL_MILLISECONDS;
    this.warningRepeatIntervalMilliseconds = watchdog.warningRepeatIntervalMilliseconds
      ?? DEFAULT_WARNING_REPEAT_INTERVAL_MILLISECONDS;

    if (options.tempDirectory) {
      this.tempDirectory = options.tempDirectory;
      this.ownsTempDirectory = false;
      fs.mkdirSync(this.tempDirectory, {recursive: true});
    } else {
      this.tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "rsi-parallel-logs-"));
      this.ownsTempDirectory = true;
    }

    this.exitCleanupHandler = () => {
      this.cleanupTempDirectory();
    };
    process.once("exit", this.exitCleanupHandler);

    if (options.enableWatchdogTimer !== false && this.checkIntervalMilliseconds > 0) {
      this.watchdogTimer = setInterval(() => {
        this.checkConversationsHealth().catch(() => {});
      }, this.checkIntervalMilliseconds);
      if (typeof this.watchdogTimer?.unref === "function") {
        this.watchdogTimer.unref();
      }
    }
  }

  public startConversation(ref: string, workerId: number): ConversationLogSession {
    this.sequenceNumber += 1;
    const sequenceTag = String(this.sequenceNumber).padStart(4, "0");
    const sanitizedRef = sanitizeRefForFilename(ref) || "comment";
    const conversationId = `w${workerId}_${sequenceTag}_${sanitizedRef}`;
    const tempLogPath = path.join(this.tempDirectory, `${conversationId}.log`);
    const startedAtMilliseconds = this.now();

    const state: InternalConversationState = {
      conversationId,
      ref,
      workerId,
      tempLogPath,
      startedAtMilliseconds,
      lastActivityAtMilliseconds: startedAtMilliseconds,
      lastActivityDetail: "started",
      toolCallCount: 0,
      commandCounts: new Map(),
      hasWrittenOutput: false,
      hasWarned: false,
      finished: false,
    };

    // Create the temp log file immediately so watchdog warnings always reference an existing path
    // that operators can inspect with `tail -f`.
    try {
      fs.writeFileSync(tempLogPath, "");
    } catch {
      // Ignore write failures; appendLine will retry if possible
    }

    this.activeConversations.set(conversationId, state);

    const recordActivity = (detail?: string): void => {
      if (state.finished) return;
      state.lastActivityAtMilliseconds = this.now();
      if (detail) {
        const summarized = summarizeActivityDetail(detail);
        if (summarized) {
          state.lastActivityDetail = summarized;
        }
      }
    };

    const appendLine = (line: string): void => {
      state.hasWrittenOutput = true;
      try {
        fs.appendFileSync(tempLogPath, `${line}\n`);
      } catch {
        // Best-effort temp file write
      }
    };

    const logger: TaskLogger = {
      log: (message: string) => {
        appendLine(message);
        recordActivity(message);
      },
      error: (message: string) => {
        appendLine(`[ERROR] ${message}`);
        recordActivity(`[ERROR] ${message}`);
      },
    };

    const recordSubcommand = (command: string): void => {
      if (state.finished) return;
      state.toolCallCount += 1;
      const previousCount = state.commandCounts.get(command) ?? 0;
      const updatedCount = previousCount + 1;
      state.commandCounts.set(command, updatedCount);
      recordActivity(`subcommand: ${command}`);

      const hitRepeatedThreshold = this.repeatedCommandThreshold > 0
        && updatedCount >= this.repeatedCommandThreshold;
      const hitExcessiveThreshold = this.excessiveToolCallsThreshold > 0
        && state.toolCallCount >= this.excessiveToolCallsThreshold;
      if (hitRepeatedThreshold || hitExcessiveThreshold) {
        this.evaluateConversationHealth(state).catch(() => {});
      }
    };

    const finish = async (
      status: ConversationFinishStatus,
      progress?: {completed: number; total: number},
    ): Promise<void> => {
      if (state.finished) return;
      state.finished = true;
      this.activeConversations.delete(conversationId);

      const elapsedMilliseconds = Math.max(0, this.now() - state.startedAtMilliseconds);
      await this.flushConversationLog(state, status, elapsedMilliseconds, progress);
    };

    const getSnapshot = (): ConversationSnapshot => ({
      conversationId: state.conversationId,
      ref: state.ref,
      workerId: state.workerId,
      tempLogPath: state.tempLogPath,
      startedAtMilliseconds: state.startedAtMilliseconds,
      lastActivityAtMilliseconds: state.lastActivityAtMilliseconds,
      lastActivityDetail: state.lastActivityDetail,
      toolCallCount: state.toolCallCount,
      hasWarned: state.hasWarned,
      finished: state.finished,
    });

    return {
      conversationId,
      ref,
      workerId,
      tempLogPath,
      logger,
      recordActivity,
      recordSubcommand,
      finish,
      getSnapshot,
    };
  }

  public async logLocked(message: string): Promise<void> {
    await this.outputLock.runExclusive(() => {
      this.outputLogger.log(message);
    });
  }

  public async errorLocked(message: string): Promise<void> {
    await this.outputLock.runExclusive(() => {
      this.outputLogger.error(message);
    });
  }

  public async checkConversationsHealth(): Promise<ConversationHealthWarning[]> {
    const warnings: ConversationHealthWarning[] = [];
    for (const state of Array.from(this.activeConversations.values())) {
      // eslint-disable-next-line no-await-in-loop
      const warning = await this.evaluateConversationHealth(state);
      if (warning) {
        warnings.push(warning);
      }
    }
    return warnings;
  }

  public stopWatchdog(): void {
    if (this.watchdogTimer !== undefined) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = undefined;
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopWatchdog();
    process.removeListener("exit", this.exitCleanupHandler);
    this.activeConversations.clear();
    this.cleanupTempDirectory();
  }

  private async evaluateConversationHealth(
    state: InternalConversationState,
  ): Promise<ConversationHealthWarning | undefined> {
    if (state.finished) return undefined;

    const currentTimeMilliseconds = this.now();
    const elapsedMilliseconds = Math.max(0, currentTimeMilliseconds - state.startedAtMilliseconds);
    const idleMilliseconds = Math.max(
      0,
      currentTimeMilliseconds - state.lastActivityAtMilliseconds,
    );

    const reasons: string[] = [];
    const reasonCodes: string[] = [];

    if (
      this.inactivityThresholdMilliseconds > 0
      && idleMilliseconds >= this.inactivityThresholdMilliseconds
    ) {
      reasons.push(`no activity for ${formatDuration(idleMilliseconds)}`);
      reasonCodes.push("inactive");
    }

    if (
      this.longRunningThresholdMilliseconds > 0
      && elapsedMilliseconds >= this.longRunningThresholdMilliseconds
    ) {
      reasons.push(`running for ${formatDuration(elapsedMilliseconds)}`);
      reasonCodes.push("long_running");
    }

    if (
      this.excessiveToolCallsThreshold > 0
      && state.toolCallCount >= this.excessiveToolCallsThreshold
    ) {
      reasons.push(`${state.toolCallCount} tool calls`);
      reasonCodes.push("excessive_tools");
    }

    let mostRepeatedCommand: {command: string; count: number} | undefined;
    for (const [command, count] of state.commandCounts.entries()) {
      if (
        this.repeatedCommandThreshold > 0
        && count >= this.repeatedCommandThreshold
        && (!mostRepeatedCommand || count > mostRepeatedCommand.count)
      ) {
        mostRepeatedCommand = {command, count};
      }
    }
    if (mostRepeatedCommand) {
      const summarizedCommand = summarizeActivityDetail(mostRepeatedCommand.command);
      reasons.push(
        `repeated subcommand ${mostRepeatedCommand.count}x ("${summarizedCommand}")`,
      );
      reasonCodes.push(`repeated_command:${mostRepeatedCommand.command}`);
    }

    if (reasons.length === 0) {
      return undefined;
    }

    const reasonKey = reasonCodes.join("|");
    const hasNewReason = state.lastWarnedReasonKey !== reasonKey;
    const elapsedSinceLastWarning = state.lastWarnedAtMilliseconds === undefined
      ? Infinity
      : currentTimeMilliseconds - state.lastWarnedAtMilliseconds;

    if (!hasNewReason && elapsedSinceLastWarning < this.warningRepeatIntervalMilliseconds) {
      return undefined;
    }

    state.hasWarned = true;
    state.lastWarnedAtMilliseconds = currentTimeMilliseconds;
    state.lastWarnedReasonKey = reasonKey;

    const message = `[Watchdog] Conversation ${state.ref} (worker ${state.workerId}) `
      + `shows signs of being stuck/slow: ${reasons.join(", ")} `
      + `(elapsed: ${formatDuration(elapsedMilliseconds)}, `
      + `last activity: "${state.lastActivityDetail}"). `
      + `Temp log: ${state.tempLogPath}`;

    const warning: ConversationHealthWarning = {
      conversationId: state.conversationId,
      ref: state.ref,
      workerId: state.workerId,
      tempLogPath: state.tempLogPath,
      elapsedMilliseconds,
      idleMilliseconds,
      toolCallCount: state.toolCallCount,
      reasons,
      lastActivityDetail: state.lastActivityDetail,
      message,
    };

    let emitted = false;
    await this.outputLock.runExclusive(() => {
      // Re-check finished inside the lock in case the conversation finished while waiting
      if (state.finished) return;
      emitted = true;
      this.outputLogger.error(message);
      this.onWarning?.(warning);
    });

    return emitted ? warning : undefined;
  }

  private async flushConversationLog(
    state: InternalConversationState,
    status: ConversationFinishStatus,
    elapsedMilliseconds: number,
    progress?: {completed: number; total: number},
  ): Promise<void> {
    await this.outputLock.runExclusive(() => {
      let bufferedContent = "";
      try {
        if (fs.existsSync(state.tempLogPath)) {
          bufferedContent = fs.readFileSync(state.tempLogPath, "utf-8").trimEnd();
        }
      } catch {
        bufferedContent = "";
      }

      const headerParts = [
        `Worker ${state.workerId}`,
        ...(progress ? [`${progress.completed}/${progress.total}`] : []),
        formatDuration(elapsedMilliseconds),
        status,
        ...(state.hasWarned ? ["previously flagged"] : []),
      ];

      if (bufferedContent.length > 0) {
        const formattedBlock = `\n--- [${headerParts.join(" | ")}] ${state.ref} ---\n`
          + `${bufferedContent}\n`
          + `--- [End] ${state.ref} ---`;
        this.outputLogger.log(formattedBlock);
      } else if (state.hasWarned) {
        this.outputLogger.log(
          `[Watchdog] Resolved: ${state.ref} (worker ${state.workerId}) `
          + `finished after ${formatDuration(elapsedMilliseconds)} (${status}).`,
        );
      }

      try {
        fs.rmSync(state.tempLogPath, {force: true});
      } catch {
        // Best-effort temp log removal
      }
    });
  }

  private cleanupTempDirectory(): void {
    if (!this.ownsTempDirectory) return;
    try {
      fs.rmSync(this.tempDirectory, {recursive: true, force: true});
    } catch {
      // Best-effort cleanup
    }
  }
}
