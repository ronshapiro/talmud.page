import {ApiComment, Commentary, Section} from "../../apiTypes";
import {addDriveComments} from "../addDriveComments";
import {DriveClient} from "../google_drive/client";
import {HighlightCommentWithText} from "../google_drive/types";
import {UiPage} from "../Page";

function amudWithSections(sections: Section[]): UiPage {
  return {
    id: "2a",
    title: "Test 2a",
    titleHebrew: "בדיקה ב.",
    sections,
  } as UiPage;
}

function fakeDriveClient(overrides: Partial<DriveClient> = {}): DriveClient {
  return {
    commentsForRef: () => undefined,
    highlightsForRef: () => [],
    ...overrides,
  } as DriveClient;
}

function makeHighlight(
  overrides: Partial<HighlightCommentWithText> = {},
): HighlightCommentWithText {
  return {
    text: "missing text",
    highlight: "yellow",
    commentSourceMetadata: {
      startPercentage: 0,
      endPercentage: 0.5,
      wordCountStart: 0,
      wordCountEnd: 2,
      isEnglish: true,
    },
    ...overrides,
  };
}

test("applies matching highlight without adding synthetic personal note", () => {
  const page = amudWithSections([{ref: "Test 2a:1", he: "שלום", en: "hello world"}]);
  const client = fakeDriveClient({
    highlightsForRef: ref => (ref === "Test 2a:1" ? [makeHighlight({text: "hello"})] : []),
  });

  addDriveComments([page], client);

  expect(page.sections[0].en).toContain('highlighted-yellow">hello</span-highlight>');
  expect(page.sections[0].commentary?.["Personal Notes"]).toBeUndefined();
});

test("adds a synthetic Personal Notes comment when an English highlight does not apply", () => {
  const page = amudWithSections([{ref: "Test 2a:1", he: "שלום", en: "different text"}]);
  const client = fakeDriveClient({
    highlightsForRef: ref => (ref === "Test 2a:1"
      ? [makeHighlight({text: "<script>alert(1)</script>", highlight: "blue", id: "h-1"})]
      : []),
  });

  addDriveComments([page], client);

  const personalNotes = page.sections[0].commentary?.["Personal Notes"]?.comments;
  expect(personalNotes).toHaveLength(1);
  expect(personalNotes![0]).toMatchObject({
    ref: "ignore-drive",
    sourceRef: "Test 2a:1",
    sourceHeRef: "Test 2a:1",
    he: "",
  });
  expect(personalNotes![0].highlightColors).toEqual(new Set(["blue"]));
  expect(personalNotes![0].en).toContain("Could not apply highlight:");
  expect(personalNotes![0].en).toContain('class="highlighted highlighted-blue"');
  expect(personalNotes![0].en).toContain('highlight-id="h-1"');
  expect(personalNotes![0].en).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  expect(personalNotes![0].en).not.toContain("<script>");
});

test("adds a synthetic Hebrew Personal Notes comment when a Hebrew highlight does not apply", () => {
  const page = amudWithSections([{ref: "Test 2a:1", he: "טקסט אחר", en: "other"}]);
  const client = fakeDriveClient({
    highlightsForRef: ref => (ref === "Test 2a:1"
      ? [makeHighlight({
        text: "טקסט חסר",
        highlight: "green",
        commentSourceMetadata: {
          startPercentage: 0,
          endPercentage: 0.5,
          wordCountStart: 0,
          wordCountEnd: 2,
          isEnglish: false,
        },
      })]
      : []),
  });

  addDriveComments([page], client);

  const personalNotes = page.sections[0].commentary?.["Personal Notes"]?.comments;
  expect(personalNotes).toHaveLength(1);
  expect(personalNotes![0].en).toBe("");
  expect(personalNotes![0].he).toContain("לא ניתן להחיל הדגשה:");
  expect(personalNotes![0].he).toContain('class="highlighted highlighted-green">טקסט חסר</span-highlight>');
  expect(personalNotes![0].highlightColors).toEqual(new Set(["green"]));
});

