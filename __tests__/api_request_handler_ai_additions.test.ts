/* eslint-disable import/first */
jest.mock("../fetch.ts", () => ({fetch: "unused"}));
jest.mock("../source_formatting/html_sanitization_node.ts", () => {
  // eslint-disable-next-line global-require,@typescript-eslint/no-var-requires
  const {sanitizeHtml} = require("../source_formatting/html_sanitization_web");
  return {sanitizeHtml};
});

import * as fs from "fs";
import {AbstractApiRequestHandler, Comment, InternalSegment} from "../api_request_handler";
import {FakeRequestMaker, TEST_DATA_ROOT} from "../request_makers";
import {NoopLogger} from "../logger";
import {aiEditsPath, writeAiEdit} from "../precomputed/ai_edits";

const TEST_PAGE = "__Test_Ai_Page__ 2a";

class TestHandler extends AbstractApiRequestHandler {
  makeId() { return "test-id"; }
  makeTitleHebrew() { return "test-title-he"; }
  override pageRef() { return TEST_PAGE; }
  book(): any {
    return {
      bookNameForRef: () => "Test",
      rewriteSectionRef: (x: string) => x,
    };
  }
}

function createHandler(): TestHandler {
  return new TestHandler("TestBook", "2a", new FakeRequestMaker(TEST_DATA_ROOT), new NoopLogger());
}

afterEach(() => {
  fs.rmSync(aiEditsPath(TEST_PAGE), {force: true});
  fs.rmSync("precomputed/ai_additions/__Test_Ai_Page__", {force: true, recursive: true});
});

test("pending RSI comment gets Model subcomment from Edit.model", () => {
  const commentRef = "Rashi on __Test_Ai_Page__ 2a:1:1";
  writeAiEdit(TEST_PAGE, commentRef, {
    hebrew: "עברית חדשה",
    english: "new english",
    status: "pending",
    model: "claude-sonnet-5",
  });

  const handler = createHandler();
  const segment = new InternalSegment({
    hebrew: "עברית מקורית של קטע",
    english: "original segment english",
    ref: `${TEST_PAGE}:1`,
  });
  const rashi = new Comment(
    "Rashi",
    "עברית מקורית",
    "",
    commentRef,
    commentRef,
    'רש"י',
  );
  segment.commentary.addComment(rashi);

  (handler as any).addAiAdditions([segment]);

  const json = segment.toJson();
  const rashiComment = json.commentary!.Rashi.comments[0];
  expect(rashiComment).toBeDefined();

  const aiVersion = rashiComment.commentary!.Versions.comments[0];
  expect(aiVersion).toBeDefined();
  expect(aiVersion.sourceRef).toBe("AI Edit");
  expect(aiVersion.pendingReview).toBe(TEST_PAGE);

  const modelCommentary = aiVersion.commentary?.Model;
  expect(modelCommentary).toBeDefined();
  expect(modelCommentary!.comments).toHaveLength(1);
  expect(modelCommentary!.comments[0]).toEqual({
    ref: `${commentRef}-model`,
    he: "claude-sonnet-5",
    en: "claude-sonnet-5",
    sourceRef: "Model",
    sourceHeRef: "מודל",
  });
});

test("pending RSI comment falls back to AI when Edit.model is absent", () => {
  const commentRef = "Rashi on __Test_Ai_Page__ 2a:1:1";
  writeAiEdit(TEST_PAGE, commentRef, {
    hebrew: "עברית חדשה",
    english: "new english",
    status: "pending",
  });

  const handler = createHandler();
  const segment = new InternalSegment({
    hebrew: "עברית",
    english: "english",
    ref: `${TEST_PAGE}:1`,
  });
  const rashi = new Comment(
    "Rashi",
    "עברית מקורית",
    "",
    commentRef,
    commentRef,
    'רש"י',
  );
  segment.commentary.addComment(rashi);

  (handler as any).addAiAdditions([segment]);

  const json = segment.toJson();
  const aiVersion = json.commentary!.Rashi.comments[0].commentary!.Versions.comments[0];
  expect(aiVersion.commentary?.Model.comments[0].en).toBe("AI");
});

test("non-pending AI comment does not get a Model subcomment", () => {
  const commentRef = "Rashi on __Test_Ai_Page__ 2a:1:1";
  writeAiEdit(TEST_PAGE, commentRef, {
    hebrew: "עברית חדשה",
    english: "new english",
    // status is not pending (approved/shipped)
    model: "claude-sonnet-5",
  });

  const handler = createHandler();
  const segment = new InternalSegment({
    hebrew: "עברית",
    english: "english",
    ref: `${TEST_PAGE}:1`,
  });
  const rashi = new Comment(
    "Rashi",
    "עברית מקורית",
    "",
    commentRef,
    commentRef,
    'רש"י',
  );
  segment.commentary.addComment(rashi);

  (handler as any).addAiAdditions([segment]);

  const json = segment.toJson();
  const aiVersion = json.commentary!.Rashi.comments[0].commentary!.Versions.comments[0];
  expect(aiVersion.pendingReview).toBeUndefined();
  expect(aiVersion.commentary?.Model).toBeUndefined();
});

