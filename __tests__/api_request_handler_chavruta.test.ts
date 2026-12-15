/* eslint-disable import/first */
jest.mock("../fetch.ts", () => {
  return {fetch: "unused"};
});
jest.mock("../source_formatting/html_sanitization_node.ts", () => {
  // eslint-disable-next-line global-require,@typescript-eslint/no-var-requires
  const {sanitizeHtml} = require("../source_formatting/html_sanitization_web");
  return {sanitizeHtml};
});

import {ApiRequestHandler} from "../api_request_handler";
import {FakeRequestMaker, TEST_DATA_ROOT} from "../request_makers";
import {NoopLogger} from "../logger";

jest.setTimeout(20_000);

describe("TalmudApiRequestHandler Chavruta integration", () => {
  const handler = new ApiRequestHandler(new FakeRequestMaker(TEST_DATA_ROOT), new NoopLogger());

  test("attaches Chavruta commentary, nested footnotes, and perek intro on Berakhot 2a", async () => {
    const response = await handler.handleRequest("Berakhot", "2a");
    const firstSection = response.sections[0];
    expect(firstSection.ref).toBe("Berakhot 2a:1");

    const chavruta = firstSection.commentary?.Chavruta;
    expect(chavruta).toBeDefined();
    expect(chavruta!.comments).toHaveLength(1);
    const chavrutaComment = chavruta!.comments[0];
    expect(chavrutaComment.ref).toBe("Chavruta on Berakhot 2a:1");
    expect(chavrutaComment.sourceHeRef).toBe("חברותא");
    expect(Array.isArray(chavrutaComment.he)).toBe(true);
    const joinedHebrew = (chavrutaComment.he as string[]).join(" ");
    expect(joinedHebrew).toContain("מאימתי קורין");
    expect(joinedHebrew).toContain("את שמע בערבית");
    expect(chavrutaComment.commentary?.Footnotes?.comments.length).toBeGreaterThan(0);

    const chavrutaIntro = firstSection.commentary?.["Chavruta Intro"];
    expect(chavrutaIntro).toBeDefined();
    expect(chavrutaIntro!.comments).toHaveLength(1);
    expect(chavrutaIntro!.comments[0].sourceHeRef).toContain("הקדמה");
    expect(chavrutaIntro!.comments[0].commentary?.Footnotes?.comments).toHaveLength(1);
  });

  test("does not attach Chavruta to hadran segments", async () => {
    const response = await handler.handleRequest("Eruvin", "105a");
    const hadranSection = response.sections.find(section => section.hadran);
    expect(hadranSection).toBeDefined();
    expect(hadranSection!.commentary?.Chavruta).toBeUndefined();
  });

  test("does not attach Chavruta to non-Talmud texts", async () => {
    const response = await handler.handleRequest("Genesis", "43");
    for (const section of response.sections) {
      expect(section.commentary?.Chavruta).toBeUndefined();
      expect(section.commentary?.["Chavruta Intro"]).toBeUndefined();
    }
  });
});
