import {
  amudMetadataForTesting,
  computePreviousAmud,
  computeNextAmud,
} from "../amud";

const amudMetadata = amudMetadataForTesting;

describe("computeNextAmud", () => {
  test("a -> b", () => {
    expect(computeNextAmud("2a")).toBe("2b");
  });

  test("b -> a", () => {
    expect(computeNextAmud("9b")).toBe("10a");
  });
});

describe("computePreviousAmud", () => {
  test("a -> b", () => {
    expect(computePreviousAmud("10a")).toBe("9b");
  });

  test("b -> a", () => {
    expect(computePreviousAmud("9b")).toBe("9a");
  });
});

describe("amudMetadata", () => {
  describe("single word masechet", () => {
    test("single amud", () => {
      const actual = amudMetadata("/Shabbat/2a");
      expect(actual.masechet).toBe("Shabbat");
      expect(actual.amudStart).toBe("2a");
      expect(actual.amudEnd).toBe("2a");
      expect(actual.range()).toEqual(["2a"]);
    });

    test("amud range", () => {
      const actual = amudMetadata("/Shabbat/2a/to/3b");
      expect(actual.masechet).toBe("Shabbat");
      expect(actual.amudStart).toBe("2a");
      expect(actual.amudEnd).toBe("3b");
      expect(actual.range()).toEqual(["2a", "2b", "3a", "3b"]);
    });
  });

  describe("multiple word masechet", () => {
    test("single amud", () => {
      const actual = amudMetadata("/Bava Batra/2a");
      expect(actual.masechet).toBe("Bava Batra");
      expect(actual.amudStart).toBe("2a");
      expect(actual.amudEnd).toBe("2a");
      expect(actual.range()).toEqual(["2a"]);
    });

    test("amud range", () => {
      const actual = amudMetadata("/Bava Batra/2a/to/3b");
      expect(actual.masechet).toBe("Bava Batra");
      expect(actual.amudStart).toBe("2a");
      expect(actual.amudEnd).toBe("3b");
      expect(actual.range()).toEqual(["2a", "2b", "3a", "3b"]);
    });
  });

  test("no amud", () => {
    const actual = amudMetadata("/Shabbat/notes");
    expect(actual.masechet).toBe("Shabbat");
    expect(actual.amudStart).toBeUndefined();
    expect(actual.amudEnd).toBeUndefined();
    expect(actual.range()).toEqual([]);
  });

  test.each([
    ["MinchaShortAshkenaz", "Mincha Short - Ashkenaz"],
    ["MinchaShortSefard", "Mincha Short - Sefard"],
    ["MinchaShortEdotHaMizrach", "Mincha Short - Edot HaMizrach"],
  ])("Mincha short liturgy metadata for %s", (bookName, expectedTitle) => {
    const actual = amudMetadata(`/${bookName}`);
    expect(actual.masechet).toBe(bookName);
    expect(actual.isTalmud).toBe(false);
    expect(actual.documentTitleOverride).toBe(expectedTitle);
    expect(actual.databaseTitleOverride).toBe("Siddur");
    expect(actual.range()).toEqual([
      "Modim_DeRabanan",
      "Tachanun",
      "Psalm_67",
      "Psalm_93",
      "Psalm_102",
    ]);
  });

  test.each([
    [
      "BedtimeShemaAshkenaz",
      "Bedtime Shema - Ashkenaz",
      [
        "Ribono_Shel_Olam",
        "Hamapil",
        "Shema",
        "Psalm_91",
        "Psalm_3",
        "Hashkivenu",
        "Verses_of_Protection",
        "Adon_Olam",
      ],
    ],
    [
      "BedtimeShemaSefard",
      "Bedtime Shema - Sefard",
      [
        "Ribono_Shel_Olam",
        "Hamapil",
        "Shema",
        "Psalm_91",
        "Psalm_3",
        "Hashkivenu",
        "Verses_of_Protection",
        "Adon_Olam",
      ],
    ],
    [
      "BedtimeShemaEdotHaMizrach",
      "Bedtime Shema - Edot HaMizrach",
      [
        "Leshem_Yichud",
        "Ribono_Shel_Olam",
        "Hamapil",
        "Shema",
        "Verses_of_Protection",
        "Psalm_91",
        "Vidui",
        "Ana_Bechoach",
        "Closing_Verses",
      ],
    ],
  ])("Bedtime Shema liturgy metadata for %s", (bookName, expectedTitle, expectedSections) => {
    const actual = amudMetadata(`/${bookName}`);
    expect(actual.masechet).toBe(bookName);
    expect(actual.isTalmud).toBe(false);
    expect(actual.documentTitleOverride).toBe(expectedTitle);
    expect(actual.databaseTitleOverride).toBe("Siddur");
    expect(actual.range()).toEqual(expectedSections);
  });
});
