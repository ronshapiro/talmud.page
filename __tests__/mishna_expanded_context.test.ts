/* eslint-disable import/first */
jest.mock("../fetch.ts", () => ({fetch: "unused"}));
jest.mock("../source_formatting/html_sanitization_node.ts", () => {
  // eslint-disable-next-line global-require,@typescript-eslint/no-var-requires
  const {sanitizeHtml} = require("../source_formatting/html_sanitization_web");
  return {sanitizeHtml};
});

import {ApiRequestHandler} from "../api_request_handler";
import {NoopLogger} from "../logger";
import {RequestMaker} from "../request_makers";

class InMemoryRequestMaker extends RequestMaker {
  readonly requestedBulkRefs: string[] = [];

  constructor(
    private readonly texts: Record<string, sefaria.TextResponse>,
    private readonly links: Record<string, sefaria.TextLink[]>,
    private readonly bulkTexts: Record<string, {he: sefaria.TextType; en: sefaria.TextType}>,
  ) {
    super();
  }

  makeRequest<T>(endpoint: string): Promise<T> {
    if (endpoint.startsWith("/texts/")) {
      const ref = endpoint.slice("/texts/".length, endpoint.indexOf("?"));
      const response = this.texts[ref];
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
        this.requestedBulkRefs.push(ref);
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
    return Promise.reject(new Error("unused in unit tests"));
  }
}

function makeMishnaLink(
  bookName: string,
  ref: string,
  anchorRef: string,
  type = "",
): sefaria.TextLink {
  return {
    ref,
    sourceRef: ref,
    sourceHeRef: `משנה ${ref}`,
    anchorRef,
    anchorRefExpanded: [anchorRef],
    category: "Mishnah",
    collectiveTitle: {en: bookName, he: bookName},
    type,
    versionTitle: "",
  };
}

function makeChapterText(prefix: string, count: number): {he: string[]; en: string[]} {
  const he: string[] = [];
  const en: string[] = [];
  for (let i = 1; i <= count; i++) {
    he.push(`${prefix} עברית ${i}`);
    en.push(`${prefix} english ${i}`);
  }
  return {he, en};
}

describe("Mishnah full-chapter expanded context", () => {
  test("single mishna comment gets full chapter in Expanded Context", async () => {
    const requestMaker = new InMemoryRequestMaker(
      {
        "Berakhot 2a": {
          ref: "Berakhot 2a",
          he: ["קטע ראשון"],
          text: ["first segment"],
        },
      },
      {
        "Berakhot 2a": [
          makeMishnaLink("Mishnah Berakhot", "Mishnah Berakhot 1:4", "Berakhot 2a:1"),
        ],
      },
      {
        "Mishnah Berakhot 1": makeChapterText("ברכות א", 5),
      },
    );

    const handler = new ApiRequestHandler(requestMaker, new NoopLogger());
    const response = await handler.handleRequest("Berakhot", "2a");

    expect(requestMaker.requestedBulkRefs).toContain("Mishnah Berakhot 1");
    expect(requestMaker.requestedBulkRefs).not.toContain("Mishnah Berakhot 1:4");

    const mishnaComments = response.sections[0].commentary!.Mishnah.comments;
    expect(mishnaComments).toHaveLength(1);
    const comment = mishnaComments[0];
    expect(comment.ref).toBe("Mishnah Berakhot 1:4");
    expect(comment.he).toEqual(["ברכות א עברית 4"]);
    expect(comment.en).toEqual(["ברכות א english 4"]);
    expect(comment.expandedRefsAfterRewriting).toEqual(["Mishnah Berakhot 1:4"]);
    expect(comment.link).toBe("/Mishnah Berakhot/1");

    const expandedContext = comment.commentary!["Expanded Context"].comments;
    expect(expandedContext).toHaveLength(1);
    expect(expandedContext[0]).toMatchObject({
      ref: "Mishnah Berakhot 1",
      he: makeChapterText("ברכות א", 5).he,
      en: makeChapterText("ברכות א", 5).en,
      originalRefsBeforeRewriting: ["Mishnah Berakhot 1:4"],
      expandedRefsAfterRewriting: [
        "Mishnah Berakhot 1:1",
        "Mishnah Berakhot 1:2",
        "Mishnah Berakhot 1:3",
        "Mishnah Berakhot 1:4",
        "Mishnah Berakhot 1:5",
      ],
      link: "/Mishnah Berakhot/1",
    });
  });

  test("range mishna comment highlights all referenced mishnayot in Expanded Context", async () => {
    const requestMaker = new InMemoryRequestMaker(
      {
        "Berakhot 2a": {
          ref: "Berakhot 2a",
          he: ["קטע ראשון"],
          text: ["first segment"],
        },
      },
      {
        "Berakhot 2a": [
          makeMishnaLink("Mishnah Tamid", "Mishnah Tamid 1:1-2", "Berakhot 2a:1"),
        ],
      },
      {
        "Mishnah Tamid 1": makeChapterText("תמיד א", 4),
      },
    );

    const handler = new ApiRequestHandler(requestMaker, new NoopLogger());
    const response = await handler.handleRequest("Berakhot", "2a");

    const comment = response.sections[0].commentary!.Mishnah.comments[0];
    expect(comment.ref).toBe("Mishnah Tamid 1:1-2");
    expect(comment.he).toEqual(["תמיד א עברית 1", "תמיד א עברית 2"]);
    expect(comment.en).toEqual(["תמיד א english 1", "תמיד א english 2"]);
    expect(comment.expandedRefsAfterRewriting).toEqual(["Mishnah Tamid 1:1", "Mishnah Tamid 1:2"]);

    const expanded = comment.commentary!["Expanded Context"].comments[0];
    expect(expanded.ref).toBe("Mishnah Tamid 1");
    expect(expanded.originalRefsBeforeRewriting).toEqual([
      "Mishnah Tamid 1:1",
      "Mishnah Tamid 1:2",
    ]);
    expect(expanded.expandedRefsAfterRewriting).toEqual([
      "Mishnah Tamid 1:1",
      "Mishnah Tamid 1:2",
      "Mishnah Tamid 1:3",
      "Mishnah Tamid 1:4",
    ]);
  });

  test("two mishna links in the same chapter on the same segment are both preserved", async () => {
    const requestMaker = new InMemoryRequestMaker(
      {
        "Berakhot 2a": {
          ref: "Berakhot 2a",
          he: ["קטע ראשון"],
          text: ["first segment"],
        },
      },
      {
        "Berakhot 2a": [
          makeMishnaLink("Mishnah Berakhot", "Mishnah Berakhot 1:2", "Berakhot 2a:1"),
          makeMishnaLink("Mishnah Berakhot", "Mishnah Berakhot 1:4", "Berakhot 2a:1"),
        ],
      },
      {
        "Mishnah Berakhot 1": makeChapterText("ברכות א", 5),
      },
    );

    const handler = new ApiRequestHandler(requestMaker, new NoopLogger());
    const response = await handler.handleRequest("Berakhot", "2a");

    expect(requestMaker.requestedBulkRefs.filter(ref => ref === "Mishnah Berakhot 1"))
      .toHaveLength(1);

    const mishnaComments = response.sections[0].commentary!.Mishnah.comments;
    expect(mishnaComments.map(comment => comment.ref)).toEqual([
      "Mishnah Berakhot 1:2",
      "Mishnah Berakhot 1:4",
    ]);
    expect(mishnaComments[0].commentary!["Expanded Context"].comments[0].originalRefsBeforeRewriting)
      .toEqual(["Mishnah Berakhot 1:2"]);
    expect(mishnaComments[1].commentary!["Expanded Context"].comments[0].originalRefsBeforeRewriting)
      .toEqual(["Mishnah Berakhot 1:4"]);
  });

  test("whole-chapter mishna link sets per-mishna refs without redundant Expanded Context", async () => {
    const requestMaker = new InMemoryRequestMaker(
      {
        "Berakhot 2a": {
          ref: "Berakhot 2a",
          he: ["קטע ראשון"],
          text: ["first segment"],
        },
      },
      {
        "Berakhot 2a": [
          makeMishnaLink("Pirkei Avot", "Pirkei Avot 3:6", "Berakhot 2a:1"),
          makeMishnaLink("Mishnah Negaim", "Mishnah Negaim 14", "Berakhot 2a:1"),
        ],
      },
      {
        "Pirkei Avot 3": makeChapterText("אבות ג", 18),
        "Mishnah Negaim 14": makeChapterText("נגעים יד", 13),
      },
    );

    const handler = new ApiRequestHandler(requestMaker, new NoopLogger());
    const response = await handler.handleRequest("Berakhot", "2a");

    const mishnaComments = response.sections[0].commentary!.Mishnah.comments;
    expect(mishnaComments).toHaveLength(2);

    const pirkeiAvot = mishnaComments.find(comment => comment.ref === "Pirkei Avot 3:6")!;
    expect(pirkeiAvot.commentary!["Expanded Context"].comments[0].ref).toBe("Pirkei Avot 3");
    expect(pirkeiAvot.commentary!["Expanded Context"].comments[0].expandedRefsAfterRewriting)
      .toHaveLength(18);

    const negaim = mishnaComments.find(comment => comment.ref === "Mishnah Negaim 14")!;
    expect(negaim.expandedRefsAfterRewriting).toHaveLength(13);
    expect(negaim.expandedRefsAfterRewriting![12]).toBe("Mishnah Negaim 14:13");
    expect(negaim.commentary?.["Expanded Context"]).toBeUndefined();
  });
});

describe("Referenced Mishna (משנה המלאה) nested links and Expanded Context", () => {
  test("multi-segment Referenced Mishna attaches nested links and direct Expanded Context", async () => {
    // Bava Kamma 55a:8 has a precomputed mishna reference to Bava Kamma 54b:6-7.
    const segmentsHe = Array.from({length: 8}, (_, i) => `גמרא ${i + 1}`);
    const segmentsEn = Array.from({length: 8}, (_, i) => `gemara ${i + 1}`);

    const requestMaker = new InMemoryRequestMaker(
      {
        "Bava Kamma 55a": {
          ref: "Bava Kamma 55a",
          he: segmentsHe,
          text: segmentsEn,
        },
      },
      {
        "Bava Kamma 55a": [],
        "Bava Kamma 54b:6-7": [
          makeMishnaLink(
            "Mishnah Bava Kamma",
            "Mishnah Bava Kamma 5:7",
            "Bava Kamma 54b:6",
            "mishnah in talmud",
          ),
          makeMishnaLink(
            "Mishnah Shabbat",
            "Mishnah Shabbat 13:1",
            "Bava Kamma 54b:7",
            "mesorat hashas",
          ),
          {
            ref: "Rashi on Bava Kamma 54b:7:1",
            sourceRef: "Rashi on Bava Kamma 54b:7:1",
            sourceHeRef: 'רש"י על בבא קמא נד ב:ז:א',
            anchorRef: "Bava Kamma 54b:7",
            anchorRefExpanded: ["Bava Kamma 54b:7"],
            category: "Commentary",
            collectiveTitle: {en: "Rashi", he: 'רש"י'},
            type: "commentary",
            versionTitle: "",
          },
        ],
      },
      {
        "Bava Kamma 54b:6-7": {
          he: ["מתני׳ חלק א", "חלק ב"],
          en: ["mishna part 1", "part 2"],
        },
        "Mishnah Bava Kamma 5": makeChapterText("בבא קמא ה", 7),
        "Mishnah Shabbat 13": makeChapterText("שבת יג", 7),
        "Rashi on Bava Kamma 54b:7:1": {
          he: "פירוש רש\"י",
          en: "",
        },
      },
    );

    const handler = new ApiRequestHandler(requestMaker, new NoopLogger());
    const response = await handler.handleRequest("Bava Kamma", "55a");

    const segment8 = response.sections.find(section => section.ref === "Bava Kamma 55a:8")!;
    const referencedMishna = segment8.commentary!["Referenced Mishna"].comments[0];
    expect(referencedMishna.ref).toBe("Bava Kamma 54b:6-7");

    // Direct Expanded Context on Referenced Mishna comes only from the `mishnah in talmud` link.
    const directExpanded = referencedMishna.commentary!["Expanded Context"].comments;
    expect(directExpanded).toHaveLength(1);
    expect(directExpanded[0]).toMatchObject({
      ref: "Mishnah Bava Kamma 5",
      he: makeChapterText("בבא קמא ה", 7).he,
      en: makeChapterText("בבא קמא ה", 7).en,
      originalRefsBeforeRewriting: ["Mishnah Bava Kamma 5:7"],
      expandedRefsAfterRewriting: [
        "Mishnah Bava Kamma 5:1",
        "Mishnah Bava Kamma 5:2",
        "Mishnah Bava Kamma 5:3",
        "Mishnah Bava Kamma 5:4",
        "Mishnah Bava Kamma 5:5",
        "Mishnah Bava Kamma 5:6",
        "Mishnah Bava Kamma 5:7",
      ],
      link: "/Mishnah Bava Kamma/5",
    });
    expect(directExpanded[0].commentary).toBeUndefined();

    // Nested links from Bava Kamma 54b:6-7 are also attached (both Mishnah and Rashi).
    const nestedMishnaRefs = referencedMishna.commentary!.Mishnah.comments.map(
      comment => comment.ref);
    expect(nestedMishnaRefs).toEqual(["Mishnah Bava Kamma 5:7", "Mishnah Shabbat 13:1"]);
    expect(referencedMishna.commentary!.Rashi.comments[0].ref)
      .toBe("Rashi on Bava Kamma 54b:7:1");
  });

  test("single-segment Referenced Mishna combines multiple mishnah-in-talmud links in one chapter", async () => {
    // Berakhot 21b:8 has a single-segment mishna reference to Berakhot 20b:16.
    const segmentsHe = Array.from({length: 8}, (_, i) => `גמרא ${i + 1}`);
    const segmentsEn = Array.from({length: 8}, (_, i) => `gemara ${i + 1}`);

    const requestMaker = new InMemoryRequestMaker(
      {
        "Berakhot 21b": {
          ref: "Berakhot 21b",
          he: segmentsHe,
          text: segmentsEn,
        },
      },
      {
        "Berakhot 21b": [],
        "Berakhot 20b:16": [
          makeMishnaLink(
            "Mishnah Berakhot",
            "Mishnah Berakhot 3:4",
            "Berakhot 20b:16",
            "mishnah in talmud",
          ),
          makeMishnaLink(
            "Mishnah Berakhot",
            "Mishnah Berakhot 3:5",
            "Berakhot 20b:16",
            "mishnah in talmud",
          ),
        ],
      },
      {
        "Berakhot 20b:16": {
          he: "בעל קרי מהרהר בלבו",
          en: "One who had a seminal emission thinks in his heart",
        },
        "Mishnah Berakhot 3": makeChapterText("ברכות ג", 6),
      },
    );

    const handler = new ApiRequestHandler(requestMaker, new NoopLogger());
    const response = await handler.handleRequest("Berakhot", "21b");

    const segment8 = response.sections.find(section => section.ref === "Berakhot 21b:8")!;
    const referencedMishna = segment8.commentary!["Referenced Mishna"].comments[0];
    expect(referencedMishna.ref).toBe("Berakhot 20b:16");

    const directExpanded = referencedMishna.commentary!["Expanded Context"].comments;
    expect(directExpanded).toHaveLength(1);
    expect(directExpanded[0].ref).toBe("Mishnah Berakhot 3");
    expect(directExpanded[0].originalRefsBeforeRewriting).toEqual([
      "Mishnah Berakhot 3:4",
      "Mishnah Berakhot 3:5",
    ]);
    expect(directExpanded[0].expandedRefsAfterRewriting).toHaveLength(6);
  });
});

describe("Kehati and Mishnat Eretz Yisrael commentaries", () => {
  test("attaches Kehati and Mishnat Eretz Yisrael on Mishna pages", async () => {
    const requestMaker = new InMemoryRequestMaker(
      {
        "Mishnah Berakhot 1": {
          ref: "Mishnah Berakhot 1",
          he: ["מאימתי קורין את שמע בערבין"],
          text: ["From what time may one recite the Shema in the evening?"],
        },
      },
      {
        "Mishnah Berakhot 1": [
          {
            ref: "Kehati on Mishnah Berakhot 1:1:1",
            sourceRef: "Kehati on Mishnah Berakhot 1:1:1",
            sourceHeRef: "קהתי על משנה ברכות א׳:א׳:א׳",
            anchorRef: "Mishnah Berakhot 1:1",
            anchorRefExpanded: ["Mishnah Berakhot 1:1"],
            category: "Commentary",
            collectiveTitle: {en: "Kehati", he: "קהתי"},
            type: "commentary",
            versionTitle: "",
          },
          {
            ref: "Mishnat Eretz Yisrael on Mishnah Berakhot 1:1:1",
            sourceRef: "Mishnat Eretz Yisrael on Mishnah Berakhot 1:1:1",
            sourceHeRef: "משנת ארץ ישראל על משנה ברכות א׳:א׳:א׳",
            anchorRef: "Mishnah Berakhot 1:1",
            anchorRefExpanded: ["Mishnah Berakhot 1:1"],
            category: "Commentary",
            collectiveTitle: {en: "Mishnat Eretz Yisrael", he: "משנת ארץ ישראל"},
            type: "commentary",
            versionTitle: "",
          },
        ],
      },
      {
        "Kehati on Mishnah Berakhot 1:1:1": {
          he: "פירוש קהתי",
          en: "Kehati commentary",
        },
        "Mishnat Eretz Yisrael on Mishnah Berakhot 1:1:1": {
          he: "פירוש משנת ארץ ישראל",
          en: "Mishnat Eretz Yisrael commentary",
        },
      },
    );

    const handler = new ApiRequestHandler(requestMaker, new NoopLogger());
    const response = await handler.handleRequest("Mishnah Berakhot", "1");

    const segment = response.sections[0];
    expect(segment.ref).toBe("Mishnah Berakhot 1:1");
    expect(segment.commentary?.Kehati?.comments[0].he).toBe("פירוש קהתי");
    expect(segment.commentary?.Kehati?.comments[0].en).toBe("Kehati commentary");
    expect(segment.commentary?.["Mishnat Eretz Yisrael"]?.comments[0].he)
      .toBe("פירוש משנת ארץ ישראל");
    expect(segment.commentary?.["Mishnat Eretz Yisrael"]?.comments[0].en)
      .toBe("Mishnat Eretz Yisrael commentary");
  });

  test("attaches Kehati and Mishnat Eretz Yisrael recursively on Mishnah links in Talmud pages", async () => {
    const requestMaker = new InMemoryRequestMaker(
      {
        "Berakhot 2a": {
          ref: "Berakhot 2a",
          he: ["מאימתי קורין את שמע בערבין"],
          text: ["From what time may one recite the Shema in the evening?"],
        },
      },
      {
        "Berakhot 2a": [
          makeMishnaLink(
            "Mishnah Berakhot",
            "Mishnah Berakhot 1:1",
            "Berakhot 2a:1",
            "mishnah in talmud",
          ),
        ],
        "Mishnah Berakhot 1:1": [
          {
            ref: "Kehati on Mishnah Berakhot 1:1:1",
            sourceRef: "Kehati on Mishnah Berakhot 1:1:1",
            sourceHeRef: "קהתי על משנה ברכות א׳:א׳:א׳",
            anchorRef: "Mishnah Berakhot 1:1",
            anchorRefExpanded: ["Mishnah Berakhot 1:1"],
            category: "Commentary",
            collectiveTitle: {en: "Kehati", he: "קהתי"},
            type: "commentary",
            versionTitle: "",
          },
          {
            ref: "Mishnat Eretz Yisrael on Mishnah Berakhot 1:1:1",
            sourceRef: "Mishnat Eretz Yisrael on Mishnah Berakhot 1:1:1",
            sourceHeRef: "משנת ארץ ישראל על משנה ברכות א׳:א׳:א׳",
            anchorRef: "Mishnah Berakhot 1:1",
            anchorRefExpanded: ["Mishnah Berakhot 1:1"],
            category: "Commentary",
            collectiveTitle: {en: "Mishnat Eretz Yisrael", he: "משנת ארץ ישראל"},
            type: "commentary",
            versionTitle: "",
          },
        ],
      },
      {
        "Mishnah Berakhot 1": makeChapterText("משנה ברכות א", 5),
        "Kehati on Mishnah Berakhot 1:1:1": {
          he: "פירוש קהתי",
          en: "Kehati commentary",
        },
        "Mishnat Eretz Yisrael on Mishnah Berakhot 1:1:1": {
          he: "פירוש משנת ארץ ישראל",
          en: "Mishnat Eretz Yisrael commentary",
        },
      },
    );

    const handler = new ApiRequestHandler(requestMaker, new NoopLogger());
    const response = await handler.handleRequest("Berakhot", "2a");

    const segment = response.sections[0];
    const mishnaComment = segment.commentary?.Mishnah?.comments[0];
    expect(mishnaComment?.ref).toBe("Mishnah Berakhot 1:1");
    expect(mishnaComment?.commentary?.Kehati?.comments[0].he).toBe("פירוש קהתי");
    expect(mishnaComment?.commentary?.Kehati?.comments[0].en).toBe("Kehati commentary");
    expect(mishnaComment?.commentary?.["Mishnat Eretz Yisrael"]?.comments[0].he)
      .toBe("פירוש משנת ארץ ישראל");
    expect(mishnaComment?.commentary?.["Mishnat Eretz Yisrael"]?.comments[0].en)
      .toBe("Mishnat Eretz Yisrael commentary");
  });
});
