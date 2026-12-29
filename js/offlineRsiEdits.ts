import {v4 as uuid} from "uuid";
import {extractErrorMessage, postWithRetry} from "./post";
import {getRsiReviewKey} from "./rsiReviewKey";
import {
  isSiteLanguageHebrew,
  rsiReviewPrNumberPreference,
} from "./settings";
import {Button, snackbars} from "./snackbar";

export type RsiDecision = "approve" | "reject";

export interface RsiDecisionInput {
  page: string;
  ref: string;
  decision: RsiDecision;
  reviewerIdentity: string;
  hebrew?: string;
  english?: string;
  fallbackHebrew?: string;
  fallbackEnglish?: string;
  reason?: string;
}

export interface PendingOfflineRsiDecision extends RsiDecisionInput {
  id: string;
}

interface DecisionResponse {
  url?: string;
  prNumber?: number;
  voteCount?: number;
  requiredVotes?: number;
}

export const AUTO_DISMISS_DELAY_MILLISECONDS = 10000;
export const OFFLINE_RSI_DECISIONS_STORAGE_KEY = "pendingOfflineRsiReviewDecisions";

let autoDismissTimeout: ReturnType<typeof setTimeout> | undefined;
let activeSnackbarToken = 0;

function clearAutoDismissTimerAndIncrement(): number {
  if (autoDismissTimeout !== undefined) {
    clearTimeout(autoDismissTimeout);
    autoDismissTimeout = undefined;
  }
  activeSnackbarToken += 1;
  return activeSnackbarToken;
}

function dismissButtonText(): string {
  return isSiteLanguageHebrew() ? "סגור" : "Dismiss";
}

function showSnackbarWithAutoDismiss(
  updateAction: (dismissButton: Button) => void,
): void {
  const expectedToken = clearAutoDismissTimerAndIncrement();

  const dismissButton: Button = {
    text: dismissButtonText(),
    onClick: () => {
      if (activeSnackbarToken === expectedToken) {
        clearAutoDismissTimerAndIncrement();
      }
      snackbars.reportedIssueSent.hide();
    },
  };

  updateAction(dismissButton);

  autoDismissTimeout = setTimeout(() => {
    if (activeSnackbarToken === expectedToken) {
      clearAutoDismissTimerAndIncrement();
      snackbars.reportedIssueSent.hide();
    }
  }, AUTO_DISMISS_DELAY_MILLISECONDS);
}

export function getPendingOfflineRsiDecisions(): PendingOfflineRsiDecision[] {
  try {
    const rawValue = localStorage.getItem(OFFLINE_RSI_DECISIONS_STORAGE_KEY);
    if (!rawValue) {
      return [];
    }
    const parsedValue = JSON.parse(rawValue);
    return Array.isArray(parsedValue) ? parsedValue : [];
  } catch (error) {
    console.error("Failed to parse pending offline RSI decisions from localStorage:", error);
    return [];
  }
}

function writePendingOfflineRsiDecisions(decisions: PendingOfflineRsiDecision[]): void {
  try {
    if (decisions.length > 0) {
      localStorage.setItem(OFFLINE_RSI_DECISIONS_STORAGE_KEY, JSON.stringify(decisions));
    } else {
      localStorage.removeItem(OFFLINE_RSI_DECISIONS_STORAGE_KEY);
    }
  } catch (error) {
    console.error("Failed to persist pending offline RSI decisions to localStorage:", error);
  }
}

function enqueueDecision(decisionData: RsiDecisionInput): PendingOfflineRsiDecision {
  const pendingDecisions = getPendingOfflineRsiDecisions();
  const completeDecision: PendingOfflineRsiDecision = {
    ...decisionData,
    id: uuid(),
  };
  pendingDecisions.push(completeDecision);
  writePendingOfflineRsiDecisions(pendingDecisions);
  return completeDecision;
}

function dequeueDecision(decisionIdentifier: string): void {
  const remainingDecisions = getPendingOfflineRsiDecisions().filter(
    (pendingDecision) => pendingDecision.id !== decisionIdentifier,
  );
  writePendingOfflineRsiDecisions(remainingDecisions);
}

function isNonRetryableRsiError(error: unknown): boolean {
  const status = (error as Record<string, unknown> | undefined)?.status;
  return status === 400 || status === 403;
}

function isOffline(): boolean {
  return navigator.onLine === false;
}

let isFlushingQueue = false;
let flushGeneration = 0;

