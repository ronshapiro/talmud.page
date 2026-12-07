import {chavrutaForAmud} from "./chavruta";

describe("precomputed/chavruta", () => {
  test("loads Bava Kamma 2a with aligned segments and footnotes", () => {
    const bundle = chavrutaForAmud("Bava Kamma", "2a");
    expect(bundle).toBeDefined();
    expect(bundle!.amud.segments).toHaveLength(10);

    const firstSegment = bundle!.amud.segments[0];
    expect(firstSegment.ref).toBe("Bava Kamma 2a:1");
    expect(firstSegment.paragraphs.length).toBeGreaterThan(0);
    expect(firstSegment.paragraphs.join(" ")).toContain("ארבעה אבות נזיקין");
    expect(Object.keys(firstSegment.footnotes).length).toBeGreaterThan(0);
  });

  test("loads Berakhot 2a with perek intro mapped before 2a:1", () => {
    const bundle = chavrutaForAmud("Berakhot", "2a");
    expect(bundle).toBeDefined();
    const firstSegment = bundle!.amud.segments[0];
    expect(firstSegment.introIdsBefore).toEqual(["Berakhot:intro:0"]);
    const intro = bundle!.introsById["Berakhot:intro:0"];
    expect(intro).toBeDefined();
    expect(intro.kind).toBe("perek_intro");
    expect(intro.paragraphs.length).toBeGreaterThan(0);
    expect(intro.footnotes["1"]).toBeDefined();
  });

  test("loads repaired Ketubot 95a, 95b, and 97a with high coverage and no empty segments", () => {
    for (const page of ["95a", "95b", "97a"]) {
      const bundle = chavrutaForAmud("Ketubot", page);
      expect(bundle).toBeDefined();
      expect(bundle!.amud.stats.sefariaCoverage).toBeGreaterThan(0.95);
      expect(bundle!.amud.stats.emptySegments).toEqual([]);
    }
  });

  test("returns undefined for non-Talmud books or missing pages", () => {
    expect(chavrutaForAmud("Genesis", "1")).toBeUndefined();
    expect(chavrutaForAmud("Berakhot", "999a")).toBeUndefined();
  });
});
