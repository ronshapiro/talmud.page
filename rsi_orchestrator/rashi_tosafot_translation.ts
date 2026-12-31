import {stripHebrewNonletters} from "../hebrew";
import {stripAbbreviationMarkup, stripExplanations} from "../js/rashi_tosafot_formatting";
import {
  aiEditsForPage,
  Edit,
  OUTPUT_DIR as AI_ADDITIONS_OUTPUT_DIR,
  writeAiEdit,
} from "../precomputed/ai_edits";
import {CommentaryCandidate, Commentator} from "./commentary_candidates";
import {
  checkBalancedHtmlTag,
  createCommentaryTask,
  WorkedExampleField,
} from "./commentary_task";
import {
  generateTaskCandidate,
  recordTaskGeneration,
  recordTaskNeedsHuman,
  runCritiqueAgentCall,
  runGenerateAgentCall,
} from "./rsi_task_engine";
import {
  CritiqueOutcome,
  ExhaustedAttemptsInfo,
  GeneratedOutput,
  TaskExecutionOptions,
  ValidationResult,
} from "./rsi_task_types";

/**
 * Translates and punctuates Rashi/Tosafot comments into English and punctuated Hebrew.
 * Built on `createCommentaryTask` (`commentary_task.ts`) and `rsi_task_engine.ts` so all queueing,
 * parallelism, model routing, long-thread sessions, worked-example retrieval, image placeholders,
 * retries, continuous quota pacing, signal handling, CLI flags, and git/PR workflows are shared.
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

  const balancedAbbreviationCheck = checkBalancedHtmlTag(proposedHebrew, "abbr", "proposed Hebrew");
  if (!balancedAbbreviationCheck.valid) {
    return balancedAbbreviationCheck;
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

const FALLBACK_WORKED_EXAMPLES: Record<Commentator, ReadonlyArray<WorkedExampleField>> = {
  Rashi: [
    {label: "Source Hebrew", value: "מתני' כ\"א תקיעות מפרש להו בפ' החליל"},
    {
      label: "Punctuated Hebrew",
      value: "<strong class=\"dibur-hamatchil\">מתני'</strong> - "
        + "<abbr title=\"עשרים ואחת\">כ\"א</abbr> תקיעות, <span class=\"explanation\">הגמרא</span> "
        + "מפרש להו <abbr title=\"בפרק\">בפ'</abbr> החליל:",
    },
    {
      label: "English translation",
      value: "<strong class=\"dibur-hamatchil\">The Mishnah:</strong> Twenty-one blasts — "
        + "[the Gemara] explains them in the chapter [entitled] Hechalil:",
    },
  ],
  Tosafot: [
    {label: "Source Hebrew", value: "וכן משמע בכל דוכתא אא\"כ פירש"},
    {
      label: "Punctuated Hebrew",
      value: "<strong class=\"dibur-hamatchil\">וכן משמע</strong> - בכל דוכתא, "
        + "<abbr title=\"אלא אם כן\">אא\"כ</abbr> פירש <span class=\"explanation\">רבו</span>:",
    },
    {
      label: "English translation",
      value: "<strong class=\"dibur-hamatchil\">And so it implies:</strong> in every place, "
        + "unless [his teacher] explained otherwise.",
    },
  ],
};

export const rashiTosafotTranslationTask = createCommentaryTask<Edit, Record<string, Edit>>({
  taskType: TASK_TYPE,
  description: "Translate and punctuate Rashi and Tosafot comments into English",
  promptVersion: PROMPT_VERSION,
  managedOutputPaths: [AI_ADDITIONS_OUTPUT_DIR],
  updatesApiRequestHandlerTests: true,
  expectedJsonDescription: 'a JSON object with "hebrew" and/or "english" string fields',
  outputImageFields: ["hebrew", "english"],
  prompts: {
    generation: "translation_generation.md",
    continuationGeneration: "translation_continuation.md",
    critique: "translation_critique.md",
    continuationCritique: "critique_continuation.md",
  },
  hasExistingOutput: candidate => {
    const edit = aiEditsForPage(candidate.page)?.[candidate.ref];
    return (edit?.english?.trim().length ?? 0) > 0;
  },
  loadWorkedExamplePageData: aiEditsForPage,
  buildWorkedExample: (edits, ref, sourceText) => {
    const edit = edits[ref];
    if (!edit) return undefined;
    return [
      {label: "Source Hebrew", value: sourceText},
      {label: "Punctuated Hebrew", value: edit.hebrew},
      {label: "English translation", value: edit.english},
    ];
  },
  fallbackWorkedExamples: FALLBACK_WORKED_EXAMPLES,
  critiqueImageFields: (_candidate, edit) => ({
    proposedHebrew: edit.hebrew,
    proposedEnglish: edit.english,
  }),
  critiquePromptParams: (_candidate, _edit, textsWithPlaceholders) => ({
    proposedHebrew: textsWithPlaceholders.proposedHebrew ?? "(unchanged)",
    proposedEnglish: textsWithPlaceholders.proposedEnglish ?? "(none)",
  }),
  validateOutput: validateTranslationEdit,
  saveOutput: (candidate, generated) => {
    const pendingEdit: Edit = {
      ...generated.output,
      status: "pending",
      ...(generated.model ? {model: generated.model} : {}),
    };
    writeAiEdit(candidate.page, candidate.ref, pendingEdit);
  },
});

export function isFreshTranslation(candidate: CommentaryCandidate): boolean {
  return rashiTosafotTranslationTask.isFresh(candidate);
}

export function generationPrompt(
  candidate: CommentaryCandidate,
  priorFeedback?: string,
): string {
  return rashiTosafotTranslationTask.buildGenerationPrompt(candidate, priorFeedback).prompt;
}

export function continuationGenerationPrompt(candidate: CommentaryCandidate): string {
  return rashiTosafotTranslationTask.buildContinuationGenerationPrompt!(candidate).prompt;
}

export function critiquePrompt(candidate: CommentaryCandidate, edit: Edit): string {
  return rashiTosafotTranslationTask.buildCritiquePrompt!(candidate, edit).prompt;
}

export function continuationCritiquePrompt(candidate: CommentaryCandidate, edit: Edit): string {
  return rashiTosafotTranslationTask.buildContinuationCritiquePrompt!(candidate, edit).prompt;
}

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
