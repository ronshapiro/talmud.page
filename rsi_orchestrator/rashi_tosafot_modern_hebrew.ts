import {stripHebrewNonletters} from "../hebrew";
import {
  aiEditsForPage,
  Edit,
  OUTPUT_DIR as AI_ADDITIONS_OUTPUT_DIR,
  writeAiEdit,
} from "../precomputed/ai_edits";
import {
  MODERN_HEBREW_OUTPUT_DIR,
  ModernHebrewEdit,
  modernHebrewEditsForPage,
  writeModernHebrewEdit,
} from "../precomputed/modern_hebrew_edits";
import {CommentaryCandidate, Commentator} from "./commentary_candidates";
import {
  checkBalancedHtmlTag,
  createCommentaryTask,
  WorkedExampleField,
} from "./commentary_task";
import {formatEnglishChangePrHighlights} from "./modern_hebrew_pr_highlights";
import {GeneratedOutput, ValidationResult} from "./rsi_task_types";

/**
 * Translates Rashi and Tosafot comments into Steinsaltz-style interwoven modern Hebrew:
 * preserves the original source words bolded and vocalized with expanded ראשי תיבות, weaves
 * unvocalized modern Hebrew explanations/translations around them (vocalizing expansions only
 * when ambiguous or an obscure term from the text), stays close to the existing English
 * translation, and flags + updates English translations loudly in PR review when a genuine error
 * in the existing English is found.
 */

export const TASK_TYPE = "rashi_tosafot_modern_hebrew";
export const PROMPT_VERSION = "v1";

export interface ModernHebrewGenerationOutput {
  modernHebrew: string;
  updatedEnglish?: string;
  englishChangeReason?: string;
}

