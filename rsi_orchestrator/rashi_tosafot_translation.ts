import {stripHebrewNonletters} from "../hebrew";
import {stripAbbreviationMarkup, stripExplanations} from "../js/rashi_tosafot_formatting";
import {aiEditsForPage, Edit, OUTPUT_DIR as AI_ADDITIONS_OUTPUT_DIR, writeAiEdit} from "../precomputed/ai_edits";
import {
  listPagesWithGenerationRecords,
  readGenerationRecordsForPage,
} from "../precomputed/rsi_state/generation_record";
import {formatPageSkeleton} from "../precomputed/rsi_state/page_skeleton";
import {
  extractBase64Images,
  extractBase64ImagesForCritique,
  formatCritiqueImagePlaceholderNote,
  formatGenerationImagePlaceholderNote,
  replaceBase64ImagesWithTempFileLocations,
  restoreBase64ImagesInEdit,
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
  generateTaskCandidate,
  parseJsonResponse,
  recordTaskGeneration,
  recordTaskNeedsHuman,
  runCritiqueAgentCall,
  runGenerateAgentCall,
} from "./rsi_task_engine";
import {
  CritiqueOutcome,
  ExhaustedAttemptsInfo,
  GeneratedOutput,
  RsiTaskDefinition,
  TaskExecutionOptions,
  ValidationResult,
} from "./rsi_task_types";

/**
 * Translates and punctuates Rashi/Tosafot comments into English and punctuated Hebrew.
 * Built on the generic `RsiTaskDefinition` contract in `rsi_task_engine.ts` so all queueing,
 * parallelism, model routing, long-thread sessions, retries, continuous quota pacing, signal
 * handling, CLI flags, scheduling, and git/PR workflows are shared across tasks.
 */

export const TASK_TYPE = "rashi_tosafot_translation";
export const PROMPT_VERSION = "v3";