async function sendSingleDecision(
  pendingDecision: PendingOfflineRsiDecision,
  reviewKey: string | undefined,
  currentGeneration: number,
): Promise<boolean> {
  const {id, ...decisionFields} = pendingDecision;
  const {decision, ref} = decisionFields;
  const label = decision === "approve" ? "Approved" : "Rejected";
  const knownPrNumberString = rsiReviewPrNumberPreference.get();
  const knownPrNumber = knownPrNumberString ? Number(knownPrNumberString) : undefined;

  let isDismissed = false;
  const expectedToken = clearAutoDismissTimerAndIncrement();
  const dismissButton: Button = {
    text: dismissButtonText(),
    onClick: () => {
      isDismissed = true;
      if (activeSnackbarToken === expectedToken) {
        clearAutoDismissTimerAndIncrement();
      }
      snackbars.reportedIssueSent.hide();
    },
  };

  const initialMessage = `Submitting ${decision} for ${ref}…`;
  snackbars.reportedIssueSent.show(initialMessage, [dismissButton]);

  try {
    const response = await postWithRetry("/api/rsi-review-decision", {
      ...decisionFields,
      ...(reviewKey ? {key: reviewKey} : {}),
      knownPrNumber,
    }, {
      onError: (errorText) => {
        if (isDismissed || activeSnackbarToken !== expectedToken) {
          return;
        }
        const messageWithPreviousError = errorText
          ? `${initialMessage}<br>${errorText}`
          : initialMessage;
        snackbars.reportedIssueSent.update(messageWithPreviousError, [dismissButton]);
      },
      shouldRetry: (errorResponse) => !isNonRetryableRsiError(errorResponse),
    }) as DecisionResponse;

    if (currentGeneration !== flushGeneration) {
      return false;
    }

    dequeueDecision(id);

    if (response?.prNumber !== undefined) {
      rsiReviewPrNumberPreference.set(String(response.prNumber));
    }

    if (!isDismissed && activeSnackbarToken === expectedToken) {
      const link = response?.url
        ? ` — <a href="${response.url}" target="_blank">view PR</a>`
        : "";
      const isPartialVote = response?.voteCount !== undefined
        && response?.requiredVotes !== undefined
        && response.voteCount < response.requiredVotes;
      const voteAction = decision === "approve" ? "approval" : "rejection";
      const successText = isPartialVote
        ? `Recorded ${voteAction} (${response.voteCount}/${response.requiredVotes}) for ${ref}${link}`
        : `${label} ${ref}${link}`;
      showSnackbarWithAutoDismiss(dismissButtonForSuccess => {
        snackbars.reportedIssueSent.update(
          successText,
          [dismissButtonForSuccess],
        );
      });
    }
    return true;
  } catch (error) {
    if (currentGeneration !== flushGeneration) {
      return false;
    }

    console.error(error);
    const nonRetryable = isNonRetryableRsiError(error);
    if (nonRetryable) {
      dequeueDecision(id);
    }

    if (!isDismissed && activeSnackbarToken === expectedToken) {
      const errorText = extractErrorMessage(error);
      const messageWithPreviousError = errorText
        ? `${initialMessage}<br>${errorText}`
        : initialMessage;
      showSnackbarWithAutoDismiss(dismissButtonForFailure => {
        snackbars.reportedIssueSent.update(
          messageWithPreviousError,
          [dismissButtonForFailure],
        );
      });
    }

    return nonRetryable;
  }
}

export async function flushPendingOfflineRsiDecisions(): Promise<void> {
  if (isFlushingQueue || isOffline()) {
    return;
  }
  if (getPendingOfflineRsiDecisions().length === 0) {
    return;
  }

  const currentGeneration = flushGeneration;
  isFlushingQueue = true;

  try {
    while (currentGeneration === flushGeneration) {
      if (isOffline()) {
        break;
      }

      const pendingDecisions = getPendingOfflineRsiDecisions();
      if (pendingDecisions.length === 0) {
        break;
      }

      const reviewKey = getRsiReviewKey();

      // Sequentially flush queued decisions so knownPrNumber chains into subsequent requests
      // eslint-disable-next-line no-await-in-loop
      const shouldContinue = await sendSingleDecision(
        pendingDecisions[0],
        reviewKey,
        currentGeneration,
      );
      if (!shouldContinue) {
        break;
      }
    }
  } finally {
    if (currentGeneration === flushGeneration) {
      isFlushingQueue = false;
    }
  }
}

let onlineEventListener: (() => void) | undefined;

export function initializeOfflineRsiRetries(): void {
  if (typeof window === "undefined" || onlineEventListener) {
    return;
  }
  onlineEventListener = () => {
    flushPendingOfflineRsiDecisions();
  };
  window.addEventListener("online", onlineEventListener);
  if (!isOffline()) {
    flushPendingOfflineRsiDecisions();
  }
}

export function submitRsiDecision(decisionData: RsiDecisionInput): Promise<void> {
  initializeOfflineRsiRetries();
  enqueueDecision(decisionData);

  if (isOffline()) {
    showSnackbarWithAutoDismiss(dismissButton => {
      snackbars.reportedIssueSent.show(
        `Saved ${decisionData.decision} for ${decisionData.ref} offline — will submit when back online`,
        [dismissButton],
      );
    });
    return Promise.resolve();
  }

  if (isFlushingQueue) {
    const expectedToken = clearAutoDismissTimerAndIncrement();
    const dismissButton: Button = {
      text: dismissButtonText(),
      onClick: () => {
        if (activeSnackbarToken === expectedToken) {
          clearAutoDismissTimerAndIncrement();
        }
        snackbars.reportedIssueSent.hide();
      },
    };
    snackbars.reportedIssueSent.show(
      `Queued ${decisionData.decision} for ${decisionData.ref}…`,
      [dismissButton],
    );
    return Promise.resolve();
  }

  return flushPendingOfflineRsiDecisions();
}

export function resetOfflineRsiRetriesForTesting(): void {
  if (onlineEventListener && typeof window !== "undefined") {
    window.removeEventListener("online", onlineEventListener);
    onlineEventListener = undefined;
  }
  flushGeneration += 1;
  isFlushingQueue = false;
  clearAutoDismissTimerAndIncrement();
}
