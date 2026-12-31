import {
  listPagesWithGenerationRecords,
  readGenerationRecordsForPage,
} from "../precomputed/rsi_state/generation_record";
import {formatPageSkeleton} from "../precomputed/rsi_state/page_skeleton";
import {
  DecodedImage,
  extractBase64ImagesForFields,
  formatCritiqueImagePlaceholderNote,
  formatGenerationImagePlaceholderNote,
  replaceBase64ImagesWithTempFileLocations,
  restoreBase64ImagesInFields,
} from "./base64_images";
import {
  buildPageSkeletonOrThrow,
  CommentaryCandidate,
  Commentator,
  listCommentaryCandidates,
  listNeedsHumanCommentaryCandidates,
  renderTargetComment,
} from "./commentary_candidates";
import {renderPrompt} from "./prompt_template";
import {
  checkGenerationRecordFreshness,
  CONTEXT_FETCH_ALLOWED_TOOLS,
  parseJsonResponse,
} from "./rsi_task_engine";
import {
  CandidateExecutionContext,
  GeneratedOutput,
  PreparedPrompt,
  RsiTaskDefinition,
  TaskPrHighlights,
  ValidationResult,
} from "./rsi_task_types";

export interface WorkedExampleField {
  label: string;
  value?: string;
}

export const DEFAULT_MAX_WORKED_EXAMPLES = 2;

/**
 * Verifies that opening and closing occurrences of a given HTML tag match in count.
 */
export function checkBalancedHtmlTag(
  text: string,
  tagName: string,
  fieldDescription: string,
): ValidationResult {
  const openingPattern = new RegExp(`<${tagName}\\b[^>]*>`, "gi");
  const closingPattern = new RegExp(`<\\/${tagName}>`, "gi");
  const openingCount = (text.match(openingPattern) ?? []).length;
  const closingCount = (text.match(closingPattern) ?? []).length;
  if (openingCount !== closingCount) {
    return {
      valid: false,
      reason: `Mismatched <${tagName}> tags in ${fieldDescription} `
        + `(${openingCount} opening, ${closingCount} closing).`,
    };
  }
  return {valid: true};
}

/**
 * Finds previously generated commentary examples for the same commentator, automatically
 * skipping `needsHumanAttention` records and decoding any embedded base64 images to temp files.
 */
export function findCommentaryWorkedExamples<TPageData>(
  taskType: string,
  commentator: Commentator,
  excludeRef: string,
  loadPageData: (page: string) => TPageData | undefined,
  buildExampleFields: (
    pageData: TPageData,
    ref: string,
    sourceText: string,
  ) => ReadonlyArray<WorkedExampleField> | undefined,
  maxExamples = DEFAULT_MAX_WORKED_EXAMPLES,
): Array<ReadonlyArray<WorkedExampleField>> {
  const examples: Array<ReadonlyArray<WorkedExampleField>> = [];
  for (const page of listPagesWithGenerationRecords(taskType)) {
    const pageData = loadPageData(page);
    if (pageData === undefined) continue;
    const records = readGenerationRecordsForPage(taskType, page);
    for (const [ref, record] of Object.entries(records)) {
      if (record.needsHumanAttention) continue;
      if (ref === excludeRef || !ref.startsWith(`${commentator} on `)) continue;
      const rawFields = buildExampleFields(pageData, ref, record.sourceText);
      if (!rawFields) continue;
      examples.push(rawFields.map(field => ({
        label: field.label,
        value: field.value !== undefined
          ? replaceBase64ImagesWithTempFileLocations(field.value, {ref})
          : undefined,
      })));
      if (examples.length >= maxExamples) return examples;
    }
  }
  return examples;
}

export function formatWorkedExamples(
  examples: ReadonlyArray<ReadonlyArray<WorkedExampleField>>,
): string {
  return examples.map((fields, i) => [
    `Example ${i + 1}:`,
    ...fields
      .filter(field => field.value)
      .map(field => `  ${field.label}: ${field.value}`),
  ].join("\n")).join("\n\n");
}

export interface CommentaryTaskPrompts {
  generation: string;
  continuationGeneration: string;
  critique: string;
  continuationCritique: string;
}

