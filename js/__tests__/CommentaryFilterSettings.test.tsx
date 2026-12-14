import * as React from "react";
import {CommentaryType} from "../../commentaries";
import {Commentary} from "../../apiTypes";
import {CommentariesBlock} from "../CommentariesBlock";
import {Preferences} from "../Preferences";
import {saveCommentaryFilterConfig} from "../commentaryFilter";
import {TestConfiguration, TestContext} from "./testing/configuration";
import {
  click,
  mount,
  query,
  queryAll,
  queryOrNull,
  texts,
  unmountAll,
} from "./testing/dom";
import {clearPageEnvironment, installPageEnvironment} from "./testing/page_environment";

const RASHI: CommentaryType = {englishName: "Rashi", hebrewName: 'רש"י', className: "rashi"};
const TOSAFOT: CommentaryType = {englishName: "Tosafot", hebrewName: "תוספות", className: "tosafot"};
const MAHARSHA: CommentaryType = {
  englishName: "Maharsha",
  hebrewName: 'מהרש"א',
  className: "maharsha",
};

const SAMPLE_COMMENTARIES: Record<string, Commentary> = {
  Rashi: {
    comments: [{ref: "Rashi on Berakhot 2a:1", he: "רש״י", en: "Rashi", sourceRef: "", sourceHeRef: ""}],
  },
  Tosafot: {
    comments: [{ref: "Tosafot on Berakhot 2a:1", he: "תוספות", en: "Tosafot", sourceRef: "", sourceHeRef: ""}],
  },
  Maharsha: {
    comments: [{ref: "Maharsha on Berakhot 2a:1", he: "מהרש״א", en: "Maharsha", sourceRef: "", sourceHeRef: ""}],
  },
};

beforeEach(() => installPageEnvironment());
afterEach(() => {
  unmountAll();
  clearPageEnvironment();
});

function renderPreferencesAndBlock(overrides: Partial<TestConfiguration> = {}): {
  container: HTMLElement;
  rerenders: () => number;
} {
  let rerenders = 0;
  function Harness() {
    const [, setTick] = React.useState(0);
    const rerender = () => {
      rerenders++;
      setTick(t => t + 1);
    };
    return (
      <div>
        <Preferences rerender={rerender} />
        <CommentariesBlock
          commentaries={SAMPLE_COMMENTARIES}
          getOrdering={() => []}
          toggleShowing={() => false}
          segmentLabel="seg1"
        />
      </div>
    );
  }

  const container = mount(
    <TestContext overrides={{commentaryTypes: [RASHI, TOSAFOT, MAHARSHA], ...overrides}}>
      <Harness />
    </TestContext>,
  );
  return {container, rerenders: () => rerenders};
}

function openCommentariesSection(overrides: Partial<TestConfiguration> = {}) {
  // Commentaries is at index 13 in English (with no versions) and index 8 in Hebrew.
  localStorage.preferencesIndex = localStorage.languageOption === "hebrew" ? "8" : "13";
  const result = renderPreferencesAndBlock(overrides);
  click(query(result.container, "#showSettings"));
  return result;
}

