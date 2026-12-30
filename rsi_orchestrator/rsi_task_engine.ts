import {recordContextUsage} from "../precomputed/rsi_state/context_usage_log";
import {
  readGenerationRecord,
  upsertGenerationRecord,
} from "../precomputed/rsi_state/generation_record";
import {getTaskModelConfig} from "../precomputed/rsi_state/model_routing";
import {
  checkTextStaleness,
  DEFAULT_STALENESS_THRESHOLDS,
  StalenessStatus,
} from "../precomputed/rsi_state/staleness";
import {AgentError, getAgentRunner, stopAllActiveAgents} from "./agent_runner";
import {extractRequestedRefs} from "./context_fetch";
import {isLongThreadBackend, LongThreadSessionManager} from "./long_thread_session";
import {
  ConversationHealthWarning,
  ConversationWatchdogConfig,
  TaskLogger,
} from "./parallel_logger";
import {
  CandidateExecutionContext,
  CandidateScope,
  CritiqueOutcome,
  CritiqueVerdict,
  ExhaustedAttemptsInfo,
  GeneratedOutput,
  PreparedPrompt,
  RsiTaskDefinition,
  TaskCandidate,
  TaskExecutionOptions,
  TaskRunResult,
  ValidationResult,
} from "./rsi_task_types";
import {RsiSignalHandler, setupRsiSignalHandler} from "./signal_handler";
import {createQueueWorker, QueueWorkerStrategy, WorkQueue} from "./work_queue";

export const DEFAULT_MAX_GENERATION_ATTEMPTS = 5;
export const DEFAULT_CHECK_INTERVAL_MILLISECONDS = 60 * 60 * 1000; // 1 hour

export const CONTEXT_FETCH_ALLOWED_TOOLS = [
  "Bash(npm run get-*)",
  "Bash(npm run search *)",
  "Bash(npm run wikipedia *)",
  "Bash(npx ts-node rsi_orchestrator/context_fetch_cli.ts *)",
  "Bash(curl *wikipedia.org*)",
];

export function sumCost(...costs: (number | undefined)[]): number | undefined {
  if (costs.every(cost => cost === undefined)) return undefined;
  return costs.reduce((total: number, cost) => total + (cost ?? 0), 0);
}

export function parseJsonResponse<TValue>(text: string): TValue {
  const trimmed = text.trim();
  // Defensive against an occasional markdown code fence around the JSON.
  const stripped = trimmed.replace(/^```(?:json)?\n?/, "").replace(/\n?```$/, "").trim();
  try {
    return JSON.parse(stripped) as TValue;
  } catch (e) {
    // If there is preamble or postamble, extract the first outermost {...} block.
    const match = stripped.match(/{[\S\s]*}/);
    if (match) {
      return JSON.parse(match[0]) as TValue;
    }
    throw e;
  }
}

/**
 * Standard freshness check combining generation-record staleness detection, the
 * `needsHumanAttention` sentinel, and a task-specific check that the output artifact exists.
 */
export function checkGenerationRecordFreshness(
  taskType: string,
  page: string,
  ref: string,
  currentSourceText: string,
  hasValidArtifact: () => boolean,
): boolean {
  const record = readGenerationRecord(taskType, page, ref);
  if (!record) return false;
  const staleness = checkTextStaleness(
    record.sourceText, currentSourceText, DEFAULT_STALENESS_THRESHOLDS);
  if (staleness.status !== StalenessStatus.Fresh) return false;
  if (record.needsHumanAttention) return true;
  return hasValidArtifact();
}

export function recordTaskGeneration<TCandidate extends TaskCandidate, TOutput>(
  task: Pick<RsiTaskDefinition<TCandidate, TOutput>,
    "taskType" | "promptVersion" | "getSourceText" | "getSourceRefs">,
  candidate: TCandidate,
  generated: GeneratedOutput<TOutput>,
): void {
  upsertGenerationRecord(task.taskType, candidate.page, candidate.ref, {
    sourceRefs: task.getSourceRefs ? task.getSourceRefs(candidate) : [candidate.ref],
    sourceText: task.getSourceText(candidate),
    model: generated.model ?? "unknown",
    promptVersion: task.promptVersion,
    generatedAt: new Date().toISOString(),
    dependsOn: generated.contextRefsUsed,
    costUsd: generated.costUsd,
  });
}

export function recordTaskNeedsHuman<TCandidate extends TaskCandidate, TOutput>(
  task: Pick<RsiTaskDefinition<TCandidate, TOutput>,
    "taskType" | "promptVersion" | "getSourceText" | "getSourceRefs">,
  candidate: TCandidate,
  failure: ExhaustedAttemptsInfo,
): void {
  upsertGenerationRecord(task.taskType, candidate.page, candidate.ref, {
    sourceRefs: task.getSourceRefs ? task.getSourceRefs(candidate) : [candidate.ref],
    sourceText: task.getSourceText(candidate),
    model: failure.model ?? "unknown",
    promptVersion: task.promptVersion,
    generatedAt: new Date().toISOString(),
    dependsOn: [],
    costUsd: failure.costUsd,
    needsHumanAttention: true,
    failureReason: failure.reason,
  });
}

