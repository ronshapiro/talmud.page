import {OUTPUT_DIR as AI_ADDITIONS_OUTPUT_DIR} from "../precomputed/ai_edits";
import {
  ModernHebrewEdit,
  ModernHebrewEnglishCorrection,
  modernHebrewEditsForPage,
  modernHebrewStore,
} from "../precomputed/modern_hebrew_edits";
import {pageFromRecordPath} from "../precomputed/page_record_store";
import {TaskPrHighlights} from "./rsi_task_types";

export interface EnglishChangeReportItem {
  page: string;
  ref: string;
  correction: ModernHebrewEnglishCorrection;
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
    const modernHebrewPage = modernHebrewStore.pageFromPath(filePath);
    if (modernHebrewPage) {
      pagesToInspect.add(modernHebrewPage);
    }
    const aiAdditionPage = pageFromRecordPath(AI_ADDITIONS_OUTPUT_DIR, filePath);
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
    const page = pageFromRecordPath(AI_ADDITIONS_OUTPUT_DIR, filePath);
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