describe("CommentaryFilterSettings UI", () => {
  test("is collapsed by default and expands/collapses on button click", () => {
    const {container} = openCommentariesSection();

    expect(container.textContent).toContain("Commentaries");
    expect(container.textContent).toContain("Showing 3 of 3 commentaries");
    expect(queryOrNull(container, ".commentary-filter-list")).toBeNull();

    const customizeButton = query(container, ".commentary-filter-settings button[aria-expanded]");
    expect(customizeButton.getAttribute("aria-expanded")).toBe("false");
    click(customizeButton);

    expect(queryOrNull(container, ".commentary-filter-list")).not.toBeNull();
    expect(
      query(container, ".commentary-filter-settings button[aria-expanded]").getAttribute("aria-expanded"),
    ).toBe("true");

    click(query(container, ".commentary-filter-settings button[aria-expanded]"));
    expect(queryOrNull(container, ".commentary-filter-list")).toBeNull();
  });

  test("collapses when navigating to another preference section", () => {
    const {container} = openCommentariesSection();
    click(query(container, ".commentary-filter-settings button[aria-expanded]"));
    expect(queryOrNull(container, ".commentary-filter-list")).not.toBeNull();

    const prevButton = queryAll(container, "#preferences-container .material-icons")
      .find(x => x.textContent === "chevron_left")!.parentElement!;
    click(prevButton);
    expect(queryOrNull(container, ".commentary-filter-list")).toBeNull();

    const nextButton = queryAll(container, "#preferences-container .material-icons")
      .find(x => x.textContent === "chevron_right")!.parentElement!;
    click(nextButton);
    expect(queryOrNull(container, ".commentary-filter-list")).toBeNull();
  });

  test("toggling visibility filters CommentariesBlock client-side", () => {
    const {container, rerenders} = openCommentariesSection();
    expect(texts(container, ".show-buttons a.commentary_header")).toEqual([
      'רש"י',
      "תוספות",
      'מהרש"א',
    ]);

    click(query(container, ".commentary-filter-settings button[aria-expanded]"));
    const listElementBefore = query(container, ".commentary-filter-list");
    const tosafotRow = query(container, '.commentary-filter-row[data-commentary-name="Tosafot"]');
    const checkbox = query(tosafotRow, 'input[type="checkbox"]') as HTMLInputElement;
    const before = rerenders();
    checkbox.click();

    expect(query(container, ".commentary-filter-list")).toBe(listElementBefore);
    expect(rerenders()).toBeGreaterThan(before);
    expect(texts(container, ".show-buttons a.commentary_header")).toEqual(['רש"י', 'מהרש"א']);
  });

  test("reordering changes rendering order in CommentariesBlock", () => {
    const {container} = openCommentariesSection();
    click(query(container, ".commentary-filter-settings button[aria-expanded]"));

    const moveMaharshaUp = query(
      container,
      '.commentary-filter-row[data-commentary-name="Maharsha"] button[aria-label="Move מהרש\\"א up"]',
    );
    click(moveMaharshaUp);

    expect(texts(container, ".show-buttons a.commentary_header")).toEqual([
      'רש"י',
      'מהרש"א',
      "תוספות",
    ]);
  });

  test("displays Hebrew commentary names even when site language is English", () => {
    const {container} = openCommentariesSection();
    click(query(container, ".commentary-filter-settings button[aria-expanded]"));

    expect(texts(container, ".commentary-filter-name")).toEqual([
      'רש"י',
      "תוספות",
      'מהרש"א',
    ]);
  });

  test("shifts unchecked commentaries below checked ones like Google Keep", () => {
    const {container} = openCommentariesSection();
    click(query(container, ".commentary-filter-settings button[aria-expanded]"));

    const rashiRow = query(container, '.commentary-filter-row[data-commentary-name="Rashi"]');
    (query(rashiRow, 'input[type="checkbox"]') as HTMLInputElement).click();

    expect(texts(container, ".commentary-filter-name")).toEqual([
      "תוספות",
      'מהרש"א',
      'רש"י',
    ]);
    expect(query(container, ".commentary-filter-hidden-divider").textContent).toBe("Hidden (1)");

    const movedRashiRow = query(container, '.commentary-filter-row[data-commentary-name="Rashi"]');
    (query(movedRashiRow, 'input[type="checkbox"]') as HTMLInputElement).click();

    expect(texts(container, ".commentary-filter-name")).toEqual([
      "תוספות",
      'מהרש"א',
      'רש"י',
    ]);
    expect(queryOrNull(container, ".commentary-filter-hidden-divider")).toBeNull();
  });

  test("changing color label applies commentary-color class to commentary header", () => {
    const {container} = openCommentariesSection();
    click(query(container, ".commentary-filter-settings button[aria-expanded]"));

    const rashiRow = query(container, '.commentary-filter-row[data-commentary-name="Rashi"]');
    const blueSwatch = query(rashiRow, 'button[aria-label="Blue"]');
    click(blueSwatch);

    const rashiHeader = queryAll(container, ".show-buttons a.commentary_header")
      .find(el => el.textContent === 'רש"י')!;
    expect(rashiHeader.classList.contains("commentary-color-blue")).toBe(true);
  });

  test("scopes settings to renderer type with optional current-book override", () => {
    saveCommentaryFilterConfig(
      {
        entries: [
          {englishName: "Rashi", visible: true},
          {englishName: "Tosafot", visible: true},
          {englishName: "Maharsha", visible: true},
        ],
        newCommentaryBehavior: "show",
      },
      "Talmud",
    );

    const {container} = openCommentariesSection({rendererType: "Talmud", currentBook: "Berakhot"});
    click(query(container, ".commentary-filter-settings button[aria-expanded]"));

    const onlyBookButton = queryAll(container, ".commentary-filter-pill")
      .find(btn => btn.textContent === "Only Berakhot")!;
    click(onlyBookButton);

    const rashiRow = query(container, '.commentary-filter-row[data-commentary-name="Rashi"]');
    (query(rashiRow, 'input[type="checkbox"]') as HTMLInputElement).click();

    expect(texts(container, ".show-buttons a.commentary_header")).toEqual(["תוספות", 'מהרש"א']);
    expect(localStorage.commentaryFilter_Talmud_book_Berakhot).toBeDefined();
    // Renderer-level config remains untouched.
    expect(JSON.parse(localStorage.commentaryFilter_Talmud).entries[0].visible).toBe(true);

    const removeOverrideButton = queryAll(container, ".commentary-filter-text-btn")
      .find(btn => btn.textContent === "Remove Berakhot override")!;
    click(removeOverrideButton);

    expect(localStorage.commentaryFilter_Talmud_book_Berakhot).toBeUndefined();
    expect(texts(container, ".show-buttons a.commentary_header")).toEqual([
      'רש"י',
      "תוספות",
      'מהרש"א',
    ]);
  });

  test("supports auto-hide for new commentary types", () => {
    const {container} = openCommentariesSection();
    click(query(container, ".commentary-filter-settings button[aria-expanded]"));

    const autoHideButton = queryAll(container, ".commentary-filter-pill")
      .find(btn => btn.textContent === "Auto-hide")!;
    click(autoHideButton);

    const saved = JSON.parse(localStorage.commentaryFilter_Talmud);
    expect(saved.newCommentaryBehavior).toBe("hide");
  });

  test("renders Hebrew labels and Hebrew book name when site language is Hebrew", () => {
    localStorage.languageOption = "hebrew";
    const {container} = openCommentariesSection({rendererType: "Talmud", currentBook: "Berakhot"});

    expect(container.textContent).toContain("מפרשים");
    expect(container.textContent).toContain("מציג 3 מתוך 3 מפרשים");

    click(query(container, ".commentary-filter-settings button[aria-expanded]"));
    expect(container.textContent).toContain("כל תלמוד בבלי");
    expect(container.textContent).toContain("רק ברכות");
    expect(container.textContent).toContain("סוגי מפרשים חדשים:");
    expect(container.textContent).toContain("הצג אוטומטית");
    expect(container.textContent).toContain("הסתר אוטומטית");
  });
});