export async function runGenerateAgentCall<TCandidate extends TaskCandidate, TOutput>(
  task: RsiTaskDefinition<TCandidate, TOutput>,
  candidate: TCandidate,
  priorFeedback?: string,
  options?: TaskExecutionOptions,
): Promise<GeneratedOutput<TOutput>> {
  const modelConfig = getTaskModelConfig(task.taskType, {
    configName: options?.modelConfig,
    backend: options?.backend,
  });
  const backend = options?.backend ?? modelConfig?.backend;
  if (!backend) {
    throw new Error("No backend configured for generation");
  }
  const model = options?.model ?? modelConfig.generateModel;
  const runner = getAgentRunner(backend);
  const logger = options?.logger ?? console;
  if (options?.debug) {
    logger.log(`  [generate] running ${backend} (${model ?? "default model"})...`);
  }

  const isLongThread = isLongThreadBackend(backend);
  const allowedTools = task.allowedTools ?? CONTEXT_FETCH_ALLOWED_TOOLS;
  let preparedPrompt: PreparedPrompt = task.buildGenerationPrompt(candidate, priorFeedback);
  let sessionId: string | undefined;
  let resumeSession = false;

  if (isLongThread && options?.sessionManager) {
    const sessionInfo = options.sessionManager.prepareGenerateSession(
      candidate,
      backend,
      priorFeedback !== undefined && priorFeedback.length > 0,
    );
    sessionId = sessionInfo.sessionId;
    resumeSession = sessionInfo.isResume;
    if (resumeSession && task.buildContinuationGenerationPrompt) {
      preparedPrompt = task.buildContinuationGenerationPrompt(candidate);
    }
  }

  let promptText = preparedPrompt.prompt;
  if (backend === "ollama" && allowedTools.length > 0) {
    promptText += "\n\nNo tools or lookups are available in this environment — ignore the tool "
      + "instructions above and complete the task from the provided text and your own knowledge.";
  }

  const promptImages = preparedPrompt.images ?? [];
  const result = await runner(promptText, {
    model,
    allowedTools,
    debug: options?.debug,
    logger,
    onActivity: options?.onActivity,
    sessionId,
    resumeSession,
    signal: options?.signal,
    images: promptImages.length > 0 ? promptImages : undefined,
    onToolUse: toolUse => {
      const command = (toolUse.input as {command?: string; CommandLine?: string})?.command
        ?? (toolUse.input as {command?: string; CommandLine?: string})?.CommandLine;
      if (command) {
        options?.onSubcommand?.(command);
      }
    },
  });

  const finalModel = result.model ?? model;
  if (isLongThread && options?.sessionManager) {
    options.sessionManager.recordGenerateResult(result.sessionId, result.totalTokens);
  }
  recordContextUsage({
    taskType: task.taskType,
    ref: candidate.ref,
    callKind: "generate",
    toolUses: result.toolUses,
    costUsd: result.costUsd,
    model: finalModel,
  }, candidate.page);

  const parsedOutput = task.parseGenerationOutput(result.text, candidate, promptImages);
  return {
    output: parsedOutput,
    model: finalModel,
    costUsd: result.costUsd,
    contextRefsUsed: extractRequestedRefs(result.toolUses),
    durationSeconds: result.durationSeconds,
  };
}

