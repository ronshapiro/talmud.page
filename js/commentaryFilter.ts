import {CommentaryType} from "../commentaries";
import {showTranslationButtonPreference} from "./settings";

export const COMMENTARY_HEADER_COLORS = ["orange", "blue", "purple", "gray"] as const;
export type CommentaryHeaderColor = (typeof COMMENTARY_HEADER_COLORS)[number];
export type NewCommentaryBehavior = "show" | "hide";
export type CommentaryFilterScope = "renderer" | "book";

export interface CommentaryFilterEntry {
  englishName: string;
  visible: boolean;
  color?: CommentaryHeaderColor;
}

export interface CommentaryFilterConfig {
  entries: CommentaryFilterEntry[];
  newCommentaryBehavior: NewCommentaryBehavior;
}

export interface ResolvedCommentaryType {
  commentaryType: CommentaryType;
  visible: boolean;
  color: CommentaryHeaderColor;
  hasCustomColor: boolean;
}

const GRAY_CLASS_NAMES = new Set([
  "psukim",
  "mishna",
  "tosefta",
  "show-more",
  "topics",
  "expandedContext",
  "comment-alternatives",
  "comment-context",
  "model",
  "jastrow",
]);

const BLUE_CLASS_NAMES = new Set([
  "ein-mishpat",
  "shulchan-arukh",
  "mishnah-berura",
  "mishneh-torah",
  "raavad",
  "kessef-mishneh",
  "lechem-mishneh",
  "peninei-halacha",
  "sefer-hachinukh",
]);

const PURPLE_CLASS_NAMES = new Set([
  "mesorat-hashas",
  "torah-temima",
  "mishna-reference",
]);

const VALID_COLORS: ReadonlySet<string> = new Set(COMMENTARY_HEADER_COLORS);

/** Returns the built-in default header color for a commentary CSS class name. */
export function defaultCommentaryColor(className: string): CommentaryHeaderColor {
  if (GRAY_CLASS_NAMES.has(className)) return "gray";
  if (BLUE_CLASS_NAMES.has(className)) return "blue";
  if (PURPLE_CLASS_NAMES.has(className)) return "purple";
  return "orange";
}

/** Returns the localStorage key for renderer-wide commentary filter settings. */
export function rendererFilterStorageKey(rendererType: string): string {
  return `commentaryFilter_${rendererType}`;
}

/** Returns the localStorage key for book-specific commentary filter settings. */
export function bookFilterStorageKey(rendererType: string, book: string): string {
  return `commentaryFilter_${rendererType}_book_${book}`;
}

function parseCommentaryFilterConfig(
  rawValue: string | undefined,
): CommentaryFilterConfig | undefined {
  if (!rawValue) return undefined;
  try {
    const parsed = JSON.parse(rawValue);
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.entries)) {
      return undefined;
    }
    const entries: CommentaryFilterEntry[] = [];
    for (const entry of parsed.entries) {
      if (!entry || typeof entry.englishName !== "string") continue;
      const color = typeof entry.color === "string" && VALID_COLORS.has(entry.color)
        ? (entry.color as CommentaryHeaderColor)
        : undefined;
      entries.push({
        englishName: entry.englishName,
        visible: entry.visible !== false,
        ...(color ? {color} : {}),
      });
    }
    const newCommentaryBehavior: NewCommentaryBehavior = parsed.newCommentaryBehavior === "hide"
      ? "hide"
      : "show";
    return {entries, newCommentaryBehavior};
  } catch {
    return undefined;
  }
}

/** Loads the saved commentary filter configuration for a renderer or specific book. */
export function loadCommentaryFilterConfig(
  rendererType: string,
  book?: string,
): CommentaryFilterConfig | undefined {
  const key = book
    ? bookFilterStorageKey(rendererType, book)
    : rendererFilterStorageKey(rendererType);
  return parseCommentaryFilterConfig(localStorage[key]);
}

/** Persists a commentary filter configuration to localStorage for the given scope. */
export function saveCommentaryFilterConfig(
  config: CommentaryFilterConfig,
  rendererType: string,
  book?: string,
): void {
  const key = book
    ? bookFilterStorageKey(rendererType, book)
    : rendererFilterStorageKey(rendererType);
  localStorage[key] = JSON.stringify(config);
}

/** Removes the saved commentary filter configuration for the given scope. */
export function deleteCommentaryFilterConfig(
  rendererType: string,
  book?: string,
): void {
  const key = book
    ? bookFilterStorageKey(rendererType, book)
    : rendererFilterStorageKey(rendererType);
  delete localStorage[key];
}

/** Returns whether a book-specific override exists for the given renderer and book. */
export function hasBookCommentaryFilterConfig(rendererType: string, book: string): boolean {
  return !!book && !!loadCommentaryFilterConfig(rendererType, book);
}

/**
 * Resolves the active commentary filter configuration, preferring a book-specific override
 * when one exists and otherwise falling back to the renderer-wide configuration.
 */
export function getEffectiveCommentaryFilterConfig(
  rendererType: string,
  currentBook?: string,
): {config: CommentaryFilterConfig | undefined; scope: CommentaryFilterScope} {
  if (currentBook) {
    const bookConfig = loadCommentaryFilterConfig(rendererType, currentBook);
    if (bookConfig) {
      return {config: bookConfig, scope: "book"};
    }
  }
  return {config: loadCommentaryFilterConfig(rendererType), scope: "renderer"};
}

