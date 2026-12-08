/* eslint-disable import/first */
jest.mock("../fetch.ts", () => ({fetch: "unused"}));
jest.mock("../source_formatting/html_sanitization_node.ts", () => {
  // eslint-disable-next-line global-require,@typescript-eslint/no-var-requires
  const {sanitizeHtml} = require("../source_formatting/html_sanitization_web");
  return {sanitizeHtml};
});

import {ApiRequestHandler} from "../api_request_handler";
import {books, YerushalmiMasechet} from "../books";
import {NoopLogger} from "../logger";
import {RequestMaker} from "../request_makers";

class InMemoryRequestMaker extends RequestMaker {
  steinsaltzCallCount = 0;

  constructor(
    private readonly texts: Record<string, sefaria.TextResponse>,
    private readonly links: Record<string, sefaria.TextLink[]>,
    private readonly bulkTexts: Record<string, {he: sefaria.TextType; en: sefaria.TextType}>,
    private readonly alternateTexts: Record<string, sefaria.TextResponse> = {},
  ) {
    super();
  }

  makeRequest<T>(endpoint: string): Promise<T> {
    if (endpoint.startsWith("/texts/")) {
      const ref = endpoint.slice("/texts/".length, endpoint.indexOf("?"));
      const isWilliamDavidson = (
        endpoint.includes("vhe=William Davidson Edition - Hebrew")
        && endpoint.includes("ven=William Davidson Edition - English")
      );
      const response = isWilliamDavidson
        ? (this.alternateTexts[ref] ?? this.texts[ref])
        : this.texts[ref];
      if (!response) {
        return Promise.reject(new Error(`Missing mock text for ${ref}`));
      }
      return Promise.resolve(JSON.parse(JSON.stringify(response)));
    }
    if (endpoint.startsWith("/links/")) {
      const ref = endpoint.slice("/links/".length, endpoint.indexOf("?"));
      return Promise.resolve(JSON.parse(JSON.stringify(this.links[ref] ?? [])));
    }
    if (endpoint.startsWith("/bulktext/")) {
      const refsPart = endpoint.slice("/bulktext/".length, endpoint.indexOf("?"));
      const refs = refsPart.split("|");
      const response: sefaria.BulkTextResponse = {};
      for (const ref of refs) {
        const value = this.bulkTexts[ref];
        if (value) {
          response[ref] = {ref, he: value.he, en: value.en};
        }
      }
      return Promise.resolve(JSON.parse(JSON.stringify(response)));
    }
    return Promise.reject(new Error(`Unexpected endpoint: ${endpoint}`));
  }

  makeSteinsaltzRequest(): Promise<any> {
    this.steinsaltzCallCount += 1;
    return Promise.reject(new Error("Steinsaltz API should not be called for Yerushalmi"));
  }
}

function makeCommentaryLink(
  commentaryName: string,
  ref: string,
  anchorRef: string,
): sefaria.TextLink {
  return {
    ref,
    sourceRef: ref,
    sourceHeRef: ref,
    anchorRef,
    anchorRefExpanded: [anchorRef],
    category: "Commentary",
    collectiveTitle: {en: commentaryName, he: commentaryName},
    type: "commentary",
    versionTitle: "",
  };
}