export async function runCritiqueAgentCall<TCandidate extends TaskCandidate, TOutput>(
  task: RsiTaskDefinition<TCandidate, TOutput>,
  candidate: TCandidate,
  output: TOutput,
  options?: TaskExecutionOptions,
): Promise<CritiqueOutcome> {
  if (!task.buildCritiquePrompt) {
    throw new Error(`Task "${task.taskType}" does not define a critique prompt`);
  }
  const modelConfig = getTaskModelConfig(task.taskType, {
    configName: options?.modelConfig,
    backend: options?.backend,
  });
  const critiqueBackend = options?.critiqueBackend
    ?? modelConfig?.critiqueBackend
    ?? options?.backend
    ?? modelConfig?.backend;
  if (!critiqueBackend) {
    throw new Error("No backend configured for critique");
  }
  const critiqueBackendConfig = options?.critiqueBackend
    ? getTaskModelConfig(task.taskType, {backend: options.critiqueBackend})
    : undefined;
  const model = options?.critiqueModel
    ?? (modelConfig?.critiqueBackend ? modelConfig.critiqueModel : undefined)
    ?? critiqueBackendConfig?.critiqueModel
    ?? (options?.modelConfig
      ? modelConfig.critiqueModel
      : (options?.model ?? modelConfig.critiqueModel));
  const runner = getAgentRunner(critiqueBackend);
  const logger = options?.logger ?? console;
  if (options?.debug) {
    logger.log(`  [critique] running ${critiqueBackend} (${model ?? "default model"})...`);
  }

  const isLongThread = isLongThreadBackend(critiqueBackend);
  const allowedTools = task.allowedTools ?? CONTEXT_FETCH_ALLOWED_TOOLS;
  let preparedPrompt: PreparedPrompt = task.buildCritiquePrompt(candidate, output);
  let sessionId: string | undefined;
  let resumeSession = false;

  if (isLongThread && options?.sessionManager) {
    const sessionInfo = options.sessionManager.prepareCritiqueSession(critiqueBackend);
    sessionId = sessionInfo.sessionId;
    resumeSession = sessionInfo.isResume;
    if (resumeSession && task.buildContinuationCritiquePrompt) {
      preparedPrompt = task.buildContinuationCritiquePrompt(candidate, output);
    }
  }

  let promptText = preparedPrompt.prompt;
  if (critiqueBackend === "ollama" && allowedTools.length > 0) {
    promptText += "\n\nNo tools or lookups are available in this environment — ignore the tool "
      + "instructions above and critique based on the provided text and your own knowledge.";
  }

  const promptImages = preparedPrompt.images ?? [];
  const result = await runner(promptText, {
    model,
    allowedTools,
    debug: options?.debug,
    logger,
    onActivity: options?.onActivity,
    sessionId,
    resumeSession,
    signal: options?.signal,
    images: promptImages.length > 0 ? promptImages : undefined,
    onToolUse: toolUse => {
      const command = (toolUse.input as {command?: string; CommandLine?: string})?.command
        ?? (toolUse.input as {command?: string; CommandLine?: string})?.CommandLine;
      if (command) {
        options?.onSubcommand?.(command);
      }
    },
  });

  const finalModel = result.model ?? model;
  const parseVerdict = task.parseCritiqueVerdict
    ?? ((rawText: string) => parseJsonResponse<CritiqueVerdict>(rawText));
  const verdict = parseVerdict(result.text);
  const outcome: CritiqueOutcome = {
    verdict,
    costUsd: result.costUsd,
    contextRefsUsed: extractRequestedRefs(result.toolUses),
  };
  if (isLongThread && options?.sessionManager) {
    options.sessionManager.recordCritiqueOutcome(outcome, result.sessionId, result.totalTokens);
  }
  recordContextUsage({
    taskType: task.taskType,
    ref: candidate.ref,
    callKind: "critique",
    toolUses: result.toolUses,
    costUsd: result.costUsd,
    model: finalModel,
  }, candidate.page);
  return outcome;
}

export interface SelfCritiqueDependencies<TCandidate extends TaskCandidate, TOutput> {
  generate: (candidate: TCandidate, priorFeedback?: string) => Promise<GeneratedOutput<TOutput>>;
  normalizeOutput?: (candidate: TCandidate, output: TOutput) => TOutput;
  validate?: (candidate: TCandidate, output: TOutput) => ValidationResult;
  critique?: (candidate: TCandidate, output: TOutput) => Promise<CritiqueOutcome>;
  formatErrorFeedback?: (error: unknown) => string;
  maxAttempts?: number;
  shouldStop?: () => boolean;
  onExhaustedAttempts?: (failure: ExhaustedAttemptsInfo) => void;
  logger?: TaskLogger;
}

/**
 * Generic bounded generate -> validate -> (optional) self-critique -> retry loop.
 * Propagates cancellation and rate-limit errors immediately; turns parse/validation/critique
 * failures into feedback for the next attempt up to `maxAttempts`.
 */
export async function generateWithSelfCritique<TCandidate extends TaskCandidate, TOutput>(
  candidate: TCandidate,
  dependencies: SelfCritiqueDependencies<TCandidate, TOutput>,
): Promise<GeneratedOutput<TOutput> | undefined> {
  const maxAttempts = dependencies.maxAttempts ?? DEFAULT_MAX_GENERATION_ATTEMPTS;
  let feedback: string | undefined;
  let totalCost: number | undefined;
  let lastModel: string | undefined;
  let lastReason = "unknown error";

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (dependencies.shouldStop?.()) {
      return undefined;
    }
    let generated: GeneratedOutput<TOutput>;
    let outcome: CritiqueOutcome | undefined;
    try {
      // eslint-disable-next-line no-await-in-loop
      generated = await dependencies.generate(candidate, feedback);
      lastModel = generated.model ?? lastModel;
      if (dependencies.normalizeOutput) {
        generated = {
          ...generated,
          output: dependencies.normalizeOutput(candidate, generated.output),
        };
      }
      if (dependencies.shouldStop?.()) {
        return undefined;
      }
      if (dependencies.validate) {
        const validation = dependencies.validate(candidate, generated.output);
        if (!validation.valid) {
          totalCost = sumCost(totalCost, generated.costUsd);
          lastReason = validation.reason ?? "Validation rejected the generated output";
          feedback = lastReason;
          continue;
        }
      }
      if (!dependencies.critique) {
        totalCost = sumCost(totalCost, generated.costUsd);
        return {...generated, costUsd: totalCost};
      }
      // eslint-disable-next-line no-await-in-loop
      outcome = await dependencies.critique(candidate, generated.output);
    } catch (e) {
      if (e instanceof AgentError && e.isCancelled) throw e;
      if (dependencies.shouldStop?.()) return undefined;
      if (e instanceof AgentError && e.isRateLimited) throw e;
      lastReason = dependencies.formatErrorFeedback
        ? dependencies.formatErrorFeedback(e)
        : `Your previous response errored rather than producing a usable result: ${e}. `
          + "Respond with ONLY the requested JSON object — no other text.";
      feedback = lastReason;
      continue;
    }
    totalCost = sumCost(totalCost, generated.costUsd, outcome.costUsd);
    if (outcome.verdict.valid) {
      const contextRefsUsed = Array.from(
        new Set([...generated.contextRefsUsed, ...outcome.contextRefsUsed]));
      return {...generated, costUsd: totalCost, contextRefsUsed};
    }
    lastReason = outcome.verdict.reason ?? "Critique rejected the edit";
    feedback = lastReason;
  }

  if (dependencies.shouldStop?.()) {
    return undefined;
  }
  const logger = dependencies.logger ?? console;
  logger.error(
    `Giving up on ${candidate.ref} after ${maxAttempts} attempts `
    + `(marking for human attention): ${lastReason}`);
  dependencies.onExhaustedAttempts?.({
    reason: lastReason,
    attempts: maxAttempts,
    costUsd: totalCost,
    model: lastModel,
  });
  return undefined;
}

