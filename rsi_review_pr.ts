import {REQUIRED_UNRECOGNIZED_VOTES} from "./apiTypes";
import {aiEditsPath, Edit} from "./precomputed/ai_edits";
import {jsonStringify} from "./util/json_stringify";

// Opens (or adds to) a PR against ai_edits.ts entries from plain HTTPS calls to the GitHub REST
// API — no git binary, no local checkout, so the server can remain stateless.
const REPO = "ronshapiro/talmud.page";
const BASE_BRANCH = "base";
const BRANCH_PREFIX = "rsi-review/";

export interface ReviewDecisionRequest {
  page: string;
  ref: string;
  decision: "approve" | "reject";
  // Edited replacement text — only meaningful for "approve" (an edit is an approve with
  // overridden text). Undefined means "ship the AI-proposed text as-is."
  hebrew?: string;
  english?: string;
  // Fallback text if the entry is missing from both the batch branch and base branch
  // (e.g. recovering from an accidental reject where the base entry is unavailable).
  fallbackHebrew?: string;
  fallbackEnglish?: string;
  // Only meaningful for "reject" — recorded in the PR comment as the retry signal for a future run.
  reason?: string;
  // This client's own last-known review PR number (see js/RsiReviewControls.tsx), reused if it's
  // still open. Deliberately per-client rather than "any open PR from this flow" — two reviewers
  // batching into the same shared PR could otherwise clash if they disagree on a change, or want
  // to submit their batches independently. Omitted, or no longer open, starts a fresh PR.
  knownPrNumber?: number;
  // Free-text name/email the reviewer entered once (see rsiReviewerIdentityPreference), for
  // PR/commit attribution — this codebase has no login system, so this is self-reported, not
  // verified. The review key only proves "a key-holder," not who.
  reviewerIdentity?: string;
  username?: string;
  // True when the caller presented a valid RSI_REVIEW_KEY (changes are accepted directly with 1
  // vote). False/omitted for unrecognized users, who need REQUIRED_UNRECOGNIZED_VOTES (3) distinct
  // votes to formally approve or reject a translation.
  recognizedReviewer?: boolean;
}

export interface ReviewDecisionResult {
  url: string;
  // Returned so the caller can remember it as its own knownPrNumber for the next decision.
  prNumber: number;
  // Set for unrecognized-user votes to report progress toward formal approval or rejection.
  voteCount?: number;
  requiredVotes?: number;
}

type FetchFn = typeof fetch;

function encodePath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

function normalizeReviewer(reviewer: string): string {
  return reviewer.trim().toLowerCase();
}

function addUniqueReviewer(existingReviewers: string[], reviewer: string): string[] {
  const normalized = normalizeReviewer(reviewer);
  const alreadyPresent = existingReviewers.some(
    existingReviewer => normalizeReviewer(existingReviewer) === normalized,
  );
  return alreadyPresent ? existingReviewers : [...existingReviewers, reviewer];
}

function removeReviewer(existingReviewers: string[], reviewer: string): string[] {
  const normalized = normalizeReviewer(reviewer);
  return existingReviewers.filter(
    existingReviewer => normalizeReviewer(existingReviewer) !== normalized,
  );
}

