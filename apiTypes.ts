// eslint-disable-next-line @typescript-eslint/triple-slash-reference,spaced-comment
/// <reference path="sefaria.d.ts" />

import {HighlightColor} from "./js/google_drive/types";

export const REQUIRED_UNRECOGNIZED_VOTES = 3;

export interface Amud {
  id: string;
  sections: Section[];
}

export type CommentaryMap = Record<string, Commentary>;

export interface Commentary {
  comments: ApiComment[];
}

interface Highlightable {
  unhighlighted?: {he: sefaria.TextType, en: sefaria.TextType, rows?: Row[]};
  highlightColors?: Set<HighlightColor>;
}

export interface Section extends Highlightable {
  ref: string;
  he: sefaria.TextType;
  en: sefaria.TextType;
  commentary?: CommentaryMap;
  originalHebrew?: sefaria.TextType;

  hadran?: true;
  steinsaltz_start_of_sugya?: true; // eslint-disable-line camelcase
  startOfSection?: true;
  lastSegmentOfSection?: true;
  defaultMergeWithNext?: true;
  // Set on the first piece produced by a local segmentation-override split
  // (precomputed/segmentation_overrides.ts) — see js/checkReplacedRefs.ts for the related
  // replacedRefs warning. Surfaced in the UI to flag "this text was recently split."
  recentlySplit?: true;
}

export interface Row {
  hebrew?: string;
  english?: string;
  image?: string;
  ref?: string;
}

export interface ApiComment extends Highlightable {
  ref: string;
  he: sefaria.TextType;
  en: sefaria.TextType;
  rows?: Row[];
  sourceRef: string;
  sourceHeRef: string;
  link?: string;
  commentary?: CommentaryMap;
  originalHebrew?: sefaria.TextType;
  originalRefsBeforeRewriting?: string[];
  expandedRefsAfterRewriting?: string[];
  duplicateRefs?: string[];
  isUnique?: boolean;
  canReplaceParent?: boolean;
  didModifyUiWithAiVersion?: boolean;
  aiModifiedHebrew?: boolean;
  aiModifiedEnglish?: boolean;
  // Set when this comment's text comes from an ai_edits.ts entry with status: "pending" — not
  // yet formally approved via /api/rsi-review-decision. Visible to every reader; the RSI key
  // requirement is temporarily disabled so any reader gets the review controls (unrecognized
  // users need 3 votes to formally approve or reject).
  //
  // Carries the *page* identifier (e.g. "Zevachim 2a" — matching ai_edits.ts's page keying)
  // rather than being a plain boolean, because that's the one piece RsiReviewControls.tsx cannot
  // otherwise recover: ApiComment only has this comment's own ref (e.g. "Rashi on Zevachim
  // 2a:1:1"), and parsing a page out of a ref string client-side would be fragile.
  pendingReview?: string;
  // Number of unrecognized-user approval votes recorded so far while status is still "pending".
  pendingApprovalsCount?: number;
  // Number of unrecognized-user rejection votes recorded so far while status is still "pending".
  pendingRejectionsCount?: number;
  // Set on the first piece produced by a local segmentation-override split
  // (precomputed/segmentation_overrides.ts). Surfaced in the UI to flag "this text was recently
  // split."
  recentlySplit?: true;
}

export interface ApiResponse {
  title: string;
  titleHebrew: string;
  id: string;
  sections: Section[];
  // Refs that existed before a local segmentation override (precomputed/segmentation_overrides.ts)
  // split or merged them, and no longer exist on the page. A personal note/highlight saved under
  // one of these refs will no longer be found by the usual ref-keyed lookup — see
  // js/checkReplacedRefs.ts, which surfaces a warning for that case rather than letting it happen
  // silently. Only present when non-empty.
  replacedRefs?: string[];
}

export interface ApiErrorResponse {
  error: string;
  code?: number;
  id?: string;
}

export interface QueryGuess {
  text: string;
  url: string;
}

export interface QueryGuesses {
  guesses: QueryGuess[];
}
