import {zip} from "underscore";
import {Section, ApiComment} from "../apiTypes";
import {applyHighlight} from "./highlight";
import {DriveClient} from "./google_drive/client";
import {toFlatArray} from "../sefariaTextType";
import {HighlightColor, HighlightCommentWithText} from "./google_drive/types";
import {UiPage} from "./Page";

function addPersonalNote(obj: Section | ApiComment, comment: ApiComment) {
  if (!obj.commentary) obj.commentary = {};
  const existing = obj.commentary["Personal Notes"]?.comments ?? [];
  obj.commentary["Personal Notes"] = {comments: [...existing, comment]};
}

function createHighlightSpanHtml(highlight: HighlightCommentWithText): string {
  const highlighted = document.createElement("span-highlight");
  highlighted.className = `highlighted highlighted-${highlight.highlight}`;
  highlighted.textContent = highlight.text;
  if (highlight.id) {
    highlighted.setAttribute("highlight-id", highlight.id);
  }
  return highlighted.outerHTML;
}

function addUnappliedHighlightComment(
  obj: Section | ApiComment,
  ref: string,
  highlight: HighlightCommentWithText,
) {
  const spanHtml = createHighlightSpanHtml(highlight);
  const {isEnglish} = highlight.commentSourceMetadata;
  addPersonalNote(obj, {
    en: isEnglish ? `Could not apply highlight: ${spanHtml}` : "",
    he: isEnglish ? "" : `לא ניתן להחיל הדגשה: ${spanHtml}`,
    ref: "ignore-drive",
    sourceRef: ref,
    sourceHeRef: ref,
    highlightColors: new Set([highlight.highlight]),
  });
}

function setPersonalComments(obj: Section | ApiComment, driveClient: DriveClient) {
  const personalNotes = (() => {
    if ("expandedRefsAfterRewriting" in obj) {
      const comments = [];
      for (const ref of obj.expandedRefsAfterRewriting!) {
        comments.push(...driveClient.commentsForRef(ref)?.comments ?? []);
      }
      if (comments.length === 0) return undefined;
      return {comments};
    }
    return driveClient.commentsForRef(obj.ref);
  })();

  if (personalNotes) {
    if (!obj.commentary) obj.commentary = {};
    obj.commentary["Personal Notes"] = personalNotes;
  } else if (obj.commentary) {
    delete obj.commentary["Personal Notes"];
  }
}

function setHighlights(obj: Section | ApiComment, driveClient: DriveClient) {
  if (obj.unhighlighted) {
    Object.assign(obj, obj.unhighlighted);
    delete obj.unhighlighted;
  }
  delete obj.highlightColors;

  const hasRows = "rows" in obj && obj.rows;
  const unhighlighted: Section["unhighlighted"] = {
    he: obj.he,
    en: obj.en,
    ...(hasRows ? {rows: obj.rows!.map(row => ({...row}))} : {}),
  };

  if ("expandedRefsAfterRewriting" in obj) {
    const highlightColors = new Set<HighlightColor>();
    const newHe: sefaria.TextType = [];
    const newEn: sefaria.TextType = [];
    for (const [ref, he, en] of zip(
      obj.expandedRefsAfterRewriting!,
      toFlatArray(obj.he) as string[],
      toFlatArray(obj.en) as string[])) {
      const synthetic: Section = {he, en, ref};
      setHighlights(synthetic, driveClient);
      newHe.push(synthetic.he as string);
      newEn.push(synthetic.en as string);
      for (const color of (synthetic.highlightColors || [])) {
        highlightColors.add(color);
      }
      for (const comment of synthetic.commentary?.["Personal Notes"]?.comments ?? []) {
        addPersonalNote(obj, comment);
      }
    }
    if (highlightColors.size > 0) {
      obj.he = newHe;
      obj.en = newEn;
      obj.unhighlighted = unhighlighted;
      obj.highlightColors = highlightColors;
    }
  } else if (hasRows) {
    const highlightColors = new Set<HighlightColor>();
    const highlightsByRef = new Map<string, HighlightCommentWithText[]>();
    const appliedHighlights = new Set<HighlightCommentWithText>();
    for (const row of obj.rows!) {
      if (!row.hebrew && !row.english) {
        continue;
      }
      const rowRef = row.ref ?? obj.ref;
      let highlights = highlightsByRef.get(rowRef);
      if (!highlights) {
        highlights = driveClient.highlightsForRef(rowRef);
        highlightsByRef.set(rowRef, highlights);
      }
      for (const highlight of highlights) {
        const property = highlight.commentSourceMetadata.isEnglish ? "english" : "hebrew";
        const text = row[property];
        if (!text) {
          continue;
        }
        const highlighted = applyHighlight(highlight, text);
        if (highlighted) {
          row[property] = highlighted;
          highlightColors.add(highlight.highlight);
          appliedHighlights.add(highlight);
        }
      }
    }
    for (const [rowRef, highlights] of highlightsByRef) {
      for (const highlight of highlights) {
        if (!appliedHighlights.has(highlight)) {
          addUnappliedHighlightComment(obj, rowRef, highlight);
        }
      }
    }
    if (highlightColors.size > 0) {
      obj.unhighlighted = unhighlighted;
      obj.highlightColors = highlightColors;
    }
  } else {
    const highlights = driveClient.highlightsForRef(obj.ref);
    if (highlights.length > 0) {
      const highlightColors = new Set<HighlightColor>();
      for (const highlight of highlights) {
        const property = highlight.commentSourceMetadata.isEnglish ? "en" : "he";
        const highlighted = applyHighlight(highlight, obj[property]);
        if (highlighted) {
          obj[property] = highlighted;
          highlightColors.add(highlight.highlight);
        } else {
          addUnappliedHighlightComment(obj, obj.ref, highlight);
        }
      }
      if (highlightColors.size > 0) {
        obj.unhighlighted = unhighlighted;
        obj.highlightColors = highlightColors;
      }
    }
  }
}

function setAll(obj: Section | ApiComment, driveClient: DriveClient) {
  if (obj.ref === "ignore-drive") {
    return;
  }
  setPersonalComments(obj, driveClient);
  setHighlights(obj, driveClient);

  for (const comment of Object.values(obj?.commentary || {}).flatMap(x => x.comments)) {
    setAll(comment, driveClient);
  }
}

// TODO: tests here would be great
export function addDriveComments(amudim: UiPage[], driveClient: DriveClient | undefined): UiPage[] {
  if (!driveClient) {
    return amudim;
  }

  for (const section of amudim.flatMap(amud => amud.sections)) {
    setAll(section, driveClient);
  }

  return amudim;
}