/**
 * Generates and (optionally) validates/critiques one candidate for any `RsiTaskDefinition`,
 * recording a `needsHumanAttention` generation record if all attempts are exhausted.
 */
export async function generateTaskCandidate<TCandidate extends TaskCandidate, TOutput>(
  task: RsiTaskDefinition<TCandidate, TOutput>,
  candidate: TCandidate,
  options?: TaskExecutionOptions,
): Promise<GeneratedOutput<TOutput> | undefined> {
  const isLongThread = isLongThreadBackend(options?.backend);
  const sessionManager = options?.sessionManager
    ?? (isLongThread ? new LongThreadSessionManager() : undefined);
  const effectiveOptions: TaskExecutionOptions = {
    ...options,
    sessionManager,
  };
  const logger = effectiveOptions.logger ?? console;

  try {
    return await generateWithSelfCritique<TCandidate, TOutput>(candidate, {
      maxAttempts: task.maxAttempts,
      shouldStop: options?.shouldStop,
      logger,
      normalizeOutput: task.normalizeOutput,
      validate: task.validateOutput,
      formatErrorFeedback: task.formatParseErrorFeedback,
      onExhaustedAttempts: failure => {
        if (options?.onExhaustedAttempts) {
          options.onExhaustedAttempts(failure);
        } else {
          recordTaskNeedsHuman(task, candidate, failure);
        }
      },
      generate: (currentCandidate, priorFeedback) => {
        if (effectiveOptions.debug && priorFeedback) {
          logger.log(`  [retry] feedback from previous attempt: ${priorFeedback}`);
        }
        return runGenerateAgentCall(task, currentCandidate, priorFeedback, effectiveOptions);
      },
      critique: task.buildCritiquePrompt
        ? async (currentCandidate, output) => {
          const outcome = await runCritiqueAgentCall(
            task, currentCandidate, output, effectiveOptions,
          );
          if (effectiveOptions.debug) {
            if (outcome.verdict.valid) {
              logger.log("  [critique] accepted");
            } else {
              logger.log(
                `  [critique] rejected: ${outcome.verdict.reason ?? "(no reason provided)"}`);
            }
          }
          return outcome;
        }
        : undefined,
    });
  } catch (error) {
    if (sessionManager) {
      sessionManager.reset();
    }
    throw error;
  }
}

export interface TaskBatchDependencies<TCandidate extends TaskCandidate, TOutput> {
  listCandidates: () => TCandidate[];
  isFresh: (candidate: TCandidate) => boolean;
  generate: (
    candidate: TCandidate,
    context?: CandidateExecutionContext,
  ) => Promise<GeneratedOutput<TOutput> | undefined>;
  saveOutput: (
    candidate: TCandidate,
    generated: GeneratedOutput<TOutput>,
    context?: CandidateExecutionContext,
  ) => void;
  recordGeneration: (candidate: TCandidate, generated: GeneratedOutput<TOutput>) => void;
  shouldStop?: () => boolean;
  queueWorker?: QueueWorkerStrategy<TCandidate>;
  concurrency?: number;
  logger?: TaskLogger;
  watchdogConfig?: ConversationWatchdogConfig;
  enableWatchdogTimer?: boolean;
  onConversationWarning?: (warning: ConversationHealthWarning) => void;
  now?: () => number;
  debug?: boolean;
}

/**
 * Drains a work queue of candidates sequentially or in parallel, handling rate limits,
 * cancellation, per-conversation log buffering, watchdogs, and exclusive persistence locking.
 */
