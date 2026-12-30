import * as fs from "fs";
import {Amud, ApiComment} from "../apiTypes";
import {Book, books} from "../books";
import {cachedOutputFilePath} from "../cached_outputs";
import {readUtf8} from "../files";
import {listNeedsHumanRecords} from "../precomputed/rsi_state/generation_record";
import {buildPageSkeleton, PageSkeleton} from "../precomputed/rsi_state/page_skeleton";
import {splitOnBookName} from "../refs";
import {toFlatArray} from "../sefariaTextType";
import {findBaseSegment, getCommentRefs} from "./context_fetch";
import {renderPrompt} from "./prompt_template";
import {CandidateScope, TaskCandidate} from "./rsi_task_types";

export const COMMENTATORS = ["Rashi", "Tosafot"] as const;
export type Commentator = typeof COMMENTATORS[number];

export interface CommentaryCandidate extends TaskCandidate {
  commentator: Commentator;
  hebrewSource: string;
  sefariaEnglish?: string;
}

export interface CandidateListOptions {
  startPage?: string;
  commentators?: readonly Commentator[];
}

export interface AllBooksCandidateListOptions {
  startBook?: string;
  startPage?: string;
  commentators?: readonly Commentator[];
}

function parseAmud(amud: string): {daf: number; side: string} {
  const match = /^(\d+)([ab]?)$/.exec(amud.trim());
  if (!match) return {daf: 0, side: "a"};
  return {
    daf: parseInt(match[1], 10),
    side: match[2] || "a",
  };
}

export function compareAmudim(left: string, right: string): number {
  const parsedLeft = parseAmud(left);
  const parsedRight = parseAmud(right);
  if (parsedLeft.daf !== parsedRight.daf) return parsedLeft.daf - parsedRight.daf;
  return parsedLeft.side.localeCompare(parsedRight.side);
}

export function filterSectionsFromStartPage(
  sections: Iterable<string>,
  startPage: string,
): string[] {
  const allSections = Array.from(sections);
  const normalized = /^\d+$/.test(startPage.trim())
    ? `${startPage.trim()}a`
    : startPage.trim();
  const directIndex = allSections.indexOf(normalized);
  if (directIndex !== -1) {
    return allSections.slice(directIndex);
  }
  const comparisonIndex = allSections.findIndex(
    section => compareAmudim(section, normalized) >= 0,
  );
  if (comparisonIndex !== -1) {
    return allSections.slice(comparisonIndex);
  }
  return [];
}

function flattenText(text: ApiComment["he"] | ApiComment["en"]): string {
  return toFlatArray(text).join(" ");
}

export function listCommentaryCandidatesForBook(
  book: Book,
  options?: CandidateListOptions,
): CommentaryCandidate[] {
  const candidates: CommentaryCandidate[] = [];
  const commentators = options?.commentators ?? COMMENTATORS;
  const sections = options?.startPage
    ? filterSectionsFromStartPage(book.sections, options.startPage)
    : Array.from(book.sections);

  for (const section of sections) {
    const filePath = cachedOutputFilePath(book, section);
    if (!fs.existsSync(filePath)) continue;
    const amud = JSON.parse(readUtf8(filePath)) as Amud;
    const page = `${book.canonicalName} ${section}`;
    for (const segment of amud.sections) {
      for (const commentator of commentators) {
        const comments = segment.commentary?.[commentator]?.comments ?? [];
        for (const comment of comments) {
          const hebrewSource = flattenText(comment.he);
          if (!hebrewSource.trim()) continue;
          const sefariaEnglish = flattenText(comment.en).trim() || undefined;
          candidates.push({
            page,
            book: book.canonicalName,
            section,
            ref: comment.ref,
            commentator,
            hebrewSource,
            ...(sefariaEnglish ? {sefariaEnglish} : {}),
          });
        }
      }
    }
  }
  return candidates;
}

export function listCommentaryCandidatesForAllBooks(
  options?: AllBooksCandidateListOptions,
): CommentaryCandidate[] {
  const allCandidates: CommentaryCandidate[] = [];
  const allBooksList = Array.from(books.allBooks);
  let started = !options?.startBook;

  for (const book of allBooksList) {
    if (!started) {
      if (book.canonicalName === options?.startBook) {
        started = true;
      } else {
        continue;
      }
    }
    const isFirstBook = book.canonicalName === options?.startBook;
    const startPageForBook = isFirstBook ? options?.startPage : undefined;
    allCandidates.push(...listCommentaryCandidatesForBook(book, {
      startPage: startPageForBook,
      commentators: options?.commentators,
    }));
  }
  return allCandidates;
}