export interface CommentaryTaskConfig<TOutput extends Record<never, unknown>, TPageData> {
  taskType: string;
  description: string;
  promptVersion: string;
  managedOutputPaths: string[];
  updatesApiRequestHandlerTests?: boolean;
  allowedTools?: string[];
  maxAttempts?: number;
  prBodyDescription?: string;
  commentators?: readonly Commentator[];
  expectedJsonDescription: string;
  outputImageFields: ReadonlyArray<keyof TOutput>;
  imageOutputContextNote?: string;
  prompts: CommentaryTaskPrompts;
  hasExistingOutput: (candidate: CommentaryCandidate) => boolean;
  loadWorkedExamplePageData: (page: string) => TPageData | undefined;
  buildWorkedExample: (
    pageData: TPageData,
    ref: string,
    sourceText: string,
  ) => ReadonlyArray<WorkedExampleField> | undefined;
  fallbackWorkedExamples: Record<Commentator, ReadonlyArray<WorkedExampleField>>;
  extraGenerationImageFields?: (
    candidate: CommentaryCandidate,
  ) => Record<string, string | undefined>;
  extraGenerationPromptParams?: (
    candidate: CommentaryCandidate,
    textsWithPlaceholders: Record<string, string | undefined>,
  ) => Record<string, string | undefined>;
  critiqueImageFields: (
    candidate: CommentaryCandidate,
    output: TOutput,
  ) => Record<string, string | undefined>;
  critiquePromptParams: (
    candidate: CommentaryCandidate,
    output: TOutput,
    textsWithPlaceholders: Record<string, string | undefined>,
  ) => Record<string, string | undefined>;
  postProcessOutput?: (candidate: CommentaryCandidate, output: TOutput) => TOutput;
  validateOutput?: (candidate: CommentaryCandidate, output: TOutput) => ValidationResult;
  saveOutput: (
    candidate: CommentaryCandidate,
    generated: GeneratedOutput<TOutput>,
    context?: CandidateExecutionContext,
  ) => void;
  formatPrHighlights?: (changedPaths: string[]) => TaskPrHighlights | undefined;
}

/**
 * Builds a complete `RsiTaskDefinition<CommentaryCandidate, TOutput>` for Rashi/Tosafot commentary
 * tasks, encapsulating candidate discovery, generation-record freshness, worked-example retrieval,
 * page skeletons, base64 image extraction/restoration, initial & continuation prompt rendering,
 * JSON parsing, and parse-error retry feedback.
 */
