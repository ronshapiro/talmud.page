import {ALL_COMMENTARIES, CommentaryType} from "../../commentaries";
import {
  applyCommentaryFilterConfig,
  CommentaryFilterConfig,
  defaultCommentaryColor,
  deleteCommentaryFilterConfig,
  getConfigurableCommentaryTypes,
  getEffectiveCommentaryFilterConfig,
  hasBookCommentaryFilterConfig,
  isCommentaryAllowedForRenderer,
  loadCommentaryFilterConfig,
  materializeCommentaryFilterConfig,
  resolveCommentaryTypes,
  saveCommentaryFilterConfig,
} from "../commentaryFilter";
import {clearPageEnvironment, installPageEnvironment} from "./testing/page_environment";

const RASHI: CommentaryType = {
  englishName: "Rashi",
  hebrewName: 'רש"י',
  className: "rashi",
};

const TOSAFOT: CommentaryType = {
  englishName: "Tosafot",
  hebrewName: "תוספות",
  className: "tosafot",
};

const SHULCHAN_ARUKH: CommentaryType = {
  englishName: "Shulchan Arukh",
  hebrewName: "שולחן ערוך",
  className: "shulchan-arukh",
};

const MESORAT_HASHAS: CommentaryType = {
  englishName: "Mesorat Hashas",
  hebrewName: 'מסורת הש"ס',
  className: "mesorat-hashas",
};

const VERSES: CommentaryType = {
  englishName: "Verses",
  hebrewName: 'תנ"ך',
  className: "psukim",
};

beforeEach(() => installPageEnvironment());
afterEach(() => clearPageEnvironment());

describe("defaultCommentaryColor", () => {
  test("maps predefined CSS classes to their default colors", () => {
    expect(defaultCommentaryColor("rashi")).toBe("orange");
    expect(defaultCommentaryColor("shulchan-arukh")).toBe("blue");
    expect(defaultCommentaryColor("mesorat-hashas")).toBe("purple");
    expect(defaultCommentaryColor("psukim")).toBe("gray");
  });
});

describe("commentaryFilter persistence and scoping", () => {
  test("returns renderer config when no book override exists, and prefers book override", () => {
    const rendererConfig: CommentaryFilterConfig = {
      entries: [{englishName: "Rashi", visible: true}],
      newCommentaryBehavior: "show",
    };
    const bookConfig: CommentaryFilterConfig = {
      entries: [{englishName: "Rashi", visible: false}],
      newCommentaryBehavior: "hide",
    };

    saveCommentaryFilterConfig(rendererConfig, "Talmud");
    expect(getEffectiveCommentaryFilterConfig("Talmud", "Berakhot")).toEqual({
      config: rendererConfig,
      scope: "renderer",
    });
    expect(hasBookCommentaryFilterConfig("Talmud", "Berakhot")).toBe(false);

    saveCommentaryFilterConfig(bookConfig, "Talmud", "Berakhot");
    expect(hasBookCommentaryFilterConfig("Talmud", "Berakhot")).toBe(true);
    expect(getEffectiveCommentaryFilterConfig("Talmud", "Berakhot")).toEqual({
      config: bookConfig,
      scope: "book",
    });
    expect(getEffectiveCommentaryFilterConfig("Talmud", "Shabbat")).toEqual({
      config: rendererConfig,
      scope: "renderer",
    });

    deleteCommentaryFilterConfig("Talmud", "Berakhot");
    expect(hasBookCommentaryFilterConfig("Talmud", "Berakhot")).toBe(false);
    expect(getEffectiveCommentaryFilterConfig("Talmud", "Berakhot").scope).toBe("renderer");
  });

  test("ignores malformed JSON in localStorage", () => {
    localStorage.commentaryFilter_Talmud = "{not-valid-json";
    expect(loadCommentaryFilterConfig("Talmud")).toBeUndefined();
  });
});

