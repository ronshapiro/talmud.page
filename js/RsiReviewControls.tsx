import * as React from "react";
import {ApiComment, REQUIRED_UNRECOGNIZED_VOTES} from "../apiTypes";
import {flatten} from "../sefariaTextType";
import {useHtmlRef} from "./hooks";
import Modal from "./Modal";
import {
  AUTO_DISMISS_DELAY_MILLISECONDS,
  resetOfflineRsiRetriesForTesting,
  submitRsiDecision,
} from "./offlineRsiEdits";
import {rsiReviewerIdentityPreference} from "./settings";

const {useState} = React;

export {
  AUTO_DISMISS_DELAY_MILLISECONDS,
  resetOfflineRsiRetriesForTesting as resetSnackbarDismissTimerForTesting,
};

type ModalState =
  | {kind: "identity"; onIdentity: (identity: string) => void}
  | {kind: "reject"; identity: string};

function getUnhighlightedText(comment: ApiComment, property: "he" | "en"): string | undefined {
  const text = comment.unhighlighted ? comment.unhighlighted[property] : comment[property];
  return flatten(text) || undefined;
}

/**
 * Approve/edit/reject controls for a single pending AI-generated comment (comment.pendingReview
 * set). Rendered inline in IndividualComment for every reader (the RSI review key requirement is
 * temporarily disabled to expand access).
 */
export function RsiReviewControls({comment}: {comment: ApiComment}): React.ReactElement | null {
  const unhighlightedHebrew = getUnhighlightedText(comment, "he");
  const unhighlightedEnglish = getUnhighlightedText(comment, "en");

  const [editing, setEditing] = useState(false);
  const [hebrew, setHebrew] = useState(unhighlightedHebrew ?? "");
  const [english, setEnglish] = useState(unhighlightedEnglish ?? "");
  const [modal, setModal] = useState<ModalState | null>(null);
  const identityInputRef = useHtmlRef<HTMLInputElement>();
  const reasonRef = useHtmlRef<HTMLTextAreaElement>();

  const page = comment.pendingReview;
  if (!page) return null;

  // Runs `onIdentity` with the reviewer's self-reported name/email, prompting for it via a modal
  // the first time (then remembered in localStorage) — every action needs one, so this is the
  // single gate all three buttons go through rather than duplicating the prompt-then-proceed
  // logic per button.
  const withIdentity = (onIdentity: (identity: string) => void): void => {
    const existing = rsiReviewerIdentityPreference.get();
    if (existing) {
      onIdentity(existing);
      return;
    }
    setModal({kind: "identity", onIdentity});
  };

  if (editing) {
    return (
      <div className="rsi-review-controls rsi-review-editing">
        <textarea
          dir="rtl"
          value={hebrew}
          onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => setHebrew(e.target.value)} />
        <textarea
          dir="ltr"
          value={english}
          onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => setEnglish(e.target.value)} />
        <div className="rsi-review-editing-actions">
          <button
            type="button"
            className="rsi-review-button rsi-review-submit-edit"
            onClick={() => withIdentity(identity => {
              setEditing(false);
              submitRsiDecision({
                page,
                ref: comment.ref,
                decision: "approve",
                reviewerIdentity: identity,
                hebrew,
                english,
                fallbackHebrew: unhighlightedHebrew,
                fallbackEnglish: unhighlightedEnglish,
              });
            })}>
            Submit edit
          </button>
          <button
            type="button"
            className="rsi-review-button rsi-review-cancel"
            onClick={() => setEditing(false)}>
            Cancel
          </button>
        </div>
      </div>
    );
  }

  const approveLabel = comment.pendingApprovalsCount
    ? `Approve (${comment.pendingApprovalsCount}/${REQUIRED_UNRECOGNIZED_VOTES})`
    : "Approve";
  const rejectLabel = comment.pendingRejectionsCount
    ? `Reject (${comment.pendingRejectionsCount}/${REQUIRED_UNRECOGNIZED_VOTES})`
    : "Reject";

  return (
    <div className="rsi-review-controls">
      <button
        type="button"
        className="rsi-review-button rsi-review-approve"
        onClick={() => withIdentity(
          identity => submitRsiDecision({
            page,
            ref: comment.ref,
            decision: "approve",
            reviewerIdentity: identity,
            fallbackHebrew: unhighlightedHebrew,
            fallbackEnglish: unhighlightedEnglish,
          }))}>
        {approveLabel}
      </button>
      <button
        type="button"
        className="rsi-review-button rsi-review-edit"
        onClick={() => {
          setHebrew(unhighlightedHebrew ?? "");
          setEnglish(unhighlightedEnglish ?? "");
          setEditing(true);
        }}>
        Edit
      </button>
      <button
        type="button"
        className="rsi-review-button rsi-review-reject"
        onClick={() => withIdentity(identity => setModal({kind: "reject", identity}))}>
        {rejectLabel}
      </button>
      {modal?.kind === "identity" && (
        <Modal
          content={(
            <div>
              <p>Your name or email, so your changes can be attributed:</p>
              <input ref={identityInputRef} type="text" className="mdl-textfield__input" />
            </div>
          )}
          cancelText="Cancel"
          cancelTextHebrew="בטל"
          onCancel={() => setModal(null)}
          acceptText="Save"
          acceptTextHebrew="שמור"
          onAccept={() => {
            const identity = identityInputRef.current?.value.trim();
            if (!identity) return;
            rsiReviewerIdentityPreference.set(identity);
            const {onIdentity} = modal;
            setModal(null);
            onIdentity(identity);
          }} />
      )}
      {modal?.kind === "reject" && (
        <Modal
          content={(
            <div>
              <p>Reason (optional):</p>
              <textarea ref={reasonRef} className="mdl-textfield__input" />
            </div>
          )}
          cancelText="Cancel"
          cancelTextHebrew="בטל"
          onCancel={() => setModal(null)}
          acceptText="Reject"
          acceptTextHebrew="דחה"
          onAccept={() => {
            const reason = reasonRef.current?.value.trim() || undefined;
            const {identity} = modal;
            setModal(null);
            submitRsiDecision({
              page,
              ref: comment.ref,
              decision: "reject",
              reviewerIdentity: identity,
              reason,
            });
          }} />
      )}
    </div>
  );
}
