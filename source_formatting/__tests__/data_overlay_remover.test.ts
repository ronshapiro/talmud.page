import {DataOverlayRemover} from "../data_overlay_remover";

test("strips empty Vilna Pages and Venice Columns data-overlay tags", () => {
  expect(
    DataOverlayRemover.process(
      '<strong><big>משנה:</big></strong> <i data-overlay="Vilna Pages" data-value="1a"></i>בְּאֶחָד',
    ),
  ).toBe("<strong><big>משנה:</big></strong> בְּאֶחָד");
  expect(
    DataOverlayRemover.process(
      'א <i data-overlay="Venice Columns" data-value="45d"></i>ב',
    ),
  ).toBe("א ב");
});

test("preserves regular italic tags", () => {
  expect(DataOverlayRemover.process("<i>sheqalim</i>")).toBe("<i>sheqalim</i>");
});

test("returns text without data-overlay unchanged", () => {
  expect(DataOverlayRemover.process("<strong>שלום</strong>")).toBe("<strong>שלום</strong>");
});