test("preserves existing Personal Notes without mutating client cache and is idempotent", () => {
  const existingNote: ApiComment = {
    ref: "Test 2a:1-personal0",
    sourceRef: "Test 2a:1",
    sourceHeRef: "Test 2a:1",
    en: "existing note",
    he: "",
  };
  const cachedCommentary: Commentary = {comments: [existingNote]};
  const page = amudWithSections([{ref: "Test 2a:1", he: "שלום", en: "different text"}]);
  const client = fakeDriveClient({
    commentsForRef: ref => (ref === "Test 2a:1" ? cachedCommentary : undefined),
    highlightsForRef: ref => (ref === "Test 2a:1" ? [makeHighlight({text: "missing"})] : []),
  });

  addDriveComments([page], client);
  addDriveComments([page], client);

  expect(cachedCommentary.comments).toEqual([existingNote]);
  const personalNotes = page.sections[0].commentary?.["Personal Notes"]?.comments;
  expect(personalNotes).toHaveLength(2);
  expect(personalNotes![0]).toBe(existingNote);
  expect(personalNotes![1].en).toContain("missing");
});

test("handles rows: no synthetic comment if highlight applies to one row, adds one if none match", () => {
  const matchingComment: ApiComment = {
    ref: "Rashi on Test 2a:1:1",
    sourceRef: "Rashi on Test 2a:1:1",
    sourceHeRef: "רש\"י",
    he: "",
    en: "",
    rows: [
      {english: "first row"},
      {english: "second row has target"},
    ],
  };
  const unappliedComment: ApiComment = {
    ref: "Rashi on Test 2a:1:2",
    sourceRef: "Rashi on Test 2a:1:2",
    sourceHeRef: "רש\"י",
    he: "",
    en: "",
    rows: [
      {english: "first row"},
      {english: "second row"},
    ],
  };
  const page = amudWithSections([{
    ref: "Test 2a:1",
    he: "שלום",
    en: "hello",
    commentary: {Rashi: {comments: [matchingComment, unappliedComment]}},
  }]);
  const client = fakeDriveClient({
    highlightsForRef: ref => {
      if (ref === "Rashi on Test 2a:1:1") return [makeHighlight({text: "target"})];
      if (ref === "Rashi on Test 2a:1:2") return [makeHighlight({text: "not present"})];
      return [];
    },
  });

  addDriveComments([page], client);

  expect(matchingComment.commentary?.["Personal Notes"]).toBeUndefined();
  expect(matchingComment.rows![1].english).toContain('highlighted-yellow">target</span-highlight>');
  const unappliedNotes = unappliedComment.commentary?.["Personal Notes"]?.comments;
  expect(unappliedNotes).toHaveLength(1);
  expect(unappliedNotes![0].en).toContain("not present");
});

test("propagates unapplied highlight synthetic comment for expandedRefsAfterRewriting", () => {
  const expandedComment: ApiComment = {
    ref: "Rashi on Test 2a:1",
    sourceRef: "Rashi on Test 2a:1",
    sourceHeRef: "רש\"י",
    he: ["א", "ב"],
    en: ["first", "second"],
    expandedRefsAfterRewriting: ["Rashi on Test 2a:1:1", "Rashi on Test 2a:1:2"],
  };
  const page = amudWithSections([{
    ref: "Test 2a:1",
    he: "שלום",
    en: "hello",
    commentary: {Rashi: {comments: [expandedComment]}},
  }]);
  const client = fakeDriveClient({
    highlightsForRef: ref => (ref === "Rashi on Test 2a:1:2" ? [makeHighlight({text: "missing"})] : []),
  });

  addDriveComments([page], client);

  const personalNotes = expandedComment.commentary?.["Personal Notes"]?.comments;
  expect(personalNotes).toHaveLength(1);
  expect(personalNotes![0].sourceRef).toBe("Rashi on Test 2a:1:2");
  expect(personalNotes![0].en).toContain("missing");
});