export async function runTaskBatch<TCandidate extends TaskCandidate, TOutput>(
  dependencies: TaskBatchDependencies<TCandidate, TOutput>,
): Promise<TaskRunResult> {
  const queue = new WorkQueue<TCandidate>(dependencies.listCandidates());
  const queueWorker = dependencies.queueWorker ?? createQueueWorker<TCandidate>({
    concurrency: dependencies.concurrency,
    logger: dependencies.logger,
    watchdogConfig: dependencies.watchdogConfig,
    enableWatchdogTimer: dependencies.enableWatchdogTimer,
    onConversationWarning: dependencies.onConversationWarning,
    now: dependencies.now,
    debug: dependencies.debug,
  });

  let candidatesProcessed = 0;
  let stoppedDueToDeadline = false;
  let stoppedDueToSignal = false;
  let rateLimited = false;
  let rateLimitError: AgentError | undefined;
  let rateLimitedRef: string | undefined;
  let rateLimitedCandidateIndex = Infinity;

  const drainResult = await queueWorker.drain(queue, {
    getItemLabel: candidate => candidate.ref,
    shouldStop: dependencies.shouldStop,
    shouldSkip: dependencies.isFresh,
    processItem: async ({index, item: candidate}, context, control) => {
      let generated: GeneratedOutput<TOutput> | undefined;
      try {
        generated = context.isParallel
          ? await dependencies.generate(candidate, context)
          : await dependencies.generate(candidate);
      } catch (e) {
        if (e instanceof AgentError && e.isCancelled) {
          stoppedDueToSignal = true;
          stoppedDueToDeadline = true;
          control.stop();
          if (context.isParallel) {
            context.logger.error(`Cancelled ${candidate.ref}`);
          }
          return "cancelled";
        }
        if (dependencies.shouldStop?.()) {
          stoppedDueToDeadline = true;
          control.stop();
          return "stopped";
        }
        if (e instanceof AgentError && e.isRateLimited) {
          const isFirstRateLimit = !rateLimited;
          if (!rateLimited || index < rateLimitedCandidateIndex) {
            rateLimited = true;
            rateLimitError = e;
            rateLimitedRef = candidate.ref;
            rateLimitedCandidateIndex = index;
          }
          control.stop();
          if (context.isParallel) {
            context.logger.error(`Hit usage limit (${e.message})`);
          }
          if (isFirstRateLimit) {
            await control.logRunError(`Stopping: hit the usage limit (${e.message})`);
          }
          return "rate-limited";
        }
        context.logger.error(`Skipping ${candidate.ref}: ${e}`);
        return "error";
      }

      if (!generated) {
        return dependencies.shouldStop?.() ? "stopped" : "skipped";
      }

      const acceptedGeneration = generated;
      await context.runExclusive(() => {
        if (context.isParallel) {
          dependencies.saveOutput(candidate, acceptedGeneration, context);
        } else {
          dependencies.saveOutput(candidate, acceptedGeneration);
        }
        dependencies.recordGeneration(candidate, acceptedGeneration);
      });
      candidatesProcessed += 1;
      return "saved";
    },
  });

  if (stoppedDueToSignal) {
    return {
      rateLimited: false,
      candidatesProcessed,
      stoppedDueToDeadline: true,
      stoppedDueToSignal: true,
    };
  }
  if (rateLimited) {
    return {
      rateLimited: true,
      rateLimitError,
      rateLimitedRef,
      candidatesProcessed,
    };
  }
  if (stoppedDueToDeadline || drainResult.stoppedByShouldStop) {
    return {
      rateLimited: false,
      candidatesProcessed,
      stoppedDueToDeadline: true,
    };
  }
  return {rateLimited: false, candidatesProcessed};
}

export interface ContinuousTaskDependencies<TCandidate extends TaskCandidate, TOutput> {
  listCandidates: () => TCandidate[];
  isFresh: (candidate: TCandidate) => boolean;
  generate: (
    candidate: TCandidate,
    context?: CandidateExecutionContext,
  ) => Promise<GeneratedOutput<TOutput> | undefined>;
  saveOutput: (
    candidate: TCandidate,
    generated: GeneratedOutput<TOutput>,
    context?: CandidateExecutionContext,
  ) => void;
  recordGeneration: (candidate: TCandidate, generated: GeneratedOutput<TOutput>) => void;
  onProgress?: () => Promise<void>;
  sleep?: (milliseconds: number) => Promise<void>;
  now?: () => number;
  durationMilliseconds: number;
  checkIntervalMilliseconds?: number;
  logger?: TaskLogger;
  shouldStop?: () => boolean;
  signal?: AbortSignal;
  concurrency?: number;
  watchdogConfig?: ConversationWatchdogConfig;
  enableWatchdogTimer?: boolean;
  onConversationWarning?: (warning: ConversationHealthWarning) => void;
  debug?: boolean;
  taskLabel?: string;
}

export interface ContinuousTaskSummary {
  totalProcessed: number;
  totalPauses: number;
  stoppedReason: "duration_elapsed" | "all_completed" | "stopped_by_signal";
}

/**
 * Runs a task continuously for a fixed duration, pausing on quota limits and periodically
 * resuming from the rate-limited candidate until quota recovers or the duration elapses.
 */