describe("applyCommentaryFilterConfig and resolveCommentaryTypes", () => {
  test("returns base types in order with default colors when no config is saved", () => {
    const resolved = resolveCommentaryTypes(
      [RASHI, SHULCHAN_ARUKH, MESORAT_HASHAS, VERSES],
      "Talmud",
      "Berakhot",
    );
    expect(resolved.map(x => [x.commentaryType.englishName, x.visible, x.color, x.hasCustomColor]))
      .toEqual([
        ["Rashi", true, "orange", false],
        ["Shulchan Arukh", true, "blue", false],
        ["Mesorat Hashas", true, "purple", false],
        ["Verses", true, "gray", false],
      ]);
  });

  test("reorders, filters, and overrides colors according to saved config", () => {
    const config: CommentaryFilterConfig = {
      entries: [
        {englishName: "Tosafot", visible: true, color: "purple"},
        {englishName: "Rashi", visible: false},
      ],
      newCommentaryBehavior: "show",
    };

    const resolved = applyCommentaryFilterConfig([RASHI, TOSAFOT], config);
    expect(resolved.map(x => [x.commentaryType.englishName, x.visible, x.color, x.hasCustomColor]))
      .toEqual([
        ["Tosafot", true, "purple", true],
        ["Rashi", false, "orange", false],
      ]);
  });

  test("handles new commentary types according to newCommentaryBehavior", () => {
    const baseConfig: CommentaryFilterConfig = {
      entries: [{englishName: "Rashi", visible: true}],
      newCommentaryBehavior: "show",
    };

    const autoShow = applyCommentaryFilterConfig([RASHI, TOSAFOT], baseConfig);
    expect(autoShow.map(x => [x.commentaryType.englishName, x.visible])).toEqual([
      ["Rashi", true],
      ["Tosafot", true],
    ]);

    const autoHide = applyCommentaryFilterConfig(
      [RASHI, TOSAFOT],
      {...baseConfig, newCommentaryBehavior: "hide"},
    );
    expect(autoHide.map(x => [x.commentaryType.englishName, x.visible])).toEqual([
      ["Rashi", true],
      ["Tosafot", false],
    ]);
  });

  test("getConfigurableCommentaryTypes excludes internal explanation and hebrew-ignored items", () => {
    const types: CommentaryType[] = [
      RASHI,
      {englishName: "Explanation", hebrewName: "הכנות", className: "explanation"},
      {
        englishName: "Community Translation",
        hebrewName: "תרגום קהילתי",
        className: "community-translation",
        ignoreInHebrew: true,
      },
    ];

    expect(getConfigurableCommentaryTypes(types, false).map(x => x.englishName)).toEqual([
      "Rashi",
      "Community Translation",
    ]);
    expect(getConfigurableCommentaryTypes(types, true).map(x => x.englishName)).toEqual([
      "Rashi",
    ]);
  });

  test("getConfigurableCommentaryTypes omits translation items unless showTranslationButton is yes", () => {
    const types: CommentaryType[] = [
      RASHI,
      {englishName: "Translation", hebrewName: "Translation", className: "translation"},
      {englishName: "Steinsaltz", hebrewName: "שטיינזלץ", className: "translation"},
    ];

    expect(getConfigurableCommentaryTypes(types, false).map(x => x.englishName)).toEqual(["Rashi"]);

    localStorage.showTranslationButton = "yes";
    expect(getConfigurableCommentaryTypes(types, false).map(x => x.englishName)).toEqual([
      "Rashi",
      "Translation",
      "Steinsaltz",
    ]);
  });

  test("materializeCommentaryFilterConfig appends newly discovered types", () => {
    const existing: CommentaryFilterConfig = {
      entries: [{englishName: "Tosafot", visible: true, color: "blue"}],
      newCommentaryBehavior: "hide",
    };
    const materialized = materializeCommentaryFilterConfig([RASHI, TOSAFOT], existing);
    expect(materialized).toEqual({
      entries: [
        {englishName: "Tosafot", visible: true, color: "blue"},
        {englishName: "Rashi", visible: false},
      ],
      newCommentaryBehavior: "hide",
    });
  });
});

describe("renderer allowlist and blocklist", () => {
  test("includes Yerushalmi-only commentaries for Yerushalmi and excludes them from Talmud", () => {
    const talmudNames = getConfigurableCommentaryTypes(ALL_COMMENTARIES, false, "Talmud")
      .map(x => x.englishName);
    const yerushalmiNames = getConfigurableCommentaryTypes(ALL_COMMENTARIES, false, "Yerushalmi")
      .map(x => x.englishName);
    const tanakhNames = getConfigurableCommentaryTypes(ALL_COMMENTARIES, false, "Tanakh")
      .map(x => x.englishName);

    expect(yerushalmiNames).toContain("Korban HaEdah");
    expect(yerushalmiNames).toContain("Penei Moshe");
    expect(yerushalmiNames).not.toContain("Tosafot");
    expect(yerushalmiNames).not.toContain("Ibn Ezra");

    expect(talmudNames).toContain("Tosafot");
    expect(talmudNames).not.toContain("Korban HaEdah");
    expect(talmudNames).not.toContain("Penei Moshe");
    expect(talmudNames).not.toContain("Ibn Ezra");

    expect(tanakhNames).toContain("Ibn Ezra");
    expect(tanakhNames).not.toContain("Tosafot");
    expect(tanakhNames).not.toContain("Korban HaEdah");
  });

  test("includes Kehati and Mishnat Eretz Yisrael for Mishna and Talmud renderers", () => {
    const mishnaNames = getConfigurableCommentaryTypes(ALL_COMMENTARIES, false, "Mishna")
      .map(x => x.englishName);
    const talmudNames = getConfigurableCommentaryTypes(ALL_COMMENTARIES, false, "Talmud")
      .map(x => x.englishName);
    const yerushalmiNames = getConfigurableCommentaryTypes(ALL_COMMENTARIES, false, "Yerushalmi")
      .map(x => x.englishName);
    const tanakhNames = getConfigurableCommentaryTypes(ALL_COMMENTARIES, false, "Tanakh")
      .map(x => x.englishName);

    expect(mishnaNames).toContain("Kehati");
    expect(mishnaNames).toContain("Mishnat Eretz Yisrael");
    expect(talmudNames).toContain("Kehati");
    expect(talmudNames).toContain("Mishnat Eretz Yisrael");

    expect(yerushalmiNames).not.toContain("Kehati");
    expect(yerushalmiNames).not.toContain("Mishnat Eretz Yisrael");
    expect(tanakhNames).not.toContain("Kehati");
    expect(tanakhNames).not.toContain("Mishnat Eretz Yisrael");
  });

  test("respects blockedRenderers when set on a CommentaryType", () => {
    const custom: CommentaryType = {
      englishName: "Custom",
      hebrewName: "מותאם",
      className: "custom",
      blockedRenderers: ["Liturgy"],
    };
    expect(isCommentaryAllowedForRenderer(custom, "Talmud")).toBe(true);
    expect(isCommentaryAllowedForRenderer(custom, "Liturgy")).toBe(false);
  });
});