export function extractHebrewWordsForVerification(text: string): string {
  // Strip explanatory notes added in proposed text (<span class="explanation">...</span>).
  const withoutExplanations = stripExplanations(text);
  // Unwrap <abbr title="expansion">abbreviation</abbr> to just the original abbreviation text,
  // so the abbreviation itself can be checked against the source text.
  const withoutAbbreviationMarkup = stripAbbreviationMarkup(withoutExplanations);
  // Strip vowels (nikkud) and cantillation marks (U+0591-U+05C7) so vocalization differences
  // are ignored.
  return stripHebrewNonletters(withoutAbbreviationMarkup)
    // Strip image placeholder tokens (e.g. IMAGE_PLACEHOLDER_0) used when diagrams are extracted.
    .replace(/IMAGE_PLACEHOLDER_\d+/g, "")
    // Replace remaining HTML tags (e.g. <strong class="dibur-hamatchil">) with a space to
    // prevent concatenating words across tags.
    .replace(/<[^>]+>/g, " ")
    // Replace HTML entities (e.g. &nbsp;) with a space.
    .replace(/&[\d#a-z]+;/gi, " ")
    // Replace sentence and clause punctuation (colons, periods, commas, brackets, hyphens,
    // dashes, and Hebrew maqaf) with spaces so word boundaries around punctuation are maintained.
    .replace(/[!(),.:;?[\]{}־–—-]/g, " ")
    // Strip single/double quotes and Hebrew geresh/gershayim (U+05F3, U+05F4) without inserting
    // spaces, so abbreviations and numerals normalize consistently (e.g. both כ"א and כ״א
    // become כא).
    .replace(/["'׳״]/g, "")
    // Strip any remaining characters that are not Hebrew letters (U+05D0-U+05EA), digits, or
    // whitespace.
    .replace(/[^\d\s\u05D0-\u05EA]/g, "")
    // Collapse all runs of whitespace into a single space and trim edges, yielding space-delimited
    // words.
    .replace(/\s+/g, " ")
    .trim();
}

function describeFirstHebrewWordMismatch(
  sourceWords: string,
  proposedWords: string,
): string {
  const sourceTokens = sourceWords ? sourceWords.split(" ") : [];
  const proposedTokens = proposedWords ? proposedWords.split(" ") : [];
  const minimumLength = Math.min(sourceTokens.length, proposedTokens.length);
  let mismatchIndex = minimumLength;
  for (let i = 0; i < minimumLength; i++) {
    if (sourceTokens[i] !== proposedTokens[i]) {
      mismatchIndex = i;
      break;
    }
  }
  const snippetStart = Math.max(0, mismatchIndex - 2);
  const sourceSnippet = sourceTokens.slice(snippetStart, mismatchIndex + 3).join(" ");
  const proposedSnippet = proposedTokens.slice(snippetStart, mismatchIndex + 3).join(" ");
  return (
    ` First mismatch at word ${mismatchIndex + 1}: `
    + `expected "${sourceSnippet}" (${sourceTokens.length} words total) `
    + `but got "${proposedSnippet}" (${proposedTokens.length} words total).`
  );
}

export function verifyProposedHebrewWording(
  sourceHebrew: string,
  proposedHebrew: string,
): ValidationResult {
  const withoutExplanations = stripExplanations(proposedHebrew);
  if (/<span\s+class=["']explanation["']>/i.test(withoutExplanations)) {
    return {
      valid: false,
      reason: 'Unclosed <span class="explanation"> tag in proposed Hebrew.',
    };
  }

  const openingAbbreviationCount = (proposedHebrew.match(/<abbr\b[^>]*>/gi) ?? []).length;
  const closingAbbreviationCount = (proposedHebrew.match(/<\/abbr>/gi) ?? []).length;
  if (openingAbbreviationCount !== closingAbbreviationCount) {
    return {
      valid: false,
      reason: `Mismatched <abbr> tags in proposed Hebrew (${openingAbbreviationCount} opening, ${closingAbbreviationCount} closing).`,
    };
  }

  const abbreviationWithoutTitleMatch = proposedHebrew.match(/<abbr(?!\s+title=)[^>]*>/gi);
  if (abbreviationWithoutTitleMatch) {
    return {
      valid: false,
      reason: 'Missing title attribute in <abbr> tag. Use <abbr title="expansion">abbreviation</abbr>.',
    };
  }

  const untouchableAbbreviationMatch = proposedHebrew.match(
    /<abbr\b[^>]*>\s*(?:וגו|וכו|כו|הקב["״]ה|רש["״]י|חז["״]ל)["'׳״]*\s*<\/abbr>/i,
  );
  if (untouchableAbbreviationMatch) {
    return {
      valid: false,
      reason: "Do not wrap וגו', וכו', הקב\"ה, רש\"י, or חז\"ל in <abbr> tags. Leave them untouched without <abbr> as they are recognized solely by their abbreviation.",
    };
  }

  const sourceWords = extractHebrewWordsForVerification(sourceHebrew);
  const proposedWords = extractHebrewWordsForVerification(proposedHebrew);

  if (sourceWords !== proposedWords) {
    return {
      valid: false,
      reason: 'Proposed Hebrew modified the source text outside of <span class="explanation">. '
        + 'Original abbreviations must be preserved inside <abbr title="expansion">abbreviation</abbr>, '
        + 'and any added explanatory words must be wrapped in <span class="explanation">...</span>.'
        + describeFirstHebrewWordMismatch(sourceWords, proposedWords),
    };
  }

  return {valid: true};
}

export function validateTranslationEdit(
  candidate: CommentaryCandidate,
  edit: Edit,
): ValidationResult {
  if (!edit.english || !edit.english.trim()) {
    return {
      valid: false,
      reason: 'Missing required non-empty "english" translation field in JSON response.',
    };
  }
  if (edit.hebrew) {
    return verifyProposedHebrewWording(candidate.hebrewSource, edit.hebrew);
  }
  return {valid: true};
}

export function isFreshTranslation(candidate: CommentaryCandidate): boolean {
  return checkGenerationRecordFreshness(
    TASK_TYPE,
    candidate.page,
    candidate.ref,
    candidate.hebrewSource,
    () => {
      const edit = aiEditsForPage(candidate.page)?.[candidate.ref];
      return (edit?.english?.trim().length ?? 0) > 0;
    },
  );
}

interface WorkedExample {
  hebrewSource: string;
  hebrew?: string;
  english?: string;
}

const MAX_WORKED_EXAMPLES = 2;

const FALLBACK_WORKED_EXAMPLE: Record<Commentator, WorkedExample> = {
  Rashi: {
    hebrewSource: "מתני' כ\"א תקיעות מפרש להו בפ' החליל",
    hebrew: "<strong class=\"dibur-hamatchil\">מתני'</strong> - "
      + "<abbr title=\"עשרים ואחת\">כ\"א</abbr> תקיעות, <span class=\"explanation\">הגמרא</span> "
      + "מפרש להו <abbr title=\"בפרק\">בפ'</abbr> החליל:",
    english: "<strong class=\"dibur-hamatchil\">The Mishnah:</strong> Twenty-one blasts — "
      + "[the Gemara] explains them in the chapter [entitled] Hechalil:",
  },
  Tosafot: {
    hebrewSource: "וכן משמע בכל דוכתא אא\"כ פירש",
    hebrew: "<strong class=\"dibur-hamatchil\">וכן משמע</strong> - בכל דוכתא, "
      + "<abbr title=\"אלא אם כן\">אא\"כ</abbr> פירש <span class=\"explanation\">רבו</span>:",
    english: "<strong class=\"dibur-hamatchil\">And so it implies:</strong> in every place, "
      + "unless [his teacher] explained otherwise.",
  },
};

function findWorkedExamples(commentator: Commentator, excludeRef: string): WorkedExample[] {
  const examples: WorkedExample[] = [];
  for (const page of listPagesWithGenerationRecords(TASK_TYPE)) {
    const edits = aiEditsForPage(page);
    if (!edits) continue;
    const records = readGenerationRecordsForPage(TASK_TYPE, page);
    for (const [ref, record] of Object.entries(records)) {
      if (record.needsHumanAttention) continue;
      if (ref === excludeRef || !ref.startsWith(`${commentator} on `)) continue;
      const edit = edits[ref];
      if (!edit) continue;
      examples.push({
        hebrewSource: replaceBase64ImagesWithTempFileLocations(record.sourceText, {ref}),
        hebrew: edit.hebrew !== undefined
          ? replaceBase64ImagesWithTempFileLocations(edit.hebrew, {ref})
          : undefined,
        english: edit.english !== undefined
          ? replaceBase64ImagesWithTempFileLocations(edit.english, {ref})
          : undefined,
      });
      if (examples.length >= MAX_WORKED_EXAMPLES) return examples;
    }
  }
  return examples;
}

function formatWorkedExamples(examples: WorkedExample[]): string {
  return examples.map((example, i) => [
    `Example ${i + 1}:`,
    `  Source Hebrew: ${example.hebrewSource}`,
    example.hebrew ? `  Punctuated Hebrew: ${example.hebrew}` : undefined,
    example.english ? `  English translation: ${example.english}` : undefined,
  ].filter((line): line is string => line !== undefined).join("\n")).join("\n\n");
}

export function generationPrompt(
  candidate: CommentaryCandidate,
  priorFeedback?: string,
): string {
  const skeleton = buildPageSkeletonOrThrow(candidate);
  const examples = findWorkedExamples(candidate.commentator, candidate.ref);
  const workedExamples = examples.length > 0
    ? examples
    : [FALLBACK_WORKED_EXAMPLE[candidate.commentator]];
  const extractedImages = extractBase64Images(candidate.hebrewSource, {ref: candidate.ref});
  const imageNote = formatGenerationImagePlaceholderNote(extractedImages.images);

  return renderPrompt("translation_generation.md", {
    workedExamples: formatWorkedExamples(workedExamples),
    pageIndex: formatPageSkeleton(skeleton),
    targetComment: renderTargetComment(candidate, extractedImages.textWithPlaceholders, imageNote),
    priorFeedback: priorFeedback
      && `Your previous attempt was rejected for this reason — fix it: ${priorFeedback}`,
  });
}

export function continuationGenerationPrompt(candidate: CommentaryCandidate): string {
  const {textWithPlaceholders, images} = extractBase64Images(
    candidate.hebrewSource,
    {ref: candidate.ref},
  );
  const imageNote = formatGenerationImagePlaceholderNote(images);
  return renderPrompt("translation_continuation.md", {
    targetComment: renderTargetComment(candidate, textWithPlaceholders, imageNote),
  });
}

export function critiquePrompt(candidate: CommentaryCandidate, edit: Edit): string {
  const {
    originalHebrewWithPlaceholders,
    proposedHebrewWithPlaceholders,
    proposedEnglishWithPlaceholders,
    images,
  } = extractBase64ImagesForCritique(candidate.hebrewSource, edit, candidate.ref);
  const imageNote = formatCritiqueImagePlaceholderNote(images);

  return renderPrompt("translation_critique.md", {
    commentRef: candidate.ref,
    originalHebrew: originalHebrewWithPlaceholders,
    proposedHebrew: proposedHebrewWithPlaceholders,
    proposedEnglish: proposedEnglishWithPlaceholders,
    imageNote,
  });
}

export function continuationCritiquePrompt(candidate: CommentaryCandidate, edit: Edit): string {
  const {
    originalHebrewWithPlaceholders,
    proposedHebrewWithPlaceholders,
    proposedEnglishWithPlaceholders,
    images,
  } = extractBase64ImagesForCritique(candidate.hebrewSource, edit, candidate.ref);
  const imageNote = formatCritiqueImagePlaceholderNote(images);
  return renderPrompt("critique_continuation.md", {
    commentRef: candidate.ref,
    originalHebrew: originalHebrewWithPlaceholders,
    proposedHebrew: proposedHebrewWithPlaceholders,
    proposedEnglish: proposedEnglishWithPlaceholders,
    imageNote,
  });
}

export const rashiTosafotTranslationTask: RsiTaskDefinition<CommentaryCandidate, Edit> = {
  taskType: TASK_TYPE,
  description: "Translate and punctuate Rashi and Tosafot comments into English",
  promptVersion: PROMPT_VERSION,
  managedOutputPaths: [AI_ADDITIONS_OUTPUT_DIR],
  updatesApiRequestHandlerTests: true,
  allowedTools: CONTEXT_FETCH_ALLOWED_TOOLS,
  prBodyDescription: "Automated batch of newly-generated `status: \"pending\"` translation "
    + "candidates. Review them on their live page (once deployed) with `?rsiReviewKey=<secret>` "
    + "— this PR itself isn't the review surface, just what makes the candidates visible at all.",
  listCandidates: scope => listCommentaryCandidates(scope),
  listNeedsHumanCandidates: (scope, attemptedRefs) => (
    listNeedsHumanCommentaryCandidates(TASK_TYPE, scope, attemptedRefs)
  ),
  isFresh: isFreshTranslation,
  getSourceText: candidate => candidate.hebrewSource,
  buildGenerationPrompt: (candidate, priorFeedback) => {
    const {images} = extractBase64Images(candidate.hebrewSource, {ref: candidate.ref});
    return {
      prompt: generationPrompt(candidate, priorFeedback),
      images,
    };
  },
  buildContinuationGenerationPrompt: candidate => {
    const {images} = extractBase64Images(candidate.hebrewSource, {ref: candidate.ref});
    return {
      prompt: continuationGenerationPrompt(candidate),
      images,
    };
  },
  parseGenerationOutput: (rawText, _candidate, images) => {
    const parsedEdit = parseJsonResponse<Edit>(rawText);
    return restoreBase64ImagesInEdit(parsedEdit, images);
  },
  normalizeOutput: (candidate, edit) => {
    const {images} = extractBase64Images(candidate.hebrewSource, {ref: candidate.ref});
    return images.length > 0 ? restoreBase64ImagesInEdit(edit, images) : edit;
  },
  formatParseErrorFeedback: error => (
    `Your previous response errored rather than producing a usable result: ${error}. `
    + 'Respond with ONLY a JSON object with "hebrew" and/or "english" string fields — '
    + "no other text."
  ),
  validateOutput: validateTranslationEdit,
  buildCritiquePrompt: (candidate, edit) => {
    const {images} = extractBase64ImagesForCritique(candidate.hebrewSource, edit, candidate.ref);
    return {
      prompt: critiquePrompt(candidate, edit),
      images,
    };
  },
  buildContinuationCritiquePrompt: (candidate, edit) => {
    const {images} = extractBase64ImagesForCritique(candidate.hebrewSource, edit, candidate.ref);
    return {
      prompt: continuationCritiquePrompt(candidate, edit),
      images,
    };
  },
  saveOutput: (candidate, generated) => {
    const pendingEdit: Edit = {
      ...generated.output,
      status: "pending",
      ...(generated.model ? {model: generated.model} : {}),
    };
    writeAiEdit(candidate.page, candidate.ref, pendingEdit);
  },
};

export function generateViaAgent(
  candidate: CommentaryCandidate,
  priorFeedback?: string,
  options?: TaskExecutionOptions,
): Promise<GeneratedOutput<Edit>> {
  return runGenerateAgentCall(rashiTosafotTranslationTask, candidate, priorFeedback, options);
}

export function critiqueViaAgent(
  candidate: CommentaryCandidate,
  edit: Edit,
  options?: TaskExecutionOptions,
): Promise<CritiqueOutcome> {
  return runCritiqueAgentCall(rashiTosafotTranslationTask, candidate, edit, options);
}

export function generateAndRecord(
  candidate: CommentaryCandidate,
  options?: TaskExecutionOptions,
): Promise<GeneratedOutput<Edit> | undefined> {
  return generateTaskCandidate(rashiTosafotTranslationTask, candidate, options);
}

export function recordGenerationForCandidate(
  candidate: CommentaryCandidate,
  generated: GeneratedOutput<Edit>,
): void {
  recordTaskGeneration(rashiTosafotTranslationTask, candidate, generated);
}

export function recordNeedsHumanForCandidate(
  candidate: CommentaryCandidate,
  failure: ExhaustedAttemptsInfo,
): void {
  recordTaskNeedsHuman(rashiTosafotTranslationTask, candidate, failure);
}