export async function runTaskContinuously<TCandidate extends TaskCandidate, TOutput>(
  dependencies: ContinuousTaskDependencies<TCandidate, TOutput>,
): Promise<ContinuousTaskSummary> {
  const now = dependencies.now ?? Date.now;
  const isStopping = () => (dependencies.shouldStop?.() ?? false)
    || (dependencies.signal?.aborted ?? false);
  const taskLabel = dependencies.taskLabel ?? "task";

  const sleep = dependencies.sleep ?? ((milliseconds: number) => new Promise<void>(resolve => {
    if (isStopping()) {
      resolve();
      return;
    }
    let interval: NodeJS.Timeout | undefined;
    const timer = setTimeout(() => {
      if (interval) clearInterval(interval);
      resolve();
    }, milliseconds);
    const abortHandler = () => {
      clearTimeout(timer);
      if (interval) clearInterval(interval);
      resolve();
    };
    if (dependencies.signal) {
      dependencies.signal.addEventListener("abort", abortHandler, {once: true});
    }
    interval = setInterval(() => {
      if (isStopping()) {
        abortHandler();
      }
    }, 100);
    if (typeof (interval as any)?.unref === "function") {
      (interval as any).unref();
    }
  }));

  const checkIntervalMilliseconds = dependencies.checkIntervalMilliseconds
    ?? DEFAULT_CHECK_INTERVAL_MILLISECONDS;
  const logger = dependencies.logger ?? console;

  const startTime = now();
  const deadline = startTime + dependencies.durationMilliseconds;
  let totalProcessed = 0;
  let totalPauses = 0;
  let resumeFromRef: string | undefined;

  const effectiveConcurrency = Math.max(1, Math.floor(dependencies.concurrency ?? 1));
  logger.log(
    `Starting continuous ${taskLabel} mode for ${dependencies.durationMilliseconds / 3600000} hours `
    + `(until ${new Date(deadline).toISOString()}), checking quota every `
    + `${Math.round(checkIntervalMilliseconds / 60000)} minutes on exhaustion`
    + `${effectiveConcurrency > 1 ? `, concurrency ${effectiveConcurrency}` : ""}.`);

  while (now() < deadline) {
    if (isStopping()) {
      logger.log(`Stop signal received. Stopping continuous ${taskLabel}.`);
      return {totalProcessed, totalPauses, stoppedReason: "stopped_by_signal"};
    }

    const unfreshCandidates = dependencies.listCandidates()
      .filter(candidate => !dependencies.isFresh(candidate));
    if (unfreshCandidates.length === 0) {
      logger.log("All candidates are up to date. Finished.");
      if (dependencies.onProgress) {
        // eslint-disable-next-line no-await-in-loop
        await dependencies.onProgress();
      }
      return {totalProcessed, totalPauses, stoppedReason: "all_completed"};
    }

    let candidatesForPass = unfreshCandidates;
    let startedFromOrigin = true;
    const targetResumeRef = resumeFromRef;
    if (targetResumeRef) {
      const resumeIndex = unfreshCandidates.findIndex(
        candidate => candidate.ref === targetResumeRef);
      if (resumeIndex > 0) {
        candidatesForPass = unfreshCandidates.slice(resumeIndex);
        startedFromOrigin = false;
      }
    }

    // eslint-disable-next-line no-await-in-loop
    const result = await runTaskBatch<TCandidate, TOutput>({
      listCandidates: () => candidatesForPass,
      isFresh: dependencies.isFresh,
      generate: dependencies.generate,
      saveOutput: dependencies.saveOutput,
      recordGeneration: dependencies.recordGeneration,
      shouldStop: () => isStopping() || now() >= deadline,
      concurrency: dependencies.concurrency,
      logger,
      watchdogConfig: dependencies.watchdogConfig,
      enableWatchdogTimer: dependencies.enableWatchdogTimer,
      onConversationWarning: dependencies.onConversationWarning,
      now,
      debug: dependencies.debug,
    });

    totalProcessed += result.candidatesProcessed;

    if (result.candidatesProcessed > 0 && dependencies.onProgress) {
      // eslint-disable-next-line no-await-in-loop
      await dependencies.onProgress();
    }

    if (isStopping() || result.stoppedDueToSignal) {
      logger.log(`Stop signal received. Stopping continuous ${taskLabel}.`);
      return {totalProcessed, totalPauses, stoppedReason: "stopped_by_signal"};
    }

    if (now() >= deadline) {
      logger.log(
        `Reached duration limit (${dependencies.durationMilliseconds / 3600000} hours). Stopping.`);
      return {totalProcessed, totalPauses, stoppedReason: "duration_elapsed"};
    }

    if (result.rateLimited) {
      resumeFromRef = result.rateLimitedRef ?? resumeFromRef;
      if (dependencies.onProgress && result.candidatesProcessed === 0) {
        // eslint-disable-next-line no-await-in-loop
        await dependencies.onProgress();
      }
      const remainingMilliseconds = deadline - now();
      if (remainingMilliseconds <= 0) {
        logger.log("Quota exhausted and duration limit reached. Stopping.");
        return {totalProcessed, totalPauses, stoppedReason: "duration_elapsed"};
      }
      const sleepMilliseconds = Math.min(checkIntervalMilliseconds, remainingMilliseconds);
      totalPauses += 1;
      const resumeAt = new Date(now() + sleepMilliseconds).toISOString();
      logger.log(
        `Quota exhausted (${result.rateLimitError?.message ?? "rate limited"}). `
        + `Pausing for ${Math.round(sleepMilliseconds / 60000)} minutes until `
        + `${resumeAt} to check quota availability.`);
      // eslint-disable-next-line no-await-in-loop
      await sleep(sleepMilliseconds);
      if (isStopping()) {
        logger.log(`Stop signal received while paused. Stopping continuous ${taskLabel}.`);
        return {totalProcessed, totalPauses, stoppedReason: "stopped_by_signal"};
      }
      if (now() >= deadline) {
        logger.log("Duration limit reached while paused. Stopping.");
        return {totalProcessed, totalPauses, stoppedReason: "duration_elapsed"};
      }
      logger.log(
        `Resuming at ${new Date(now()).toISOString()}`
        + `${resumeFromRef ? ` from ${resumeFromRef}` : ""} and checking quota availability...`);
    } else {
      resumeFromRef = undefined;
      const remaining = dependencies.listCandidates()
        .filter(candidate => !dependencies.isFresh(candidate));
      if (remaining.length === 0 || (startedFromOrigin && result.candidatesProcessed === 0)) {
        logger.log("All candidates have been processed and recorded. Exiting.");
        if (dependencies.onProgress) {
          // eslint-disable-next-line no-await-in-loop
          await dependencies.onProgress();
        }
        return {totalProcessed, totalPauses, stoppedReason: "all_completed"};
      }
    }
  }

  logger.log(
    `Reached duration limit (${dependencies.durationMilliseconds / 3600000} hours). Stopping.`);
  return {totalProcessed, totalPauses, stoppedReason: "duration_elapsed"};
}

