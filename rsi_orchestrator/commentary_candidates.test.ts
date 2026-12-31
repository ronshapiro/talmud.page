import * as contextFetch from "./context_fetch";
import {
  CommentaryCandidate,
  compareAmudim,
  filterSectionsFromStartPage,
  renderTargetComment,
} from "./commentary_candidates";

function makeCandidate(overrides: Partial<CommentaryCandidate> = {}): CommentaryCandidate {
  return {
    page: "Zevachim 2a",
    book: "Zevachim",
    section: "2a",
    ref: "Rashi on Zevachim 2a:1:1",
    commentator: "Rashi",
    hebrewSource: "מקור",
    ...overrides,
  };
}

describe("filterSectionsFromStartPage", () => {
  const sections = ["2a", "2b", "3a", "3b", "10a", "10b", "11a"];

  test("filters from exact matching section", () => {
    expect(filterSectionsFromStartPage(sections, "10b")).toEqual(["10b", "11a"]);
  });

  test("normalizes integer page to daf 'a'", () => {
    expect(filterSectionsFromStartPage(sections, "10")).toEqual(["10a", "10b", "11a"]);
  });

  test("finds closest subsequent page when exact page not in list", () => {
    expect(filterSectionsFromStartPage(sections, "4a")).toEqual(["10a", "10b", "11a"]);
  });

  test("returns all sections when start page is before first section", () => {
    expect(filterSectionsFromStartPage(sections, "1a")).toEqual(sections);
  });

  test("returns empty array when start page is after all sections", () => {
    expect(filterSectionsFromStartPage(sections, "20a")).toEqual([]);
  });
});

describe("compareAmudim", () => {
  test("compares dafim numerically", () => {
    expect(compareAmudim("2b", "10a")).toBeLessThan(0);
    expect(compareAmudim("10a", "2b")).toBeGreaterThan(0);
  });

  test("compares amud 'a' and 'b' on same daf", () => {
    expect(compareAmudim("10a", "10b")).toBeLessThan(0);
    expect(compareAmudim("10b", "10a")).toBeGreaterThan(0);
    expect(compareAmudim("10a", "10a")).toBe(0);
  });
});

describe("renderTargetComment", () => {
  test("lists the commentary nested on the comment, e.g. Otzar La'azei Rashi", () => {
    const refsSpy = jest.spyOn(contextFetch, "getCommentRefs").mockReturnValue({
      commentary: {
        "Otzar Laazei Rashi": ["Otzar La'azei Rashi, Talmud, Bava Kamma 14"],
        Verses: ["Exodus 21:35"],
      },
    });
    try {
      const text = renderTargetComment(makeCandidate(), "מקור", undefined);
      expect(text).toContain("Commentary on this comment: Otzar Laazei Rashi: "
        + "Otzar La'azei Rashi, Talmud, Bava Kamma 14; Verses: Exodus 21:35");
    } finally {
      refsSpy.mockRestore();
    }
  });

  test("omits the line when nothing is nested on the comment", () => {
    const refsSpy = jest.spyOn(contextFetch, "getCommentRefs").mockReturnValue({commentary: {}});
    try {
      expect(renderTargetComment(makeCandidate(), "מקור", undefined))
        .not.toContain("Commentary on this comment");
    } finally {
      refsSpy.mockRestore();
    }
  });
});