const HEBREW_LETTER_PATTERN = /[\u05D0-\u05EA]/;
const HEBREW_NIKKUD_PATTERN = /[\u05B0-\u05BC\u05C1\u05C2\u05C7]/;
const SOURCE_SPAN_PATTERN = /<(?:b\b[^>]*|strong\s+class=["']dibur-hamatchil["'][^>]*)>([\S\s]*?)<\/(?:b|strong)>/gi;
const MIN_EXPLANATION_WORDS_FOR_OVER_VOCALIZATION_CHECK = 4;
const MAX_EXPLANATION_VOCALIZED_RATIO = 0.5;

function extractHebrewWordTokens(htmlFragment: string): string[] {
  return htmlFragment
    .replace(/IMAGE_PLACEHOLDER_\d+/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&[\d#a-z]+;/gi, " ")
    .split(/[\s!(),.:;?[\]{}־–—-]+/)
    .map(token => token.trim())
    .filter(token => HEBREW_LETTER_PATTERN.test(token));
}

function countHebrewLetters(word: string): number {
  return (stripHebrewNonletters(word).match(/[\u05D0-\u05EA]/g) ?? []).length;
}

function isAbbreviationOrNumeralToken(word: string): boolean {
  return /["'׳״]/.test(word);
}

export function resolveExistingReferenceContext(candidate: CommentaryCandidate): {
  existingPunctuatedHebrew?: string;
  existingEnglish?: string;
} {
  const aiEdit = aiEditsForPage(candidate.page)?.[candidate.ref];
  const existingPunctuatedHebrew = aiEdit?.hebrew?.trim() || undefined;
  const existingEnglish = aiEdit?.english?.trim() || candidate.sefariaEnglish?.trim() || undefined;
  return {existingPunctuatedHebrew, existingEnglish};
}

function formatReferenceContextSection(
  existingPunctuatedHebrew: string | undefined,
  existingEnglish: string | undefined,
): string | undefined {
  const lines: string[] = [];
  if (existingPunctuatedHebrew) {
    lines.push(`Existing punctuated Hebrew (reference): ${existingPunctuatedHebrew}`);
  }
  if (existingEnglish) {
    lines.push(
      `Existing English translation (stay as close to this as possible; flag via "updatedEnglish" + "englishChangeReason" ONLY if genuinely wrong): ${existingEnglish}`,
    );
  }
  return lines.length > 0 ? lines.join("\n") : undefined;
}

export function validateModernHebrewOutput(
  candidate: CommentaryCandidate,
  output: ModernHebrewGenerationOutput,
  existingEnglishOverride?: string,
): ValidationResult {
  const modernHebrew = output.modernHebrew?.trim() ?? "";
  if (!modernHebrew) {
    return {
      valid: false,
      reason: 'Missing required non-empty "modernHebrew" field in JSON response.',
    };
  }
  if (!HEBREW_LETTER_PATTERN.test(modernHebrew)) {
    return {
      valid: false,
      reason: '"modernHebrew" must contain Hebrew text.',
    };
  }
  if (/<abbr\b/i.test(modernHebrew)) {
    return {
      valid: false,
      reason: 'Do not use <abbr> tags in "modernHebrew" — expand ראשי תיבות inline into full vocalized words inside <b> / <strong class="dibur-hamatchil">.',
    };
  }
  if (/<span\s+class=["']explanation["']/i.test(modernHebrew)) {
    return {
      valid: false,
      reason: 'Do not use <span class="explanation"> in "modernHebrew" — weave unbolded, unvocalized modern Hebrew explanations inline around <b>...</b> source words.',
    };
  }

  for (const tagName of ["b", "strong"]) {
    const tagCheck = checkBalancedHtmlTag(modernHebrew, tagName, '"modernHebrew"');
    if (!tagCheck.valid) return tagCheck;
  }

  const sourceSpanContents: string[] = [];
  SOURCE_SPAN_PATTERN.lastIndex = 0;
  let spanMatch = SOURCE_SPAN_PATTERN.exec(modernHebrew);
  while (spanMatch) {
    sourceSpanContents.push(spanMatch[1]);
    spanMatch = SOURCE_SPAN_PATTERN.exec(modernHebrew);
  }
  if (sourceSpanContents.length === 0) {
    return {
      valid: false,
      reason: 'Wrap source words in Steinsaltz style using <strong class="dibur-hamatchil">...</strong> and <b>...</b> with nikkud.',
    };
  }

  const unvocalizedSourceWords: string[] = [];
  let checkedSourceWords = 0;
  for (const content of sourceSpanContents) {
    for (const word of extractHebrewWordTokens(content)) {
      if (isAbbreviationOrNumeralToken(word) || countHebrewLetters(word) < 2) continue;
      checkedSourceWords += 1;
      if (!HEBREW_NIKKUD_PATTERN.test(word)) {
        unvocalizedSourceWords.push(word);
      }
    }
  }
  if (checkedSourceWords > 0 && unvocalizedSourceWords.length > 0) {
    const sample = unvocalizedSourceWords.slice(0, 6).join(", ");
    return {
      valid: false,
      reason: 'Every source word inside <strong class="dibur-hamatchil"> and <b> must be vocalized with nikkud. '
        + `Unvocalized source word(s): ${sample}.`,
    };
  }

  const explanationOnlyText = modernHebrew.replace(SOURCE_SPAN_PATTERN, " ");
  const explanationWords = extractHebrewWordTokens(explanationOnlyText)
    .filter(word => !isAbbreviationOrNumeralToken(word) && countHebrewLetters(word) >= 2);
  if (explanationWords.length >= MIN_EXPLANATION_WORDS_FOR_OVER_VOCALIZATION_CHECK) {
    const vocalizedExplanationCount = explanationWords.filter(
      word => HEBREW_NIKKUD_PATTERN.test(word),
    ).length;
    if (vocalizedExplanationCount / explanationWords.length > MAX_EXPLANATION_VOCALIZED_RATIO) {
      return {
        valid: false,
        reason: "Too many explanation/expansion words outside bold source tags are vocalized "
          + `(${vocalizedExplanationCount}/${explanationWords.length}). Do NOT vocalize `
          + "expansions/explanations unless a word is ambiguous or an obscure term from the text.",
      };
    }
  }

  const existingEnglish = existingEnglishOverride !== undefined
    ? existingEnglishOverride.trim()
    : resolveExistingReferenceContext(candidate).existingEnglish;
  const updatedEnglish = output.updatedEnglish?.trim();
  const englishChangeReason = output.englishChangeReason?.trim();

  if (updatedEnglish && !englishChangeReason) {
    return {
      valid: false,
      reason: 'When providing "updatedEnglish", you must also provide a non-empty "englishChangeReason" explaining what was wrong in the existing English.',
    };
  }
  if (!updatedEnglish && englishChangeReason) {
    return {
      valid: false,
      reason: 'When providing "englishChangeReason", you must also provide the corrected translation in "updatedEnglish" (or omit both if the existing English is accurate).',
    };
  }
  if (updatedEnglish && existingEnglish && updatedEnglish === existingEnglish) {
    return {
      valid: false,
      reason: '"updatedEnglish" is identical to the existing English translation. Omit "updatedEnglish" and "englishChangeReason" unless correcting an actual error.',
    };
  }
  if (updatedEnglish && /<span\s+class=["']explanation["']/i.test(updatedEnglish)) {
    return {
      valid: false,
      reason: 'Use square brackets [...] rather than <span class="explanation"> for implied words in "updatedEnglish".',
    };
  }

  return {valid: true};
}

export function saveModernHebrewOutput(
  candidate: CommentaryCandidate,
  generated: GeneratedOutput<ModernHebrewGenerationOutput>,
): void {
  const {existingEnglish} = resolveExistingReferenceContext(candidate);
  const {modernHebrew, updatedEnglish, englishChangeReason} = generated.output;
  const hasEnglishCorrection = updatedEnglish !== undefined
    && updatedEnglish.length > 0
    && englishChangeReason !== undefined
    && englishChangeReason.length > 0
    && updatedEnglish !== existingEnglish;

  const modernHebrewEdit: ModernHebrewEdit = {
    modernHebrew,
    status: "pending",
    ...(generated.model ? {model: generated.model} : {}),
    ...(hasEnglishCorrection
      ? {
        englishCorrection: {
          ...(existingEnglish ? {previousEnglish: existingEnglish} : {}),
          updatedEnglish,
          reason: englishChangeReason,
        },
      }
      : {}),
  };
  writeModernHebrewEdit(candidate.page, candidate.ref, modernHebrewEdit);

  if (hasEnglishCorrection) {
    const existingAiEdit = aiEditsForPage(candidate.page)?.[candidate.ref];
    const updatedAiEdit: Edit = {
      ...(existingAiEdit?.hebrew !== undefined ? {hebrew: existingAiEdit.hebrew} : {}),
      english: updatedEnglish,
      status: "pending",
      ...(generated.model
        ? {model: generated.model}
        : (existingAiEdit?.model ? {model: existingAiEdit.model} : {})),
    };
    writeAiEdit(candidate.page, candidate.ref, updatedAiEdit);
  }
}

const FALLBACK_WORKED_EXAMPLES: Record<Commentator, ReadonlyArray<WorkedExampleField>> = {
  Rashi: [
    {label: "Source Hebrew", value: "מתני' כ\"א תקיעות מפרש להו בפ' החליל"},
    {
      label: "Existing English",
      value: "<strong class=\"dibur-hamatchil\">The Mishnah:</strong> Twenty-one blasts — "
        + "[the Gemara] explains them in the chapter [entitled] Hechalil:",
    },
    {
      label: "Modern Hebrew",
      value: "<strong class=\"dibur-hamatchil\">מַתְנִיתִין</strong> (המשנה) - "
        + "<b>עֶשְׂרִים וְאַחַת תְּקִיעוֹת</b>, הגמרא <b>מְפָרֵשׁ לְהוּ</b> (מפרשת אותן) "
        + "<b>בְּפֶרֶק הֶחָלִיל</b>:",
    },
  ],
  Tosafot: [
    {label: "Source Hebrew", value: "וכן משמע בכל דוכתא אא\"כ פירש"},
    {
      label: "Existing English",
      value: "<strong class=\"dibur-hamatchil\">And so it implies:</strong> in every place, "
        + "unless [his teacher] explained otherwise.",
    },
    {
      label: "Modern Hebrew",
      value: "<strong class=\"dibur-hamatchil\">וְכֵן מַשְׁמַע</strong> - "
        + "כך עולה <b>בְּכָל דּוּכְתָּא</b> (בכל מקום), "
        + "<b>אֶלָּא אִם כֵּן פֵּירֵשׁ</b> רבו אחרת:",
    },
  ],
};

interface ModernHebrewExamplePageData {
  edits: Record<string, ModernHebrewEdit>;
  aiEdits: Record<string, Edit> | undefined;
}

export const rashiTosafotModernHebrewTask = createCommentaryTask<
  ModernHebrewGenerationOutput,
  ModernHebrewExamplePageData
>({
  taskType: TASK_TYPE,
  description: "Translate Rashi and Tosafot comments into Steinsaltz-style vocalized modern Hebrew",
  promptVersion: PROMPT_VERSION,
  managedOutputPaths: [MODERN_HEBREW_OUTPUT_DIR, AI_ADDITIONS_OUTPUT_DIR],
  expectedJsonDescription: 'a JSON object matching {"modernHebrew": string, '
    + '"updatedEnglish"?: string, "englishChangeReason"?: string}',
  outputImageFields: ["modernHebrew", "updatedEnglish"],
  imageOutputContextNote: " (and in updatedEnglish if proposed)",
  prompts: {
    generation: "modern_hebrew_generation.md",
    continuationGeneration: "modern_hebrew_continuation.md",
    critique: "modern_hebrew_critique.md",
    continuationCritique: "modern_hebrew_critique_continuation.md",
  },
  hasExistingOutput: candidate => {
    const edit = modernHebrewEditsForPage(candidate.page)?.[candidate.ref];
    return (edit?.modernHebrew?.trim().length ?? 0) > 0;
  },
  loadWorkedExamplePageData: page => {
    const edits = modernHebrewEditsForPage(page);
    return edits ? {edits, aiEdits: aiEditsForPage(page)} : undefined;
  },
  buildWorkedExample: ({edits, aiEdits}, ref, sourceText) => {
    const edit = edits[ref];
    if (!edit?.modernHebrew) return undefined;
    return [
      {label: "Source Hebrew", value: sourceText},
      {label: "Existing English", value: aiEdits?.[ref]?.english},
      {label: "Modern Hebrew", value: edit.modernHebrew},
    ];
  },
  fallbackWorkedExamples: FALLBACK_WORKED_EXAMPLES,
  extraGenerationImageFields: candidate => resolveExistingReferenceContext(candidate),
  extraGenerationPromptParams: (_candidate, textsWithPlaceholders) => ({
    referenceContext: formatReferenceContextSection(
      textsWithPlaceholders.existingPunctuatedHebrew,
      textsWithPlaceholders.existingEnglish,
    ),
  }),
  critiqueImageFields: (candidate, output) => ({
    existingEnglish: resolveExistingReferenceContext(candidate).existingEnglish,
    proposedModernHebrew: output.modernHebrew,
    proposedUpdatedEnglish: output.updatedEnglish,
  }),
  critiquePromptParams: (_candidate, output, textsWithPlaceholders) => ({
    existingEnglish: textsWithPlaceholders.existingEnglish ?? "(none)",
    proposedModernHebrew: textsWithPlaceholders.proposedModernHebrew ?? "",
    proposedUpdatedEnglish: textsWithPlaceholders.proposedUpdatedEnglish ?? "(unchanged)",
    proposedEnglishChangeReason: output.englishChangeReason ?? "(none)",
  }),
  postProcessOutput: (_candidate, output) => {
    const rawUpdatedEnglish = output.updatedEnglish?.trim();
    const rawReason = output.englishChangeReason?.trim();
    return {
      modernHebrew: output.modernHebrew ?? "",
      ...(rawUpdatedEnglish ? {updatedEnglish: rawUpdatedEnglish} : {}),
      ...(rawReason ? {englishChangeReason: rawReason} : {}),
    };
  },
  validateOutput: (candidate, output) => validateModernHebrewOutput(candidate, output),
  saveOutput: saveModernHebrewOutput,
  formatPrHighlights: changedPaths => formatEnglishChangePrHighlights(changedPaths),
});