describe("Shekalim API request handling", () => {
  test("defines refRewriting for every Shekalim amud from 2a to 22b", () => {
    const shekalim = books.byCanonicalName.Shekalim as YerushalmiMasechet;
    expect(shekalim).toBeInstanceOf(YerushalmiMasechet);
    for (const section of shekalim.sections) {
      expect(shekalim.rewriteSectionRef(section)).toBeTruthy();
    }
  });

  test("handles a standard single-halakhah Shekalim page and skips Steinsaltz In-Depth", async () => {
    const requestMaker = new InMemoryRequestMaker(
      {
        "Jerusalem Talmud Shekalim 1.1.1-5": {
          ref: "Jerusalem Talmud Shekalim 1:1:1-5",
          he: ["משנה א", "הלכה ב", "קטע ג", "קטע ד", "קטע ה"],
          text: ["Mishnah 1", "Halakhah 2", "Seg 3", "Seg 4", "Seg 5"],
          isSpanning: false,
        },
      },
      {
        "Jerusalem Talmud Shekalim 1.1.1-5": [
          makeCommentaryLink(
            "Korban HaEdah",
            "Korban HaEdah on Jerusalem Talmud Shekalim 1:1:1:1",
            "Jerusalem Talmud Shekalim 1:1:1",
          ),
        ],
      },
      {
        "Korban HaEdah on Jerusalem Talmud Shekalim 1:1:1:1": {
          he: "פירוש קרבן העדה",
          en: "",
        },
      },
      {
        "Jerusalem Talmud Shekalim 1.1.1-5": {
          ref: "Jerusalem Talmud Shekalim 1:1:1-5",
          he: ["מתני׳ א", "גמ׳ ב", "גמ׳ ג", "גמ׳ ד", "גמ׳ ה"],
          text: ["WDE Mishnah 1", "WDE Gemara 2", "WDE 3", "WDE 4", "WDE 5"],
          isSpanning: false,
        },
      },
    );

    const handler = new ApiRequestHandler(requestMaker, new NoopLogger());
    const response = await handler.handleRequest("Shekalim", "2a");

    expect(requestMaker.steinsaltzCallCount).toBe(0);
    expect(response.title).toBe("Shekalim 2a");
    expect(response.sections.map(section => section.ref)).toEqual([
      "Jerusalem Talmud Shekalim 1:1:1",
      "Jerusalem Talmud Shekalim 1:1:2",
      "Jerusalem Talmud Shekalim 1:1:3",
      "Jerusalem Talmud Shekalim 1:1:4",
      "Jerusalem Talmud Shekalim 1:1:5",
    ]);
    expect(response.sections[0].commentary?.["Korban HaEdah"]?.comments).toHaveLength(1);
    const versionComments = response.sections[0].commentary?.Versions?.comments ?? [];
    expect(versionComments).toHaveLength(1);
    expect(versionComments[0].sourceRef).toBe("William Davidson");
    expect(versionComments[0].sourceHeRef).toBe("קורן - שטיינזלץ");
    expect(versionComments[0].he).toBe("מתני׳ א");
    expect(versionComments[0].en).toBe("WDE Mishnah 1");
    expect(versionComments[0].isUnique).toBeUndefined();
  });

  test("preserves single-segment Yerushalmi spanningRefs without appending :1", async () => {
    const requestMaker = new InMemoryRequestMaker(
      {
        "Jerusalem Talmud Shekalim 1.2.5-4.1": {
          ref: "Jerusalem Talmud Shekalim 1:2:5-4:1",
          he: [["א"], ["ב", "ג"], ["ד"]] as unknown as sefaria.TextType,
          text: [["a"], ["b", "c"], ["d"]] as unknown as sefaria.TextType,
          isSpanning: true,
          spanningRefs: [
            "Jerusalem Talmud Shekalim 1:2:5",
            "Jerusalem Talmud Shekalim 1:3",
            "Jerusalem Talmud Shekalim 1:4:1",
          ],
        },
      },
      {
        "Jerusalem Talmud Shekalim 1.2.5-4.1": [
          makeCommentaryLink(
            "Penei Moshe",
            "Penei Moshe on Jerusalem Talmud Shekalim 1:2:5:1",
            "Jerusalem Talmud Shekalim 1:2:5",
          ),
          makeCommentaryLink(
            "Penei Moshe",
            "Penei Moshe on Jerusalem Talmud Shekalim 1:4:1:1",
            "Jerusalem Talmud Shekalim 1:4:1",
          ),
        ],
      },
      {
        "Penei Moshe on Jerusalem Talmud Shekalim 1:2:5:1": {he: "פני משה א", en: ""},
        "Penei Moshe on Jerusalem Talmud Shekalim 1:4:1:1": {he: "פני משה ב", en: ""},
      },
    );

    const handler = new ApiRequestHandler(requestMaker, new NoopLogger());
    const response = await handler.handleRequest("Shekalim", "3b");

    expect(response.sections.map(section => section.ref)).toEqual([
      "Jerusalem Talmud Shekalim 1:2:5",
      "Jerusalem Talmud Shekalim 1:3:1",
      "Jerusalem Talmud Shekalim 1:3:2",
      "Jerusalem Talmud Shekalim 1:4:1",
    ]);
    expect(response.sections[0].commentary?.["Penei Moshe"]?.comments).toHaveLength(1);
    expect(response.sections[3].commentary?.["Penei Moshe"]?.comments).toHaveLength(1);
  });

  test("maps 3D cross-chapter spanning responses with multiple halakhot per chapter", async () => {
    const requestMaker = new InMemoryRequestMaker(
      {
        "Jerusalem Talmud Shekalim 4.4.9-5.1.3": {
          ref: "Jerusalem Talmud Shekalim 4:4:9-5:1:3",
          he: [
            [["א", "ב"], ["ג", "ד"]],
            [["ה", "ו", "ז"]],
          ] as unknown as sefaria.TextType,
          text: [
            [["a", "b"], ["c", "d"]],
            [["e", "f", "g"]],
          ] as unknown as sefaria.TextType,
          isSpanning: true,
          spanningRefs: [
            "Jerusalem Talmud Shekalim 4:4:9-10",
            "Jerusalem Talmud Shekalim 4:5",
            "Jerusalem Talmud Shekalim 5:1:1-3",
          ],
        },
      },
      {
        "Jerusalem Talmud Shekalim 4.4.9-5.1.3": [
          makeCommentaryLink(
            "Korban HaEdah",
            "Korban HaEdah on Jerusalem Talmud Shekalim 4:5:1:1",
            "Jerusalem Talmud Shekalim 4:5:1",
          ),
          makeCommentaryLink(
            "Korban HaEdah",
            "Korban HaEdah on Jerusalem Talmud Shekalim 5:1:3:1",
            "Jerusalem Talmud Shekalim 5:1:3",
          ),
        ],
      },
      {
        "Korban HaEdah on Jerusalem Talmud Shekalim 4:5:1:1": {he: "פירוש ד:ה", en: ""},
        "Korban HaEdah on Jerusalem Talmud Shekalim 5:1:3:1": {he: "פירוש ה:א", en: ""},
      },
    );

    const handler = new ApiRequestHandler(requestMaker, new NoopLogger());
    const response = await handler.handleRequest("Shekalim", "13a");

    expect(response.sections.map(section => section.ref)).toEqual([
      "Jerusalem Talmud Shekalim 4:4:9",
      "Jerusalem Talmud Shekalim 4:4:10",
      "Jerusalem Talmud Shekalim 4:5:1",
      "Jerusalem Talmud Shekalim 4:5:2",
      "Jerusalem Talmud Shekalim 5:1:1",
      "Jerusalem Talmud Shekalim 5:1:2",
      "Jerusalem Talmud Shekalim 5:1:3",
    ]);
    expect(response.sections[2].commentary?.["Korban HaEdah"]?.comments).toHaveLength(1);
    expect(response.sections[6].commentary?.["Korban HaEdah"]?.comments).toHaveLength(1);
  });

  test("handles single-segment Shekalim 22b without appending :1 and appends Hadran", async () => {
    const requestMaker = new InMemoryRequestMaker(
      {
        "Jerusalem Talmud Shekalim 8.4.4": {
          ref: "Jerusalem Talmud Shekalim 8:4:4",
          he: "הא שקלים קדשו",
          text: "Did sheqalim become holy?",
          isSpanning: false,
        },
      },
      {
        "Jerusalem Talmud Shekalim 8.4.4": [
          makeCommentaryLink(
            "Korban HaEdah",
            "Korban HaEdah on Jerusalem Talmud Shekalim 8:4:4:1",
            "Jerusalem Talmud Shekalim 8:4:4",
          ),
        ],
      },
      {
        "Korban HaEdah on Jerusalem Talmud Shekalim 8:4:4:1": {he: "פירוש אחרון", en: ""},
        "Jerusalem Talmud Shekalim 8:4:1": {he: "משנה ח:ד", en: "Mishnah 8:4"},
      },
    );

    const handler = new ApiRequestHandler(requestMaker, new NoopLogger());
    const response = await handler.handleRequest("Shekalim", "22b");

    expect(response.sections[0].ref).toBe("Jerusalem Talmud Shekalim 8:4:4");
    expect(response.sections[0].commentary?.["Korban HaEdah"]?.comments).toHaveLength(1);
    expect(response.sections[0].commentary?.["Referenced Mishna"]?.comments[0].ref)
      .toBe("Jerusalem Talmud Shekalim 8:4:1");
    expect(response.sections[1].ref).toBe("Hadran 1");
  });
});