async function githubRequest<T>(
  fetchImpl: FetchFn, token: string, path: string, init: RequestInit = {},
): Promise<T> {
  const response = await fetchImpl(`https://api.github.com${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
      ...init.headers,
    },
  });
  if (!response.ok) {
    throw new Error(`GitHub API ${path} failed: ${response.status} ${await response.text()}`);
  }
  return response.json() as Promise<T>;
}

interface OpenReviewPr {
  number: number;
  headRef: string;
}

/**
 * Looks up the caller's own previously-opened review PR, if it gave one and it's still open —
 * see ReviewDecisionRequest.knownPrNumber for why this is scoped per-caller instead of "any open
 * PR from this flow."
 */
async function findKnownOpenPr(
  fetchImpl: FetchFn, token: string, knownPrNumber: number | undefined,
): Promise<OpenReviewPr | undefined> {
  if (!knownPrNumber) return undefined;
  type PrEntry = {number: number; state: string; head: {ref: string}};
  const pr = await githubRequest<PrEntry>(
    fetchImpl, token, `/repos/${REPO}/pulls/${knownPrNumber}`);
  if (pr.state !== "open") return undefined;
  return {number: pr.number, headRef: pr.head.ref};
}

/**
 * Approve (optionally with edited text) or reject a single pending ai_edits.ts entry. Approve
 * replaces `status: "pending"` with `approved: username` (and overwrites hebrew/english if given);
 * reject deletes the ref's entry entirely so the next scheduled translation run's staleness check
 * treats it as never-generated and retries from scratch. Batches with the caller's own still-open
 * PR (see ReviewDecisionRequest.knownPrNumber) rather than opening a new one per call.
 */
export async function openReviewDecisionPr(
  request: ReviewDecisionRequest,
  token: string,
  fetchImpl: FetchFn = fetch,
): Promise<ReviewDecisionResult> {
  const {
    page, ref, decision, hebrew, english, fallbackHebrew, fallbackEnglish,
    reason, knownPrNumber, reviewerIdentity, username, recognizedReviewer,
  } = request;
  const path = aiEditsPath(page);
  const encodedPath = encodePath(path);

  const openPr = await findKnownOpenPr(fetchImpl, token, knownPrNumber);
  const branch = openPr?.headRef ?? `${BRANCH_PREFIX}${Date.now()}`;
  // Read from the batch branch itself (not base) when one exists — it may already carry an
  // earlier decision in this same batch, including one touching this exact page's file.
  const readRef = openPr ? branch : BASE_BRANCH;

  const file = await githubRequest<{content: string; sha: string}>(
    fetchImpl, token, `/repos/${REPO}/contents/${encodedPath}?ref=${readRef}`);
  const edits = JSON.parse(
    Buffer.from(file.content, "base64").toString("utf8")) as Record<string, Edit>;

  let existing = edits[ref];
  if (!existing && decision === "approve") {
    if (readRef !== BASE_BRANCH) {
      try {
        const baseFile = await githubRequest<{content: string}>(
          fetchImpl, token, `/repos/${REPO}/contents/${encodedPath}?ref=${BASE_BRANCH}`);
        const baseEdits = JSON.parse(
          Buffer.from(baseFile.content, "base64").toString("utf8")) as Record<string, Edit>;
        existing = baseEdits[ref];
      } catch {
        // Base file doesn't exist or request failed; fall through to browser payload if provided.
      }
    }
    if (!existing) {
      if (fallbackHebrew !== undefined || fallbackEnglish !== undefined) {
        existing = {
          ...(fallbackHebrew !== undefined ? {hebrew: fallbackHebrew} : {}),
          ...(fallbackEnglish !== undefined ? {english: fallbackEnglish} : {}),
        };
      } else if (hebrew !== undefined || english !== undefined) {
        existing = {
          ...(hebrew !== undefined ? {hebrew} : {}),
          ...(english !== undefined ? {english} : {}),
        };
      }
    }
  }

  if (!existing && !edits[ref]) {
    throw new Error(`No ai_edits.ts entry for ${page} ${ref}`);
  }

  const verb = decision === "approve" ? "Approve" : "Reject";
  let commitMessage = `${verb} RSI translation for ${ref}`;
  const reviewerUsername = reviewerIdentity ?? username ?? "unknown";
  let voteCount: number | undefined;
  let requiredVotes: number | undefined;
  if (decision === "approve") {
    const resolvedHebrew = hebrew !== undefined ? hebrew : existing!.hebrew;
    const resolvedEnglish = english !== undefined ? english : existing!.english;
    const updatedEdit: Edit = {};
    if (resolvedHebrew !== undefined) {
      updatedEdit.hebrew = resolvedHebrew;
    }
    if (resolvedEnglish !== undefined) {
      updatedEdit.english = resolvedEnglish;
    }
    if (recognizedReviewer) {
      updatedEdit.approved = reviewerUsername;
    } else {
      const textChanged = (hebrew !== undefined && hebrew !== existing?.hebrew)
        || (english !== undefined && english !== existing?.english);
      const priorApprovals = textChanged ? [] : (existing?.pendingApprovals ?? []);
      const priorRejections = textChanged ? [] : (existing?.pendingRejections ?? []);
      const nextApprovals = addUniqueReviewer(priorApprovals, reviewerUsername);
      const remainingRejections = removeReviewer(priorRejections, reviewerUsername);
      voteCount = nextApprovals.length;
      requiredVotes = REQUIRED_UNRECOGNIZED_VOTES;
      if (nextApprovals.length >= REQUIRED_UNRECOGNIZED_VOTES) {
        updatedEdit.approved = nextApprovals;
      } else {
        updatedEdit.status = "pending";
        updatedEdit.pendingApprovals = nextApprovals;
        if (remainingRejections.length > 0) {
          updatedEdit.pendingRejections = remainingRejections;
        }
      }
      commitMessage = `${verb} RSI translation for ${ref} (${voteCount}/${requiredVotes})`;
    }
    if (existing?.model !== undefined) {
      updatedEdit.model = existing.model;
    }
    edits[ref] = updatedEdit;
  } else if (recognizedReviewer) {
    delete edits[ref];
    if (reason) {
      commitMessage += `: ${reason}`;
    }
  } else {
    const nextRejections = addUniqueReviewer(existing?.pendingRejections ?? [], reviewerUsername);
    const remainingApprovals = removeReviewer(existing?.pendingApprovals ?? [], reviewerUsername);
    voteCount = nextRejections.length;
    requiredVotes = REQUIRED_UNRECOGNIZED_VOTES;
    if (nextRejections.length >= REQUIRED_UNRECOGNIZED_VOTES) {
      delete edits[ref];
    } else {
      const updatedEdit: Edit = {};
      if (existing?.hebrew !== undefined) {
        updatedEdit.hebrew = existing.hebrew;
      }
      if (existing?.english !== undefined) {
        updatedEdit.english = existing.english;
      }
      updatedEdit.status = "pending";
      if (remainingApprovals.length > 0) {
        updatedEdit.pendingApprovals = remainingApprovals;
      }
      updatedEdit.pendingRejections = nextRejections;
      if (existing?.model !== undefined) {
        updatedEdit.model = existing.model;
      }
      edits[ref] = updatedEdit;
    }
    commitMessage = `${verb} RSI translation for ${ref} (${voteCount}/${requiredVotes})`;
    if (reason) {
      commitMessage += `: ${reason}`;
    }
  }

  if (!openPr) {
    const baseRef = await githubRequest<{object: {sha: string}}>(
      fetchImpl, token, `/repos/${REPO}/git/ref/heads/${BASE_BRANCH}`);
    await githubRequest(fetchImpl, token, `/repos/${REPO}/git/refs`, {
      method: "POST",
      body: JSON.stringify({ref: `refs/heads/${branch}`, sha: baseRef.object.sha}),
    });
  }

  await githubRequest(fetchImpl, token, `/repos/${REPO}/contents/${encodedPath}`, {
    method: "PUT",
    body: JSON.stringify({
      message: commitMessage,
      content: Buffer.from(jsonStringify(edits)).toString("base64"),
      sha: file.sha,
      branch,
    }),
  });

  const reviewer = reviewerIdentity ?? username;
  const attribution = reviewer ? ` by ${reviewer}` : "";
  const reasonSuffix = reason ? `: ${reason}` : "";
  const voteProgress = voteCount !== undefined && requiredVotes !== undefined
    ? ` (${voteCount}/${requiredVotes})`
    : "";
  const commentBody = `${verb}${voteProgress} — RSI translation for \`${ref}\`${attribution}${reasonSuffix}`;

  let pullRequestNumber: number;
  let pullRequestUrl: string;

  if (openPr) {
    pullRequestNumber = openPr.number;
    pullRequestUrl = `https://github.com/${REPO}/pull/${openPr.number}`;
  } else {
    type NewPullRequest = {html_url: string; number: number}; // eslint-disable-line camelcase
    const pullRequest = await githubRequest<NewPullRequest>(
      fetchImpl, token, `/repos/${REPO}/pulls`, {
        method: "POST",
        body: JSON.stringify({
          title: "RSI review batch",
          head: branch,
          base: BASE_BRANCH,
        }),
      });
    pullRequestNumber = pullRequest.number;
    pullRequestUrl = pullRequest.html_url;
  }

  await githubRequest(
    fetchImpl, token, `/repos/${REPO}/issues/${pullRequestNumber}/comments`, {
      method: "POST",
      body: JSON.stringify({body: commentBody}),
    });

  return {
    url: pullRequestUrl,
    prNumber: pullRequestNumber,
    ...(voteCount !== undefined ? {voteCount, requiredVotes} : {}),
  };
}
