import {books} from "../books";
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
  ModernHebrewEnglishCorrection,
  modernHebrewEditsForPage,
  writeModernHebrewEdit,
} from "../precomputed/modern_hebrew_edits";
import {
  listPagesWithGenerationRecords,
  readGenerationRecordsForPage,
} from "../precomputed/rsi_state/generation_record";
import {formatPageSkeleton} from "../precomputed/rsi_state/page_skeleton";
import {splitOnBookName} from "../refs";
import {
  DecodedImage,
  extractBase64ImagesForFields,
  formatCritiqueImagePlaceholderNote,
  formatGenerationImagePlaceholderNote,
  replaceBase64ImagesWithTempFileLocations,
  restoreBase64Images,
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
  TaskPrHighlights,
  ValidationResult,
} from "./rsi_task_types";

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
  const withoutPlaceholders = htmlFragment
    .replace(/IMAGE_PLACEHOLDER_\d+/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&[\d#a-z]+;/gi, " ");
  return withoutPlaceholders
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

  const openingBoldCount = (modernHebrew.match(/<b\b[^>]*>/gi) ?? []).length;
  const closingBoldCount = (modernHebrew.match(/<\/b>/gi) ?? []).length;
  if (openingBoldCount !== closingBoldCount) {
    return {
      valid: false,
      reason: `Mismatched <b> tags in "modernHebrew" (${openingBoldCount} opening, ${closingBoldCount} closing).`,
    };
  }

  const openingStrongCount = (modernHebrew.match(/<strong\b[^>]*>/gi) ?? []).length;
  const closingStrongCount = (modernHebrew.match(/<\/strong>/gi) ?? []).length;
  if (openingStrongCount !== closingStrongCount) {
    return {
      valid: false,
      reason: `Mismatched <strong> tags in "modernHebrew" (${openingStrongCount} opening, ${closingStrongCount} closing).`,
    };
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
      if (isAbbreviationOrNumeralToken(word)) continue;
      if (countHebrewLetters(word) < 2) continue;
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
        reason: `Too many explanation/expansion words outside bold source tags are vocalized `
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

export function normalizeModernHebrewOutput(
  candidate: CommentaryCandidate,
  output: ModernHebrewGenerationOutput,
  images?: DecodedImage[],
): ModernHebrewGenerationOutput {
  const effectiveImages = images ?? extractBase64ImagesForFields({
    hebrewSource: candidate.hebrewSource,
    ...resolveExistingReferenceContext(candidate),
  }, candidate.ref).images;

  const restoredModernHebrew = restoreBase64Images(output.modernHebrew ?? "", effectiveImages);
  const rawUpdatedEnglish = output.updatedEnglish !== undefined
    ? restoreBase64Images(output.updatedEnglish, effectiveImages).trim()
    : undefined;
  const rawReason = output.englishChangeReason?.trim();

  return {
    modernHebrew: restoredModernHebrew,
    ...(rawUpdatedEnglish ? {updatedEnglish: rawUpdatedEnglish} : {}),
    ...(rawReason ? {englishChangeReason: rawReason} : {}),
  };
}

export function isFreshModernHebrewTranslation(candidate: CommentaryCandidate): boolean {
  return checkGenerationRecordFreshness(
    TASK_TYPE,
    candidate.page,
    candidate.ref,
    candidate.hebrewSource,
    () => {
      const edit = modernHebrewEditsForPage(candidate.page)?.[candidate.ref];
      return (edit?.modernHebrew?.trim().length ?? 0) > 0;
    },
  );
}

interface ModernHebrewWorkedExample {
  hebrewSource: string;
  existingEnglish?: string;
  modernHebrew: string;
}

const MAX_WORKED_EXAMPLES = 2;

const FALLBACK_WORKED_EXAMPLE: Record<Commentator, ModernHebrewWorkedExample> = {
  Rashi: {
    hebrewSource: "מתני' כ\"א תקיעות מפרש להו בפ' החליל",
    existingEnglish: "<strong class=\"dibur-hamatchil\">The Mishnah:</strong> Twenty-one blasts — "
      + "[the Gemara] explains them in the chapter [entitled] Hechalil:",
    modernHebrew: "<strong class=\"dibur-hamatchil\">מַתְנִיתִין</strong> (המשנה) - "
      + "<b>עֶשְׂרִים וְאַחַת תְּקִיעוֹת</b>, הגמרא <b>מְפָרֵשׁ לְהוּ</b> (מפרשת אותן) "
      + "<b>בְּפֶרֶק הֶחָלִיל</b>:",
  },
  Tosafot: {
    hebrewSource: "וכן משמע בכל דוכתא אא\"כ פירש",
    existingEnglish: "<strong class=\"dibur-hamatchil\">And so it implies:</strong> in every place, "
      + "unless [his teacher] explained otherwise.",
    modernHebrew: "<strong class=\"dibur-hamatchil\">וְכֵן מַשְׁמַע</strong> - "
      + "כך עולה <b>בְּכָל דּוּכְתָּא</b> (בכל מקום), "
      + "<b>אֶלָּא אִם כֵּן פֵּירֵשׁ</b> רבו אחרת:",
  },
};

function findWorkedExamples(
  commentator: Commentator,
  excludeRef: string,
): ModernHebrewWorkedExample[] {
  const examples: ModernHebrewWorkedExample[] = [];
  for (const page of listPagesWithGenerationRecords(TASK_TYPE)) {
    const edits = modernHebrewEditsForPage(page);
    if (!edits) continue;
    const aiEdits = aiEditsForPage(page);
    const records = readGenerationRecordsForPage(TASK_TYPE, page);
    for (const [ref, record] of Object.entries(records)) {
      if (record.needsHumanAttention) continue;
      if (ref === excludeRef || !ref.startsWith(`${commentator} on `)) continue;
      const edit = edits[ref];
      if (!edit?.modernHebrew) continue;
      const existingEnglish = aiEdits?.[ref]?.english;
      examples.push({
        hebrewSource: replaceBase64ImagesWithTempFileLocations(record.sourceText, {ref}),
        existingEnglish: existingEnglish !== undefined
          ? replaceBase64ImagesWithTempFileLocations(existingEnglish, {ref})
          : undefined,
        modernHebrew: replaceBase64ImagesWithTempFileLocations(edit.modernHebrew, {ref}),
      });
      if (examples.length >= MAX_WORKED_EXAMPLES) return examples;
    }
  }
  return examples;
}

function formatWorkedExamples(examples: ModernHebrewWorkedExample[]): string {
  return examples.map((example, i) => [
    `Example ${i + 1}:`,
    `  Source Hebrew: ${example.hebrewSource}`,
    example.existingEnglish ? `  Existing English: ${example.existingEnglish}` : undefined,
    `  Modern Hebrew: ${example.modernHebrew}`,
  ].filter((line): line is string => line !== undefined).join("\n")).join("\n\n");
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

function extractPromptFieldsWithImages(candidate: CommentaryCandidate): {
  hebrewSourceWithPlaceholders: string;
  existingPunctuatedHebrewWithPlaceholders?: string;
  existingEnglishWithPlaceholders?: string;
  images: DecodedImage[];
} {
  const {existingPunctuatedHebrew, existingEnglish} = resolveExistingReferenceContext(candidate);
  const {textsWithPlaceholders, images} = extractBase64ImagesForFields({
    hebrewSource: candidate.hebrewSource,
    existingPunctuatedHebrew,
    existingEnglish,
  }, candidate.ref);
  return {
    hebrewSourceWithPlaceholders: textsWithPlaceholders.hebrewSource ?? candidate.hebrewSource,
    existingPunctuatedHebrewWithPlaceholders: textsWithPlaceholders.existingPunctuatedHebrew,
    existingEnglishWithPlaceholders: textsWithPlaceholders.existingEnglish,
    images,
  };
}

export function modernHebrewGenerationPrompt(
  candidate: CommentaryCandidate,
  priorFeedback?: string,
): {prompt: string; images: DecodedImage[]} {
  const skeleton = buildPageSkeletonOrThrow(candidate);
  const examples = findWorkedExamples(candidate.commentator, candidate.ref);
  const workedExamples = examples.length > 0
    ? examples
    : [FALLBACK_WORKED_EXAMPLE[candidate.commentator]];
  const {
    hebrewSourceWithPlaceholders,
    existingPunctuatedHebrewWithPlaceholders,
    existingEnglishWithPlaceholders,
    images,
  } = extractPromptFieldsWithImages(candidate);
  const imageNote = formatGenerationImagePlaceholderNote(
    images,
    " (and in updatedEnglish if proposed)",
  );

  const prompt = renderPrompt("modern_hebrew_generation.md", {
    workedExamples: formatWorkedExamples(workedExamples),
    pageIndex: formatPageSkeleton(skeleton),
    targetComment: renderTargetComment(candidate, hebrewSourceWithPlaceholders, imageNote),
    referenceContext: formatReferenceContextSection(
      existingPunctuatedHebrewWithPlaceholders,
      existingEnglishWithPlaceholders,
    ),
    priorFeedback: priorFeedback
      && `Your previous attempt was rejected for this reason — fix it: ${priorFeedback}`,
  });
  return {prompt, images};
}

export function continuationModernHebrewGenerationPrompt(
  candidate: CommentaryCandidate,
): {prompt: string; images: DecodedImage[]} {
  const {
    hebrewSourceWithPlaceholders,
    existingPunctuatedHebrewWithPlaceholders,
    existingEnglishWithPlaceholders,
    images,
  } = extractPromptFieldsWithImages(candidate);
  const imageNote = formatGenerationImagePlaceholderNote(
    images,
    " (and in updatedEnglish if proposed)",
  );

  const prompt = renderPrompt("modern_hebrew_continuation.md", {
    targetComment: renderTargetComment(candidate, hebrewSourceWithPlaceholders, imageNote),
    referenceContext: formatReferenceContextSection(
      existingPunctuatedHebrewWithPlaceholders,
      existingEnglishWithPlaceholders,
    ),
  });
  return {prompt, images};
}

function buildModernHebrewCritiquePromptFields(
  candidate: CommentaryCandidate,
  output: ModernHebrewGenerationOutput,
): {
  params: Record<string, string | undefined>;
  images: DecodedImage[];
} {
  const {existingEnglish} = resolveExistingReferenceContext(candidate);
  const {textsWithPlaceholders, images} = extractBase64ImagesForFields({
    originalHebrew: candidate.hebrewSource,
    existingEnglish,
    proposedModernHebrew: output.modernHebrew,
    proposedUpdatedEnglish: output.updatedEnglish,
  }, candidate.ref);
  const imageNote = formatCritiqueImagePlaceholderNote(images);

  return {
    params: {
      commentRef: candidate.ref,
      originalHebrew: textsWithPlaceholders.originalHebrew ?? "",
      existingEnglish: textsWithPlaceholders.existingEnglish ?? "(none)",
      proposedModernHebrew: textsWithPlaceholders.proposedModernHebrew ?? "",
      proposedUpdatedEnglish: textsWithPlaceholders.proposedUpdatedEnglish ?? "(unchanged)",
      proposedEnglishChangeReason: output.englishChangeReason ?? "(none)",
      imageNote,
    },
    images,
  };
}

export function modernHebrewCritiquePrompt(
  candidate: CommentaryCandidate,
  output: ModernHebrewGenerationOutput,
): {prompt: string; images: DecodedImage[]} {
  const {params, images} = buildModernHebrewCritiquePromptFields(candidate, output);
  return {
    prompt: renderPrompt("modern_hebrew_critique.md", params),
    images,
  };
}

export function continuationModernHebrewCritiquePrompt(
  candidate: CommentaryCandidate,
  output: ModernHebrewGenerationOutput,
): {prompt: string; images: DecodedImage[]} {
  const {params, images} = buildModernHebrewCritiquePromptFields(candidate, output);
  return {
    prompt: renderPrompt("modern_hebrew_critique_continuation.md", params),
    images,
  };
}

export interface EnglishChangeReportItem {
  page: string;
  ref: string;
  correction: ModernHebrewEnglishCorrection;
}

function pageFromPrecomputedPath(filePath: string, directoryPrefix: string): string | undefined {
  const normalizedPrefix = `${directoryPrefix.replace(/\/+$/, "")}/`;
  if (!filePath.startsWith(normalizedPrefix) || !filePath.endsWith(".json")) {
    return undefined;
  }
  const relative = filePath.slice(normalizedPrefix.length, -".json".length);
  const slashIndex = relative.lastIndexOf("/");
  if (slashIndex === -1) return undefined;
  const page = `${relative.slice(0, slashIndex)} ${relative.slice(slashIndex + 1)}`;
  const [bookName] = splitOnBookName(page);
  return books.byCanonicalName[bookName] ? page : undefined;
}

/**
 * Inspects changed file paths from a batch or branch and returns every comment whose existing
 * English translation was modified by the modern Hebrew task.
 */
export function collectEnglishChangesFromPaths(
  changedPaths: string[],
  readModernHebrewPage: (
    page: string,
  ) => Record<string, ModernHebrewEdit> | undefined = modernHebrewEditsForPage,
): {changes: EnglishChangeReportItem[]; unattributedAiAdditionPaths: string[]} {
  const pagesToInspect = new Set<string>();
  const modifiedAiAdditionPaths: string[] = [];

  for (const filePath of changedPaths) {
    const modernHebrewPage = pageFromPrecomputedPath(filePath, MODERN_HEBREW_OUTPUT_DIR);
    if (modernHebrewPage) {
      pagesToInspect.add(modernHebrewPage);
    }
    const aiAdditionPage = pageFromPrecomputedPath(filePath, AI_ADDITIONS_OUTPUT_DIR);
    if (aiAdditionPage) {
      pagesToInspect.add(aiAdditionPage);
      modifiedAiAdditionPaths.push(filePath);
    }
  }

  const changes: EnglishChangeReportItem[] = [];
  const pagesWithRecordedChanges = new Set<string>();
  for (const page of Array.from(pagesToInspect).sort()) {
    const pageEdits = readModernHebrewPage(page);
    if (!pageEdits) continue;
    for (const ref of Object.keys(pageEdits).sort()) {
      const correction = pageEdits[ref]?.englishCorrection;
      if (correction) {
        changes.push({page, ref, correction});
        pagesWithRecordedChanges.add(page);
      }
    }
  }

  const unattributedAiAdditionPaths = modifiedAiAdditionPaths.filter(filePath => {
    const page = pageFromPrecomputedPath(filePath, AI_ADDITIONS_OUTPUT_DIR);
    return !page || !pagesWithRecordedChanges.has(page);
  });

  return {changes, unattributedAiAdditionPaths};
}

function toBlockquote(text: string): string {
  return text
    .split("\n")
    .map(line => `  > ${line}`)
    .join("\n");
}

/**
 * Formats a loud, impossible-to-miss GitHub PR review callout whenever any existing English
 * translation was changed during a modern Hebrew translation run.
 */
export function formatEnglishChangePrHighlights(
  changedPaths: string[],
  readModernHebrewPage: (
    page: string,
  ) => Record<string, ModernHebrewEdit> | undefined = modernHebrewEditsForPage,
): TaskPrHighlights | undefined {
  const {changes, unattributedAiAdditionPaths} = collectEnglishChangesFromPaths(
    changedPaths,
    readModernHebrewPage,
  );
  if (changes.length === 0 && unattributedAiAdditionPaths.length === 0) {
    return undefined;
  }

  const sections: string[] = [];
  if (changes.length > 0) {
    const countLabel = `${changes.length} English ${changes.length === 1 ? "change" : "changes"}`;
    sections.push(
      "> [!WARNING]\n"
      + `> **EXISTING ENGLISH TRANSLATIONS WERE MODIFIED (${countLabel}).** `
      + "Review every English change below carefully before merging!",
    );
    sections.push("### ⚠️ Modified English Translations");
    for (const item of changes) {
      const lines = [
        `#### \`${item.ref}\` (\`${item.page}\`)`,
        `- **Why changed:** ${item.correction.reason}`,
        `- **Previous English:**\n${toBlockquote(item.correction.previousEnglish ?? "(none)")}`,
        `- **Updated English:**\n${toBlockquote(item.correction.updatedEnglish)}`,
      ];
      sections.push(lines.join("\n"));
    }
    if (unattributedAiAdditionPaths.length > 0) {
      sections.push(
        "#### Additional modified `precomputed/ai_additions` files\n"
        + unattributedAiAdditionPaths.map(filePath => `- \`${filePath}\``).join("\n"),
      );
    }
    return {
      titleSuffix: `[⚠️ ${countLabel}]`,
      markdown: sections.join("\n\n"),
    };
  }

  sections.push(
    "> [!WARNING]\n"
    + `> **EXISTING ENGLISH TRANSLATIONS WERE MODIFIED (${unattributedAiAdditionPaths.length} file(s) under \`${AI_ADDITIONS_OUTPUT_DIR}\`).** `
    + "Inspect the diff carefully before merging!",
  );
  sections.push(unattributedAiAdditionPaths.map(filePath => `- \`${filePath}\``).join("\n"));
  return {
    titleSuffix: "[⚠️ English changes]",
    markdown: sections.join("\n\n"),
  };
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

export const rashiTosafotModernHebrewTask: RsiTaskDefinition<
  CommentaryCandidate,
  ModernHebrewGenerationOutput
> = {
  taskType: TASK_TYPE,
  description: "Translate Rashi and Tosafot comments into Steinsaltz-style vocalized modern Hebrew",
  promptVersion: PROMPT_VERSION,
  managedOutputPaths: [MODERN_HEBREW_OUTPUT_DIR, AI_ADDITIONS_OUTPUT_DIR],
  allowedTools: CONTEXT_FETCH_ALLOWED_TOOLS,
  prBodyDescription: "Automated batch of newly-generated Steinsaltz-style modern Hebrew "
    + `translations saved under \`${MODERN_HEBREW_OUTPUT_DIR}/\`.`,
  listCandidates: scope => listCommentaryCandidates(scope),
  listNeedsHumanCandidates: (scope, attemptedRefs) => (
    listNeedsHumanCommentaryCandidates(TASK_TYPE, scope, attemptedRefs)
  ),
  isFresh: isFreshModernHebrewTranslation,
  getSourceText: candidate => candidate.hebrewSource,
  buildGenerationPrompt: (candidate, priorFeedback) => (
    modernHebrewGenerationPrompt(candidate, priorFeedback)
  ),
  buildContinuationGenerationPrompt: candidate => (
    continuationModernHebrewGenerationPrompt(candidate)
  ),
  parseGenerationOutput: (rawText, candidate, images) => {
    const parsed = parseJsonResponse<ModernHebrewGenerationOutput>(rawText);
    return normalizeModernHebrewOutput(candidate, parsed, images);
  },
  normalizeOutput: (candidate, output) => normalizeModernHebrewOutput(candidate, output),
  formatParseErrorFeedback: error => (
    `Your previous response errored rather than producing a usable result: ${error}. `
    + 'Respond with ONLY a JSON object matching {"modernHebrew": string, '
    + '"updatedEnglish"?: string, "englishChangeReason"?: string} — no other text.'
  ),
  validateOutput: (candidate, output) => validateModernHebrewOutput(candidate, output),
  buildCritiquePrompt: (candidate, output) => modernHebrewCritiquePrompt(candidate, output),
  buildContinuationCritiquePrompt: (candidate, output) => (
    continuationModernHebrewCritiquePrompt(candidate, output)
  ),
  saveOutput: saveModernHebrewOutput,
  formatPrHighlights: changedPaths => formatEnglishChangePrHighlights(changedPaths),
};

export function generateModernHebrewViaAgent(
  candidate: CommentaryCandidate,
  priorFeedback?: string,
  options?: TaskExecutionOptions,
): Promise<GeneratedOutput<ModernHebrewGenerationOutput>> {
  return runGenerateAgentCall(rashiTosafotModernHebrewTask, candidate, priorFeedback, options);
}

export function critiqueModernHebrewViaAgent(
  candidate: CommentaryCandidate,
  output: ModernHebrewGenerationOutput,
  options?: TaskExecutionOptions,
): Promise<CritiqueOutcome> {
  return runCritiqueAgentCall(rashiTosafotModernHebrewTask, candidate, output, options);
}

export function generateAndRecordModernHebrew(
  candidate: CommentaryCandidate,
  options?: TaskExecutionOptions,
): Promise<GeneratedOutput<ModernHebrewGenerationOutput> | undefined> {
  return generateTaskCandidate(rashiTosafotModernHebrewTask, candidate, options);
}

export function recordModernHebrewGeneration(
  candidate: CommentaryCandidate,
  generated: GeneratedOutput<ModernHebrewGenerationOutput>,
): void {
  recordTaskGeneration(rashiTosafotModernHebrewTask, candidate, generated);
}

export function recordModernHebrewNeedsHuman(
  candidate: CommentaryCandidate,
  failure: ExhaustedAttemptsInfo,
): void {
  recordTaskNeedsHuman(rashiTosafotModernHebrewTask, candidate, failure);
}
