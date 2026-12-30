import {PageRecordStore} from "./page_record_store";

export interface ModernHebrewEnglishCorrection {
  previousEnglish?: string;
  updatedEnglish: string;
  reason: string;
}

export interface ModernHebrewEdit {
  modernHebrew: string;
  status?: "pending";
  approved?: string | string[];
  model?: string;
  englishCorrection?: ModernHebrewEnglishCorrection;
}

export const MODERN_HEBREW_OUTPUT_DIR = "precomputed/rashi_tosafot_modern_hebrew";

export const modernHebrewStore = new PageRecordStore<ModernHebrewEdit>(MODERN_HEBREW_OUTPUT_DIR);

export function modernHebrewEditsPath(page: string): string {
  return modernHebrewStore.pathForPage(page);
}

export function modernHebrewEditsForPage(
  page: string,
): Record<string, ModernHebrewEdit> | undefined {
  return modernHebrewStore.readPage(page);
}

export function writeModernHebrewEdit(page: string, ref: string, edit: ModernHebrewEdit): void {
  modernHebrewStore.writeEntry(page, ref, edit);
}
