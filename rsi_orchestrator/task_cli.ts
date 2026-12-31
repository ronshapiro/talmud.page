/* eslint-disable no-console */
import * as yargs from "yargs";
import {hideBin} from "yargs/helpers";
import {books} from "../books";
import {readGenerationRecord} from "../precomputed/rsi_state/generation_record";
import {getTaskModelConfig} from "../precomputed/rsi_state/model_routing";
import {splitOnBookName} from "../refs";
import {
  buildManagedPathsForTask,
  commitAndPushPendingCandidates,
  makeRealCommitPendingDeps,
  UpdateApiTestsMode,
} from "./commit_pending";
import {LongThreadSessionManager} from "./long_thread_session";
import {
  ConversationWatchdogConfig,
  resolveParallelConcurrency,
} from "./parallel_logger";
import {
  generateTaskCandidate,
  recordTaskGeneration,
  runTaskWithSignalHandling,
} from "./rsi_task_engine";
import {CandidateScope, RsiTaskDefinition, TaskCandidate} from "./rsi_task_types";

/**
 * Shared CLI entrypoint for any `RsiTaskDefinition`. Kept separate from core task modules because
 * `yargs` ships ESM-only and breaks under Jest — tests import core modules without pulling this in.
 */
export async function runTaskCli<TCandidate extends TaskCandidate, TOutput>(
  task: RsiTaskDefinition<TCandidate, TOutput>,
  options?: {
    argv?: string[];
    commandName?: string;
  },
): Promise<void> {
  const rawArguments = options?.argv ?? hideBin(process.argv);
  const commandName = options?.commandName ?? `ts-node rsi_orchestrator/run_task_cli.ts ${task.taskType}`;

  const FLAGS = yargs(rawArguments)
    .options({
      section: {type: "string", describe: 'only process this specific section/page, e.g. "77" or "77a"'},
      startPage: {
        type: "string",
        describe: 'start processing from this page onwards, e.g. "10b" or "10" (or "Zevachim 10b")',
      },
      startBook: {
        type: "string",
        describe: "when processing across all tractates, start from this book onwards",
      },
      limit: {type: "number", describe: "cap the number of candidates processed"},
      backend: {
        choices: ["claude", "agy", "claude-long-thread", "agy-long-thread", "ollama", "gemini-api", "t3"] as const,
        describe: 'agent backend to use ("claude", "agy", "claude-long-thread", "agy-long-thread", "ollama", "gemini-api", or "t3")',
      },
      critiqueBackend: {
        choices: ["claude", "agy", "ollama", "gemini-api", "t3"] as const,
        alias: ["critique-backend"],
        describe: "backend to use for critique if different from --backend (e.g. agy to judge ollama)",
      },
      critiqueModel: {
        type: "string",
        alias: ["critique-model"],
        describe: "model to use for critique if different from default",
      },
      modelConfig: {
        type: "string",
        alias: ["backend-config", "backendConfig", "model-config"],
        describe: 'model routing configuration preset for the backend (e.g. "claude-sonnet-4.6")',
      },
      model: {type: "string", describe: "model override to use for generation"},
      push: {type: "boolean", default: true, describe: "whether to commit and push candidates"},
      debug: {
        type: "boolean",
        default: true,
        describe: "whether to print debugging output for subcommands and progress",
      },
      continuous: {
        type: "boolean",
        default: false,
        describe: "run continuously for a fixed duration, pausing and checking hourly when quota is exhausted",
      },
      durationHours: {
        type: "number",
        alias: ["hours", "duration-hours"],
        describe: "duration in hours for continuous mode (default: 24)",
      },
      checkIntervalMinutes: {
        type: "number",
        default: 60,
        describe: "interval in minutes to wait before re-checking quota when exhausted (default: 60)",
      },
      concurrency: {
        type: "number",
        alias: ["parallel", "parallelism"],
        requiresArg: true,
        describe: "number of conversations to run in parallel (requires a positive integer; default: 1)",
      },
      stuckThresholdSeconds: {
        type: "number",
        alias: ["stuck-threshold-seconds"],
        describe: "warn if a parallel conversation has no activity for this many seconds (default: 120)",
      },
      slowThresholdSeconds: {
        type: "number",
        alias: ["slow-threshold-seconds"],
        describe: "warn if a parallel conversation runs longer than this many seconds (default: 300)",
      },
      needsHuman: {
        type: "boolean",
        default: false,
        alias: ["needs-human"],
        describe: "only retry candidates whose generation record is marked with needsHumanAttention",
      },
      talmudOnly: {
        type: "boolean",
        default: false,
        alias: ["talmud-only"],
        describe: "only include Talmud masechtot when processing across books",
      },
    })
    .parseSync();

  let concurrency: number;
  try {
    concurrency = resolveParallelConcurrency({
      concurrency: FLAGS.concurrency,
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
    return;
  }

  const watchdogConfig: ConversationWatchdogConfig = {};
  if (FLAGS.stuckThresholdSeconds !== undefined) {
    if (!Number.isFinite(FLAGS.stuckThresholdSeconds) || FLAGS.stuckThresholdSeconds <= 0) {
      console.error("--stuck-threshold-seconds must be a positive number.");
      process.exitCode = 1;
      return;
    }
    watchdogConfig.inactivityThresholdMilliseconds = FLAGS.stuckThresholdSeconds * 1000;
  }
  if (FLAGS.slowThresholdSeconds !== undefined) {
    if (!Number.isFinite(FLAGS.slowThresholdSeconds) || FLAGS.slowThresholdSeconds <= 0) {
      console.error("--slow-threshold-seconds must be a positive number.");
      process.exitCode = 1;
      return;
    }
    watchdogConfig.longRunningThresholdMilliseconds = FLAGS.slowThresholdSeconds * 1000;
  }

  const isContinuous = FLAGS.continuous || FLAGS.durationHours !== undefined;
  const durationHours = FLAGS.durationHours ?? 24;
  const checkIntervalMilliseconds = (FLAGS.checkIntervalMinutes ?? 60) * 60 * 1000;

  const rawBookName = FLAGS._[0] as string | undefined;
  const canonicalBookName = (rawBookName && rawBookName !== "all")
    ? books.canonicalNameOrUndefined(rawBookName)
    : undefined;
  const bookName = canonicalBookName ?? rawBookName;
  if (!isContinuous && (!bookName || (bookName !== "all" && !books.byCanonicalName[bookName]))) {
    console.error(
      `Usage: ${commandName} [<BookName> | all] `
      + "[--section 77] [--start-page 10b] [--start-book <name>] [--limit 2] "
      + "[--backend agy|claude|ollama|gemini-api|t3] [--model-config <name>] [--model <name>] "
      + "[--no-push] [--no-debug] [--parallel <N> | --concurrency <N>] "
      + "[--stuck-threshold-seconds 120] [--slow-threshold-seconds 300] "
      + "[--continuous] [--duration-hours 24] [--check-interval-minutes 60]");
    process.exitCode = 1;
    return;
  }
  if (bookName && bookName !== "all" && !books.byCanonicalName[bookName]) {
    console.error(`Unknown book: "${rawBookName}"`);
    process.exitCode = 1;
    return;
  }

  let {startBook, startPage} = FLAGS;

  if (startBook) {
    const canonicalStartBook = books.canonicalNameOrUndefined(startBook);
    if (canonicalStartBook) {
      startBook = canonicalStartBook;
    }
  }

  if (startPage && (!bookName || bookName === "all") && startPage.includes(" ")) {
    const [parsedBook, parsedSection] = splitOnBookName(startPage);
    const canonicalParsedBook = books.canonicalNameOrUndefined(parsedBook);
    if (canonicalParsedBook) {
      startBook = startBook ?? canonicalParsedBook;
      startPage = parsedSection;
    }
  }

  const scopeLabel = bookName && bookName !== "all" ? bookName : "all tractates";
  const scope: CandidateScope = {
    bookName,
    section: FLAGS.section,
    startBook,
    startPage,
    talmudOnly: FLAGS.talmudOnly,
  };

  const resolvedModelConfig = getTaskModelConfig(task.taskType, {
    configName: FLAGS.modelConfig,
    backend: FLAGS.backend,
  });
  const effectiveBackend = FLAGS.backend ?? resolvedModelConfig?.backend;
  if (!effectiveBackend) {
    throw new Error("No backend configured");
  }

  const effectiveCritiqueBackend = FLAGS.critiqueBackend ?? effectiveBackend;
  const critiqueBackendConfiguration = FLAGS.critiqueBackend
    ? getTaskModelConfig(task.taskType, {backend: FLAGS.critiqueBackend})
    : undefined;
  const effectiveCritiqueModel = FLAGS.critiqueModel
    ?? critiqueBackendConfiguration?.critiqueModel
    ?? resolvedModelConfig.critiqueModel;

  if (FLAGS.debug) {
    console.log(
      `[Config] Task: ${task.taskType}`
      + ` | Backend: ${effectiveBackend}`
      + `${FLAGS.modelConfig ? ` (preset: ${FLAGS.modelConfig})` : ""}`
      + ` | Generation: ${FLAGS.model ?? resolvedModelConfig.generateModel}`
      + (task.buildCritiquePrompt
        ? ` | Critique Backend: ${effectiveCritiqueBackend} | Critique Model: ${effectiveCritiqueModel}`
        : " | Critique: none")
      + `${concurrency > 1 ? ` | Concurrency: ${concurrency}` : ""}`);
  }

  const attemptedNeedsHumanRefs = new Set<string>();

  function getCandidates(): TCandidate[] {
    if (FLAGS.needsHuman) {
      if (!task.listNeedsHumanCandidates) {
        throw new Error(`Task "${task.taskType}" does not support --needs-human.`);
      }
      return task.listNeedsHumanCandidates(scope, attemptedNeedsHumanRefs);
    }
    return task.listCandidates(scope);
  }

  function isCandidateFresh(candidate: TCandidate): boolean {
    if (FLAGS.needsHuman) {
      if (attemptedNeedsHumanRefs.has(candidate.ref)) return true;
      const record = readGenerationRecord(task.taskType, candidate.page, candidate.ref);
      return !record?.needsHumanAttention;
    }
    return task.isFresh(candidate);
  }

  const sessionManagersByWorker = new Map<number, LongThreadSessionManager>();
  function getSessionManagerForWorker(workerId = 1): LongThreadSessionManager {
    let manager = sessionManagersByWorker.get(workerId);
    if (!manager) {
      manager = new LongThreadSessionManager();
      sessionManagersByWorker.set(workerId, manager);
    }
    return manager;
  }

  const managedPaths = buildManagedPathsForTask(
    task.taskType,
    task.managedOutputPaths,
    task.updatesApiRequestHandlerTests !== false,
  );
  const updateApiTestsMode: UpdateApiTestsMode = task.updatesApiRequestHandlerTests === undefined
    ? "if-ai-additions-changed"
    : task.updatesApiRequestHandlerTests;

  const performCommitAndPush = async () => {
    console.log("\nCommitting and pushing pending candidates...");
    await commitAndPushPendingCandidates({
      task: task.taskType,
      backend: effectiveBackend,
      prBodyDescription: task.prBodyDescription,
      formatPrHighlights: task.formatPrHighlights,
    }, makeRealCommitPendingDeps({
      debug: FLAGS.debug,
      managedPaths,
      updateApiTestsMode,
    }));
  };

  console.log(
    `[Signal] Process PID: ${process.pid}. Send SIGINT to finish the `
    + `${concurrency > 1 ? "active items" : "current item"} and `
    + "create PR (send SIGINT twice to cancel and quit immediately), or SIGTERM/SIGUSR1/SIGUSR2 "
    + "to stop immediately.");

  function listBatchCandidates(): TCandidate[] {
    let candidates = getCandidates();
    // Filter freshness before slicing to --limit so a small limit doesn't slice into fresh items.
    candidates = candidates.filter(candidate => !isCandidateFresh(candidate));
    const sliced = FLAGS.limit !== undefined ? candidates.slice(0, FLAGS.limit) : candidates;
    if (FLAGS.debug) {
      console.log(
        `Found ${sliced.length} candidate(s) to process for ${scopeLabel}`
        + `${FLAGS.section ? ` (section ${FLAGS.section})` : ""}.`);
    }
    return sliced;
  }

  await runTaskWithSignalHandling<TCandidate, TOutput>({
    isContinuous,
    concurrency,
    watchdogConfig,
    debug: FLAGS.debug,
    taskLabel: task.taskType,
    listCandidates: isContinuous ? getCandidates : listBatchCandidates,
    isFresh: isCandidateFresh,
    generate: (candidate, executionControl) => {
      if (FLAGS.needsHuman) {
        attemptedNeedsHumanRefs.add(candidate.ref);
      }
      const candidateLogger = executionControl.logger ?? console;
      if (FLAGS.debug) {
        candidateLogger.log(
          concurrency > 1 ? `[Candidate] ${candidate.ref}` : `\n[Candidate] ${candidate.ref}`,
        );
      }
      return generateTaskCandidate(task, candidate, {
        backend: effectiveBackend,
        critiqueBackend: FLAGS.critiqueBackend,
        critiqueModel: FLAGS.critiqueModel,
        model: FLAGS.model,
        modelConfig: FLAGS.modelConfig,
        debug: FLAGS.debug,
        logger: candidateLogger,
        onActivity: executionControl.onActivity,
        onSubcommand: executionControl.onSubcommand,
        sessionManager: getSessionManagerForWorker(executionControl.workerId),
        signal: executionControl.signal,
        shouldStop: executionControl.shouldStop,
      });
    },
    saveOutput: (candidate, generated, context) => {
      const candidateLogger = context?.logger ?? console;
      if (FLAGS.debug) {
        candidateLogger.log(`Saved pending output for ${candidate.ref}`);
      }
      task.saveOutput(candidate, generated, context);
    },
    recordGeneration: (candidate, generated) => recordTaskGeneration(task, candidate, generated),
    commitAndPush: FLAGS.push ? performCommitAndPush : undefined,
    continuous: isContinuous
      ? {
        durationMilliseconds: durationHours * 60 * 60 * 1000,
        checkIntervalMilliseconds,
      }
      : undefined,
    signalOptions: {
      logger: console,
    },
  });
}