export interface ManagedTaskSignalOptions {
  signals?: NodeJS.Signals[];
  gracefulSignals?: NodeJS.Signals[];
  stopAgents?: (signal?: NodeJS.Signals) => number;
  logger?: TaskLogger;
  exit?: (code: number) => void;
  now?: () => number;
  duplicateNpmSigintWindowMilliseconds?: number;
}

export interface ManagedTaskExecutionControl {
  signal: AbortSignal;
  shouldStop: () => boolean;
  workerId?: number;
  logger?: TaskLogger;
  onActivity?: (detail?: string) => void;
  onSubcommand?: (command: string) => void;
}

export interface ManagedTaskOptions<TCandidate extends TaskCandidate, TOutput> {
  isContinuous: boolean;
  listCandidates: () => TCandidate[];
  isFresh: (candidate: TCandidate) => boolean;
  generate: (
    candidate: TCandidate,
    executionControl: ManagedTaskExecutionControl,
  ) => Promise<GeneratedOutput<TOutput> | undefined>;
  saveOutput: (
    candidate: TCandidate,
    generated: GeneratedOutput<TOutput>,
    context?: CandidateExecutionContext,
  ) => void;
  recordGeneration: (candidate: TCandidate, generated: GeneratedOutput<TOutput>) => void;
  commitAndPush?: () => Promise<void>;
  concurrency?: number;
  watchdogConfig?: ConversationWatchdogConfig;
  enableWatchdogTimer?: boolean;
  onConversationWarning?: (warning: ConversationHealthWarning) => void;
  debug?: boolean;
  taskLabel?: string;
  continuous?: {
    durationMilliseconds: number;
    checkIntervalMilliseconds?: number;
    now?: () => number;
    sleep?: (milliseconds: number) => Promise<void>;
  };
  signalOptions?: ManagedTaskSignalOptions;
  onSignalHandlerReady?: (signalHandler: RsiSignalHandler) => void;
}

/**
 * Coordinates batch or continuous execution of any RSI task with two-phase SIGINT handling:
 * a first SIGINT finishes the active candidate(s) before committing/opening the PR and exiting,
 * whereas a second SIGINT (or SIGTERM/SIGUSR1/SIGUSR2) immediately cancels active work.
 */
