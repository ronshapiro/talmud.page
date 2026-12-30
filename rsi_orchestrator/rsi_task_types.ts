import {AgentBackend, AgentError} from "./agent_runner";
import {DecodedImage} from "./base64_images";
import {TaskLogger} from "./parallel_logger";

export interface TaskCandidate {
  /** Page identifier matching per-page storage keys, e.g. "Zevachim 2a". */
  page: string;
  /** Canonical book name, e.g. "Zevachim". */
  book: string;
  /** Section/amud within the book, e.g. "2a". */
  section: string;
  /** Unique ref for this candidate, e.g. "Rashi on Zevachim 2a:1:1". */
  ref: string;
}

export interface CandidateScope {
  bookName?: string;
  section?: string;
  startBook?: string;
  startPage?: string;
  talmudOnly?: boolean;
}

export interface ValidationResult {
  valid: boolean;
  reason?: string;
}

export interface CritiqueVerdict {
  valid: boolean;
  reason?: string;
}

export interface CritiqueOutcome {
  verdict: CritiqueVerdict;
  costUsd: number | undefined;
  /**
   * Refs this call fetched via context_fetch_cli (see context_fetch.ts's extractRequestedRefs) —
   * unioned with the accepted generate call's own contextRefsUsed to become the generation
   * record's `dependsOn`, so cascading staleness invalidation covers everything the accepted
   * artifact's validity actually rested on, not just its primary source ref.
   */
  contextRefsUsed: string[];
}

export interface PreparedPrompt {
  prompt: string;
  images?: DecodedImage[];
}

export interface GeneratedOutput<TOutput> {
  output: TOutput;
  model: string | undefined;
  costUsd: number | undefined;
  contextRefsUsed: string[];
  durationSeconds?: number;
}

export interface ExhaustedAttemptsInfo {
  reason: string;
  attempts: number;
  costUsd: number | undefined;
  model: string | undefined;
}

export interface CandidateExecutionContext {
  workerId: number;
  logger: TaskLogger;
  onActivity?: (detail?: string) => void;
  onSubcommand?: (command: string) => void;
}

export interface TaskRunResult {
  rateLimited: boolean;
  rateLimitError?: AgentError;
  rateLimitedRef?: string;
  candidatesProcessed: number;
  stoppedDueToDeadline?: boolean;
  stoppedDueToSignal?: boolean;
}

export interface LongThreadSessionController {
  prepareGenerateSession: (
    candidate: Pick<TaskCandidate, "page">,
    backend: AgentBackend,
    hasPriorFeedback: boolean,
  ) => {sessionId?: string; isResume: boolean};
  recordGenerateResult: (sessionId?: string, tokens?: number) => void;
  prepareCritiqueSession: (backend: AgentBackend) => {sessionId?: string; isResume: boolean};
  recordCritiqueOutcome: (
    outcome: CritiqueOutcome,
    sessionId?: string,
    tokens?: number,
  ) => void;
  reset: () => void;
}

export interface TaskExecutionOptions {
  backend?: AgentBackend;
  /** Backend used for critique, if different from `backend` (e.g. agy judging ollama output). */
  critiqueBackend?: AgentBackend;
  model?: string;
  critiqueModel?: string;
  modelConfig?: string;
  debug?: boolean;
  logger?: TaskLogger;
  onActivity?: (detail?: string) => void;
  onSubcommand?: (command: string) => void;
  sessionManager?: LongThreadSessionController;
  signal?: AbortSignal;
  shouldStop?: () => boolean;
  onExhaustedAttempts?: (failure: ExhaustedAttemptsInfo) => void;
}

export interface TaskPrHighlights {
  /** Optional suffix appended to the PR title (e.g. "[⚠️ 2 English changes]"). */
  titleSuffix?: string;
  /** Optional markdown block prepended to the PR body or batch comment. */
  markdown?: string;
}

/**
 * Declarative definition of an RSI content-generation task.
 *
 * New tasks only need to specify their prompts, candidate discovery/freshness, parsing, optional
 * deterministic validation and LLM self-critique, and persistence. Queueing, parallelism,
 * logging/watchdogs, model routing, long-thread sessions, retry loops, continuous quota pacing,
 * signal handling, CLI flags, scheduling, and git/PR commits are handled generically by
 * `rsi_task_engine.ts`, `task_cli.ts`, `schedule_runner.ts`, and `commit_pending.ts`.
 */
export interface RsiTaskDefinition<TCandidate extends TaskCandidate, TOutput> {
  readonly taskType: string;
  readonly description: string;
  readonly promptVersion: string;
  /** Repo-relative output directories managed by automated git commits/PRs for this task. */
  readonly managedOutputPaths: string[];
  /**
   * Whether committing this task's output can affect `api_request_handler` snapshots.
   * When omitted, `commit_pending.ts` regenerates snapshots only if `precomputed/ai_additions`
   * has modifications.
   */
  readonly updatesApiRequestHandlerTests?: boolean;
  /** Allowed CLI tools for headless agent calls. Defaults to CONTEXT_FETCH_ALLOWED_TOOLS. */
  readonly allowedTools?: string[];
  /** Maximum generate -> validate -> critique attempts per candidate. Defaults to 5. */
  readonly maxAttempts?: number;
  /** Default PR body description used when creating a new automated PR for this task. */
  readonly prBodyDescription?: string;

  listCandidates: (scope: CandidateScope) => TCandidate[];
  listNeedsHumanCandidates?: (
    scope: CandidateScope,
    attemptedRefs: Set<string>,
  ) => TCandidate[];
  isFresh: (candidate: TCandidate) => boolean;
  getSourceText: (candidate: TCandidate) => string;
  getSourceRefs?: (candidate: TCandidate) => string[];

  buildGenerationPrompt: (
    candidate: TCandidate,
    priorFeedback?: string,
  ) => PreparedPrompt;
  buildContinuationGenerationPrompt?: (candidate: TCandidate) => PreparedPrompt;
  parseGenerationOutput: (
    rawText: string,
    candidate: TCandidate,
    images: DecodedImage[],
  ) => TOutput;
  /** Optional post-generation normalization/restoration (e.g. restoring base64 images). */
  normalizeOutput?: (candidate: TCandidate, output: TOutput) => TOutput;
  formatParseErrorFeedback?: (error: unknown) => string;

  /**
   * Optional deterministic check run before LLM critique (or as sole gate when no critique).
   */
  validateOutput?: (candidate: TCandidate, output: TOutput) => ValidationResult;

  /** Optional LLM self-critique step; omit for tasks that do not need agent critique. */
  buildCritiquePrompt?: (candidate: TCandidate, output: TOutput) => PreparedPrompt;
  buildContinuationCritiquePrompt?: (candidate: TCandidate, output: TOutput) => PreparedPrompt;
  parseCritiqueVerdict?: (rawText: string) => CritiqueVerdict;

  saveOutput: (
    candidate: TCandidate,
    generated: GeneratedOutput<TOutput>,
    context?: CandidateExecutionContext,
  ) => void;

  /** Optional hook producing loud PR review callouts / title badges from changed paths. */
  formatPrHighlights?: (changedPaths: string[]) => TaskPrHighlights | undefined;
}