test("pending segment-level addition gets Model subcomment", () => {
  const segmentRef = `${TEST_PAGE}:1`;
  writeAiEdit(TEST_PAGE, segmentRef, {
    hebrew: "עברית חדשה לקטע",
    english: "new segment english",
    status: "pending",
    model: "claude-haiku-4-5",
  });

  const handler = createHandler();
  const segment = new InternalSegment({
    hebrew: "עברית",
    english: "english",
    ref: segmentRef,
  });

  (handler as any).addAiAdditions([segment]);

  const json = segment.toJson();
  const aiVersion = json.commentary!.Versions.comments[0];
  expect(aiVersion).toBeDefined();
  expect(aiVersion.pendingReview).toBe(TEST_PAGE);
  expect(aiVersion.commentary?.Model.comments[0]).toEqual({
    ref: `${segmentRef}-model`,
    he: "claude-haiku-4-5",
    en: "claude-haiku-4-5",
    sourceRef: "Model",
    sourceHeRef: "מודל",
  });
});

test("approved AI comment with approved username does not get pendingReview or Model subcomment", () => {
  const commentRef = "Rashi on __Test_Ai_Page__ 2a:1:1";
  writeAiEdit(TEST_PAGE, commentRef, {
    hebrew: "עברית מאושרת",
    english: "approved english",
    approved: "reviewer_username",
    model: "claude-sonnet-5",
  });

  const handler = createHandler();
  const segment = new InternalSegment({
    hebrew: "עברית",
    english: "english",
    ref: `${TEST_PAGE}:1`,
  });
  const rashi = new Comment(
    "Rashi",
    "עברית מקורית",
    "",
    commentRef,
    commentRef,
    'רש"י',
  );
  segment.commentary.addComment(rashi);

  (handler as any).addAiAdditions([segment]);

  const json = segment.toJson();
  const aiVersion = json.commentary!.Rashi.comments[0].commentary!.Versions.comments[0];
  expect(aiVersion.pendingReview).toBeUndefined();
  expect(aiVersion.commentary?.Model).toBeUndefined();
});

test("pending AI comment with pendingApprovals and pendingRejections exposes vote counts", () => {
  const commentRef = "Rashi on __Test_Ai_Page__ 2a:1:1";
  writeAiEdit(TEST_PAGE, commentRef, {
    hebrew: "עברית חדשה",
    english: "new english",
    status: "pending",
    pendingApprovals: ["alice@example.com", "bob@example.com"],
    pendingRejections: ["charlie@example.com"],
    model: "claude-sonnet-5",
  });

  const handler = createHandler();
  const segment = new InternalSegment({
    hebrew: "עברית",
    english: "english",
    ref: `${TEST_PAGE}:1`,
  });
  const rashi = new Comment(
    "Rashi",
    "עברית מקורית",
    "",
    commentRef,
    commentRef,
    'רש"י',
  );
  segment.commentary.addComment(rashi);

  (handler as any).addAiAdditions([segment]);

  const json = segment.toJson();
  const aiVersion = json.commentary!.Rashi.comments[0].commentary!.Versions.comments[0];
  expect(aiVersion.pendingReview).toBe(TEST_PAGE);
  expect(aiVersion.pendingApprovalsCount).toBe(2);
  expect(aiVersion.pendingRejectionsCount).toBe(1);
  expect(aiVersion.commentary?.Model).toBeDefined();
});

test("approved AI comment with multiple approvers does not get pendingReview or Model subcomment", () => {
  const commentRef = "Rashi on __Test_Ai_Page__ 2a:1:1";
  writeAiEdit(TEST_PAGE, commentRef, {
    hebrew: "עברית מאושרת",
    english: "approved english",
    approved: ["alice@example.com", "bob@example.com", "charlie@example.com"],
    model: "claude-sonnet-5",
  });

  const handler = createHandler();
  const segment = new InternalSegment({
    hebrew: "עברית",
    english: "english",
    ref: `${TEST_PAGE}:1`,
  });
  const rashi = new Comment(
    "Rashi",
    "עברית מקורית",
    "",
    commentRef,
    commentRef,
    'רש"י',
  );
  segment.commentary.addComment(rashi);

  (handler as any).addAiAdditions([segment]);

  const json = segment.toJson();
  const aiVersion = json.commentary!.Rashi.comments[0].commentary!.Versions.comments[0];
  expect(aiVersion.pendingReview).toBeUndefined();
  expect(aiVersion.pendingApprovalsCount).toBeUndefined();
  expect(aiVersion.commentary?.Model).toBeUndefined();
});

test("AI comment with abbreviation expansion and explanation retains canReplaceParent true", () => {
  const commentRef = "Rashi on __Test_Ai_Page__ 2a:1:1";
  const sourceHebrew = 'מתני\' כ"א תקיעות מפרש להו בפ\' החליל';
  const punctuatedHebrew = '<strong class="dibur-hamatchil"><abbr title="מתניתין">מתני\'</abbr></strong> - '
    + '<abbr title="עשרים ואחת">כ"א</abbr> תקיעות, <span class="explanation">הגמרא</span> '
    + 'מפרש להו <abbr title="בפרק">בפ\'</abbr> החליל:';

  writeAiEdit(TEST_PAGE, commentRef, {
    hebrew: punctuatedHebrew,
    english: "The Mishnah explains",
    status: "pending",
  });

  const handler = createHandler();
  const segment = new InternalSegment({
    hebrew: "עברית של קטע",
    english: "segment english",
    ref: `${TEST_PAGE}:1`,
  });
  const rashi = new Comment(
    "Rashi",
    sourceHebrew,
    "",
    commentRef,
    commentRef,
    'רש"י',
  );
  segment.commentary.addComment(rashi);

  (handler as any).addAiAdditions([segment]);

  const json = segment.toJson();
  const aiVersion = json.commentary!.Rashi.comments[0].commentary!.Versions.comments[0];
  expect(aiVersion.canReplaceParent).toBe(true);
});