export async function runTaskWithSignalHandling<TCandidate extends TaskCandidate, TOutput>(
  options: ManagedTaskOptions<TCandidate, TOutput>,
): Promise<void> {
  let stopRequested = false;
  let cancelRequested = false;
  const stopAbortController = new AbortController();
  const cancelAbortController = new AbortController();
  let activeRunPromise: Promise<unknown> | undefined;
  let commitLock: Promise<void> = Promise.resolve();
  let finalCommitPromise: Promise<void> | undefined;

  const logger = options.signalOptions?.logger ?? console;
  const stopAgents = options.signalOptions?.stopAgents ?? stopAllActiveAgents;

  const serializeCommitAndPush = async (): Promise<void> => {
    if (!options.commitAndPush) {
      return;
    }
    const commitAction = options.commitAndPush;
    const nextCommit = commitLock.then(commitAction, commitAction);
    commitLock = nextCommit.catch(() => {});
    await nextCommit;
  };

  const commitFinalPendingWork = (): Promise<void> => {
    if (!finalCommitPromise) {
      finalCommitPromise = serializeCommitAndPush();
    }
    return finalCommitPromise;
  };

  const cancelActiveWork = (logPrefix: "Stopped" | "Cancelled") => {
    stopRequested = true;
    cancelRequested = true;
    stopAbortController.abort();
    cancelAbortController.abort();
    const stoppedCount = stopAgents();
    if (logPrefix === "Stopped" || stoppedCount > 0) {
      logger.log(`[Signal] ${logPrefix} ${stoppedCount} active agent process(es).`);
    }
  };

  const signalHandler = setupRsiSignalHandler({
    signals: options.signalOptions?.signals,
    gracefulSignals: options.signalOptions?.gracefulSignals,
    logger,
    exit: options.signalOptions?.exit,
    now: options.signalOptions?.now,
    duplicateNpmSigintWindowMilliseconds:
      options.signalOptions?.duplicateNpmSigintWindowMilliseconds,
    onGracefulStop: async () => {
      stopRequested = true;
      stopAbortController.abort();
      if (activeRunPromise) {
        try {
          await activeRunPromise;
        } catch {
          // Ignore errors during graceful shutdown; completed work will still be committed
        }
      }
    },
    onStopAgents: async () => {
      cancelActiveWork("Stopped");
      if (activeRunPromise) {
        let fallbackTimer: ReturnType<typeof global.setTimeout> | undefined;
        try {
          await Promise.race([
            activeRunPromise,
            new Promise<void>(resolve => {
              fallbackTimer = global.setTimeout(resolve, 5000);
            }),
          ]);
        } catch {
          // Ignore cancellation errors from stopped agents
        } finally {
          if (fallbackTimer !== undefined) {
            global.clearTimeout(fallbackTimer);
          }
        }
      }
    },
    onForceCancel: () => {
      cancelActiveWork("Cancelled");
    },
    onCreatePr: async () => {
      await commitFinalPendingWork();
    },
  });

  options.onSignalHandlerReady?.(signalHandler);

  const sharedDependencies = {
    isFresh: options.isFresh,
    generate: (
      candidate: TCandidate,
      context?: CandidateExecutionContext,
    ) => options.generate(candidate, {
      signal: cancelAbortController.signal,
      shouldStop: () => cancelRequested,
      workerId: context?.workerId,
      logger: context?.logger,
      onActivity: context?.onActivity,
      onSubcommand: context?.onSubcommand,
    }),
    saveOutput: options.saveOutput,
    recordGeneration: options.recordGeneration,
    shouldStop: () => stopRequested,
    concurrency: options.concurrency,
    watchdogConfig: options.watchdogConfig,
    enableWatchdogTimer: options.enableWatchdogTimer,
    onConversationWarning: options.onConversationWarning,
    debug: options.debug,
  };

  function runWork(): Promise<unknown> {
    if (options.isContinuous) {
      if (!options.continuous) {
        throw new Error("Continuous task options are required in continuous mode");
      }
      return runTaskContinuously<TCandidate, TOutput>({
        ...sharedDependencies,
        listCandidates: options.listCandidates,
        onProgress: options.commitAndPush ? serializeCommitAndPush : undefined,
        durationMilliseconds: options.continuous.durationMilliseconds,
        checkIntervalMilliseconds: options.continuous.checkIntervalMilliseconds,
        now: options.continuous.now,
        sleep: options.continuous.sleep,
        logger,
        signal: stopAbortController.signal,
        taskLabel: options.taskLabel,
      });
    }
    return runTaskBatch<TCandidate, TOutput>({
      ...sharedDependencies,
      listCandidates: options.listCandidates,
      logger,
    });
  }

  try {
    activeRunPromise = runWork();
    try {
      await activeRunPromise;
    } catch (error) {
      if (!signalHandler.isShuttingDown()) {
        throw error;
      }
    }

    if (!signalHandler.isShuttingDown() && options.commitAndPush) {
      await commitFinalPendingWork();
    }
  } finally {
    if (signalHandler.isShuttingDown()) {
      await signalHandler.waitForShutdown();
    }
    signalHandler.uninstall();
  }
}

export interface RunRegisteredTaskOptions extends TaskExecutionOptions {
  scope?: CandidateScope;
  limit?: number;
  concurrency?: number;
}

/**
 * High-level runner executing one bounded batch of any registered `RsiTaskDefinition`.
 * Used by `schedule_runner.ts` and programmatic callers.
 */
export async function runRegisteredTaskOnce<TCandidate extends TaskCandidate, TOutput>(
  task: RsiTaskDefinition<TCandidate, TOutput>,
  options: RunRegisteredTaskOptions = {},
): Promise<TaskRunResult> {
  const scope = options.scope ?? {};
  return runTaskBatch<TCandidate, TOutput>({
    listCandidates: () => {
      const unfresh = task.listCandidates(scope).filter(candidate => !task.isFresh(candidate));
      return options.limit !== undefined ? unfresh.slice(0, options.limit) : unfresh;
    },
    isFresh: candidate => task.isFresh(candidate),
    generate: (candidate, context) => generateTaskCandidate(task, candidate, {
      ...options,
      logger: context?.logger ?? options.logger,
      onActivity: context?.onActivity ?? options.onActivity,
      onSubcommand: context?.onSubcommand ?? options.onSubcommand,
    }),
    saveOutput: (candidate, generated, context) => task.saveOutput(candidate, generated, context),
    recordGeneration: (candidate, generated) => recordTaskGeneration(task, candidate, generated),
    concurrency: options.concurrency,
    logger: options.logger,
    debug: options.debug,
  });
}
