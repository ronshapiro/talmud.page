import {
  BIRKAT_HAMAZON_REFS,
  MINCHA_SHORT_REFS_ASHKENAZ,
  MINCHA_SHORT_REFS_EDOT_HAMIZRACH,
  MINCHA_SHORT_REFS_SEFARD,
  SIDDUR_REFS_ASHKENAZ,
  SIDDUR_REFS_SEFARD,
} from "../siddur";
import {
  BIRKAT_HAMAZON_SECTIONS,
  MINCHA_SHORT_SECTIONS,
  SIDDUR_ASHKENAZ_SECTIONS,
  SIDDUR_SEFARD_SECTIONS,
} from "../js/siddur";

test("[Ashkenaz] Section names in sync", () => {
  expect(SIDDUR_ASHKENAZ_SECTIONS).toEqual(Object.keys(SIDDUR_REFS_ASHKENAZ));
});

test("[Sefard] Section names in sync", () => {
  expect(SIDDUR_SEFARD_SECTIONS).toEqual(Object.keys(SIDDUR_REFS_SEFARD));
});

test("[birkat hamazon] Section names in sync", () => {
  expect(BIRKAT_HAMAZON_SECTIONS).toEqual(Object.keys(BIRKAT_HAMAZON_REFS));
});

test("[MinchaShortAshkenaz] Section names in sync", () => {
  expect(MINCHA_SHORT_SECTIONS).toEqual(Object.keys(MINCHA_SHORT_REFS_ASHKENAZ));
});

test("[MinchaShortSefard] Section names in sync", () => {
  expect(MINCHA_SHORT_SECTIONS).toEqual(Object.keys(MINCHA_SHORT_REFS_SEFARD));
});

test("[MinchaShortEdotHaMizrach] Section names in sync", () => {
  expect(MINCHA_SHORT_SECTIONS).toEqual(Object.keys(MINCHA_SHORT_REFS_EDOT_HAMIZRACH));
});