const KNOWN_RENDERERS = new Set([
  "Talmud",
  "Yerushalmi",
  "Tanakh",
  "Mishna",
  "MishnehTorah",
  "ShulchanArukh",
  "PenineiHalacha",
  "Liturgy",
]);

/**
 * Returns whether `commentaryType` is applicable to `rendererType` based on its
 * `allowedRenderers` and `blockedRenderers` tags.
 */
export function isCommentaryAllowedForRenderer(
  commentaryType: CommentaryType,
  rendererType: string,
): boolean {
  if (!KNOWN_RENDERERS.has(rendererType)) {
    return true;
  }
  if (
    commentaryType.allowedRenderers
    && !commentaryType.allowedRenderers.includes(rendererType)
  ) {
    return false;
  }
  if (
    commentaryType.blockedRenderers
    && commentaryType.blockedRenderers.includes(rendererType)
  ) {
    return false;
  }
  return true;
}

/** Returns commentary types that can be configured by the user (excluding internal ones). */
export function getConfigurableCommentaryTypes(
  baseTypes: CommentaryType[],
  isHebrew: boolean,
  rendererType?: string,
): CommentaryType[] {
  const showTranslation = showTranslationButtonPreference.get() === "yes";
  return baseTypes.filter(
    type => type.className !== "explanation"
      && (showTranslation || type.className !== "translation")
      && !(isHebrew && type.ignoreInHebrew)
      && (!rendererType || isCommentaryAllowedForRenderer(type, rendererType)),
  );
}

/**
 * Applies a commentary filter configuration to `baseTypes`, returning them in configured
 * priority order with resolved visibility and color labels.
 */
export function applyCommentaryFilterConfig(
  baseTypes: CommentaryType[],
  config: CommentaryFilterConfig | undefined,
): ResolvedCommentaryType[] {
  if (!config) {
    return baseTypes.map(commentaryType => ({
      commentaryType,
      visible: true,
      color: defaultCommentaryColor(commentaryType.className),
      hasCustomColor: false,
    }));
  }

  const byEnglishName = new Map<string, CommentaryType>();
  for (const commentaryType of baseTypes) {
    byEnglishName.set(commentaryType.englishName, commentaryType);
  }

  const resolved: ResolvedCommentaryType[] = [];
  const seenEnglishNames = new Set<string>();

  for (const entry of config.entries) {
    const commentaryType = byEnglishName.get(entry.englishName);
    if (!commentaryType || seenEnglishNames.has(entry.englishName)) continue;
    seenEnglishNames.add(entry.englishName);
    const defaultColor = defaultCommentaryColor(commentaryType.className);
    resolved.push({
      commentaryType,
      visible: entry.visible,
      color: entry.color ?? defaultColor,
      hasCustomColor: entry.color !== undefined,
    });
  }

  const newTypeVisible = config.newCommentaryBehavior !== "hide";
  for (const commentaryType of baseTypes) {
    if (seenEnglishNames.has(commentaryType.englishName)) continue;
    resolved.push({
      commentaryType,
      visible: commentaryType.className === "explanation" ? true : newTypeVisible,
      color: defaultCommentaryColor(commentaryType.className),
      hasCustomColor: false,
    });
  }

  return resolved;
}

/**
 * Resolves `baseTypes` using the active saved configuration for `(rendererType, currentBook)`.
 */
export function resolveCommentaryTypes(
  baseTypes: CommentaryType[],
  rendererType: string,
  currentBook?: string,
): ResolvedCommentaryType[] {
  const allowedBaseTypes = baseTypes.filter(
    type => isCommentaryAllowedForRenderer(type, rendererType),
  );
  const {config} = getEffectiveCommentaryFilterConfig(rendererType, currentBook);
  return applyCommentaryFilterConfig(allowedBaseTypes, config);
}

/**
 * Materializes a full `CommentaryFilterConfig` from an existing config (or defaults) and the
 * current list of configurable commentary types, preserving any saved entries and appending
 * newly discovered commentary types according to `newCommentaryBehavior`.
 */
export function materializeCommentaryFilterConfig(
  configurableTypes: CommentaryType[],
  existingConfig: CommentaryFilterConfig | undefined,
): CommentaryFilterConfig {
  if (!existingConfig) {
    return {
      entries: configurableTypes.map(type => ({
        englishName: type.englishName,
        visible: true,
      })),
      newCommentaryBehavior: "show",
    };
  }

  const byEnglishName = new Map<string, CommentaryType>();
  for (const type of configurableTypes) {
    byEnglishName.set(type.englishName, type);
  }

  const entries: CommentaryFilterEntry[] = [];
  const seen = new Set<string>();
  for (const entry of existingConfig.entries) {
    if (seen.has(entry.englishName)) continue;
    seen.add(entry.englishName);
    entries.push({...entry});
  }

  const newVisible = existingConfig.newCommentaryBehavior !== "hide";
  for (const type of configurableTypes) {
    if (seen.has(type.englishName)) continue;
    seen.add(type.englishName);
    entries.push({
      englishName: type.englishName,
      visible: newVisible,
    });
  }

  return {
    entries,
    newCommentaryBehavior: existingConfig.newCommentaryBehavior,
  };
}