/**
 * Lists Rashi/Tosafot candidates matching a generic CLI/scheduler CandidateScope.
 */
export function listCommentaryCandidates(
  scope: CandidateScope,
  commentators: readonly Commentator[] = COMMENTATORS,
): CommentaryCandidate[] {
  let candidates: CommentaryCandidate[];
  if (!scope.bookName || scope.bookName === "all") {
    candidates = listCommentaryCandidatesForAllBooks({
      startBook: scope.startBook,
      startPage: scope.startPage,
      commentators,
    });
  } else {
    const book = books.byCanonicalName[scope.bookName];
    if (!book) {
      throw new Error(`Unknown book: "${scope.bookName}"`);
    }
    candidates = listCommentaryCandidatesForBook(book, {
      startPage: scope.startPage,
      commentators,
    });
  }
  if (scope.talmudOnly) {
    candidates = candidates.filter(
      candidate => books.byCanonicalName[candidate.book]?.isTalmud(),
    );
  }
  if (scope.section) {
    candidates = candidates.filter(candidate => candidate.section.startsWith(scope.section!));
  }
  return candidates;
}

/**
 * Reconstructs Rashi/Tosafot candidates from generation records flagged with `needsHumanAttention`.
 */
export function listNeedsHumanCommentaryCandidates(
  taskType: string,
  scope: CandidateScope,
  attemptedRefs: Set<string>,
): CommentaryCandidate[] {
  const candidates: CommentaryCandidate[] = [];
  for (const item of listNeedsHumanRecords(taskType)) {
    if (attemptedRefs.has(item.ref)) continue;
    const [parsedBook, section] = splitOnBookName(item.page);
    const book = books.byCanonicalName[parsedBook];
    if (!book) continue;
    if (scope.talmudOnly && !book.isTalmud()) continue;
    if (scope.bookName && scope.bookName !== "all" && book.canonicalName !== scope.bookName) {
      continue;
    }
    if (scope.section && !section.startsWith(scope.section)) continue;
    const commentator: Commentator = item.ref.startsWith("Tosafot on ") ? "Tosafot" : "Rashi";
    candidates.push({
      page: item.page,
      book: book.canonicalName,
      section,
      ref: item.ref,
      commentator,
      hebrewSource: item.record.sourceText,
    });
  }
  return candidates;
}

/**
 * Builds the page skeleton for a candidate or throws loudly if the book is unknown or uncached.
 */
export function buildPageSkeletonOrThrow(candidate: TaskCandidate): PageSkeleton {
  const book = books.byCanonicalName[candidate.book] as Book | undefined;
  if (!book) {
    throw new Error(`Unknown book "${candidate.book}" for candidate ${candidate.ref}`);
  }
  const skeleton = buildPageSkeleton(book, candidate.section);
  if (!skeleton) {
    throw new Error(`${candidate.page} is not cached (needed to build its page skeleton)`);
  }
  return skeleton;
}

/**
 * Renders the shared target commentary block (attached Gemara segment, nested commentaries,
 * commentator, source Hebrew, and optional image note).
 */
export function renderTargetComment(
  candidate: CommentaryCandidate,
  hebrewSource: string,
  imageNote: string | undefined,
): string {
  const segment = findBaseSegment(candidate.ref);
  const nestedCommentaries = Object.entries(getCommentRefs(candidate.ref).commentary)
    .map(([name, refs]) => `${name}: ${refs.join(", ")}`);
  return renderPrompt("target_comment.md", {
    segmentLine: segment && `Attached Gemara segment (${segment.ref}): ${segment.he}`,
    segmentEnglishLine: segment?.en && `Existing English of that segment: ${segment.en}`,
    nestedLine: nestedCommentaries.length > 0
      ? `Commentary on this comment: ${nestedCommentaries.join("; ")}`
      : undefined,
    commentRef: candidate.ref,
    commentator: candidate.commentator,
    hebrewSource,
    imageNote,
  });
}