export function createCommentaryTask<TOutput extends Record<never, unknown>, TPageData>(
  config: CommentaryTaskConfig<TOutput, TPageData>,
): RsiTaskDefinition<CommentaryCandidate, TOutput> {
  function extractGenerationImages(candidate: CommentaryCandidate): {
    textsWithPlaceholders: Record<string, string | undefined>;
    images: DecodedImage[];
  } {
    const extraFields = config.extraGenerationImageFields?.(candidate) ?? {};
    return extractBase64ImagesForFields(
      {hebrewSource: candidate.hebrewSource, ...extraFields},
      candidate.ref,
    );
  }

  function renderCritiquePrompt(
    templateName: string,
    candidate: CommentaryCandidate,
    output: TOutput,
  ): PreparedPrompt {
    const {textsWithPlaceholders, images} = extractBase64ImagesForFields(
      {originalHebrew: candidate.hebrewSource, ...config.critiqueImageFields(candidate, output)},
      candidate.ref,
    );
    const imageNote = formatCritiqueImagePlaceholderNote(images);
    const prompt = renderPrompt(templateName, {
      commentRef: candidate.ref,
      originalHebrew: textsWithPlaceholders.originalHebrew ?? "",
      ...config.critiquePromptParams(candidate, output, textsWithPlaceholders),
      imageNote,
    });
    return {prompt, images};
  }

  function finalizeOutput(
    candidate: CommentaryCandidate,
    output: TOutput,
    images: DecodedImage[],
  ): TOutput {
    const restored = restoreBase64ImagesInFields(output, config.outputImageFields, images);
    return config.postProcessOutput ? config.postProcessOutput(candidate, restored) : restored;
  }

  return {
    taskType: config.taskType,
    description: config.description,
    promptVersion: config.promptVersion,
    managedOutputPaths: config.managedOutputPaths,
    updatesApiRequestHandlerTests: config.updatesApiRequestHandlerTests,
    allowedTools: config.allowedTools ?? CONTEXT_FETCH_ALLOWED_TOOLS,
    maxAttempts: config.maxAttempts,
    prBodyDescription: config.prBodyDescription,
    listCandidates: scope => listCommentaryCandidates(scope, config.commentators),
    listNeedsHumanCandidates: (scope, attemptedRefs) => (
      listNeedsHumanCommentaryCandidates(config.taskType, scope, attemptedRefs)
    ),
    isFresh: candidate => checkGenerationRecordFreshness(
      config.taskType,
      candidate.page,
      candidate.ref,
      candidate.hebrewSource,
      () => config.hasExistingOutput(candidate),
    ),
    getSourceText: candidate => candidate.hebrewSource,
    buildGenerationPrompt: (candidate, priorFeedback) => {
      const skeleton = buildPageSkeletonOrThrow(candidate);
      const examples = findCommentaryWorkedExamples(
        config.taskType,
        candidate.commentator,
        candidate.ref,
        config.loadWorkedExamplePageData,
        config.buildWorkedExample,
      );
      const workedExamples = examples.length > 0
        ? examples
        : [config.fallbackWorkedExamples[candidate.commentator]];
      const {textsWithPlaceholders, images} = extractGenerationImages(candidate);
      const hebrewSourceWithPlaceholders = textsWithPlaceholders.hebrewSource
        ?? candidate.hebrewSource;
      const imageNote = formatGenerationImagePlaceholderNote(
        images,
        config.imageOutputContextNote,
      );
      const extraParams = config.extraGenerationPromptParams?.(
        candidate,
        textsWithPlaceholders,
      ) ?? {};
      const prompt = renderPrompt(config.prompts.generation, {
        workedExamples: formatWorkedExamples(workedExamples),
        pageIndex: formatPageSkeleton(skeleton),
        targetComment: renderTargetComment(candidate, hebrewSourceWithPlaceholders, imageNote),
        ...extraParams,
        priorFeedback: priorFeedback
          && `Your previous attempt was rejected for this reason — fix it: ${priorFeedback}`,
      });
      return {prompt, images};
    },
    buildContinuationGenerationPrompt: candidate => {
      const {textsWithPlaceholders, images} = extractGenerationImages(candidate);
      const hebrewSourceWithPlaceholders = textsWithPlaceholders.hebrewSource
        ?? candidate.hebrewSource;
      const imageNote = formatGenerationImagePlaceholderNote(
        images,
        config.imageOutputContextNote,
      );
      const extraParams = config.extraGenerationPromptParams?.(
        candidate,
        textsWithPlaceholders,
      ) ?? {};
      const prompt = renderPrompt(config.prompts.continuationGeneration, {
        targetComment: renderTargetComment(candidate, hebrewSourceWithPlaceholders, imageNote),
        ...extraParams,
      });
      return {prompt, images};
    },
    parseGenerationOutput: (rawText, candidate, images) => {
      const parsed = parseJsonResponse<TOutput>(rawText);
      return finalizeOutput(candidate, parsed, images);
    },
    normalizeOutput: (candidate, output) => {
      const {images} = extractGenerationImages(candidate);
      return finalizeOutput(candidate, output, images);
    },
    formatParseErrorFeedback: error => (
      `Your previous response errored rather than producing a usable result: ${error}. `
      + `Respond with ONLY ${config.expectedJsonDescription} — no other text.`
    ),
    validateOutput: config.validateOutput,
    buildCritiquePrompt: (candidate, output) => (
      renderCritiquePrompt(config.prompts.critique, candidate, output)
    ),
    buildContinuationCritiquePrompt: (candidate, output) => (
      renderCritiquePrompt(config.prompts.continuationCritique, candidate, output)
    ),
    saveOutput: config.saveOutput,
    formatPrHighlights: config.formatPrHighlights,
  };
}
