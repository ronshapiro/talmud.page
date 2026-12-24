import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {gzipSync} from "zlib";
import {
  aiEditsBundlePath,
  aiEditsForPage,
  aiEditsPath,
  clearAiEditsBundleCache,
  writeAiEdit,
} from "./ai_edits";
import {bundleAiAdditions} from "./bundle_ai_additions";

const TEST_PAGE = "__Test_Book__ 2a";
const TEST_MULTI_WORD_PAGE = "__Test Complex Book__ 10b";
const TEST_BUNDLED_BOOK = "__Test_Bundled_Book__";
const TEST_STANDALONE_PAGE = "__Test_Standalone_Page__";

afterEach(() => {
  clearAiEditsBundleCache();
  fs.rmSync(aiEditsPath(TEST_PAGE), {force: true});
  fs.rmSync("precomputed/ai_additions/__Test_Book__", {force: true, recursive: true});
  fs.rmSync(aiEditsPath(TEST_MULTI_WORD_PAGE), {force: true});
  fs.rmSync("precomputed/ai_additions/__Test Complex Book__", {force: true, recursive: true});
  fs.rmSync(`precomputed/ai_additions/${TEST_BUNDLED_BOOK}`, {force: true, recursive: true});
  fs.rmSync(aiEditsBundlePath(TEST_BUNDLED_BOOK), {force: true});
  fs.rmSync(aiEditsBundlePath(TEST_STANDALONE_PAGE), {force: true});
});

test("aiEditsPath splits page ref into book directory and page filename", () => {
  expect(aiEditsPath("Berakhot 2a")).toBe("precomputed/ai_additions/Berakhot/2a.json");
  expect(aiEditsPath("Bava Batra 76b")).toBe("precomputed/ai_additions/Bava Batra/76b.json");
  expect(aiEditsPath("Rosh Hashanah 10a")).toBe("precomputed/ai_additions/Rosh Hashanah/10a.json");
  expect(aiEditsPath("NoSpace")).toBe("precomputed/ai_additions/NoSpace.json");
});

test("aiEditsForPage returns undefined when the file does not exist", () => {
  expect(aiEditsForPage(TEST_PAGE)).toBeUndefined();
});

test("writeAiEdit creates directory and writes edit, and aiEditsForPage reads it back", () => {
  const commentRef = "Rashi on __Test Complex Book__ 10b:1:1";
  writeAiEdit(TEST_MULTI_WORD_PAGE, commentRef, {
    hebrew: "עברית",
    english: "english",
    status: "pending",
  });

  const edits = aiEditsForPage(TEST_MULTI_WORD_PAGE);
  expect(edits).toEqual({
    [commentRef]: {
      hebrew: "עברית",
      english: "english",
      status: "pending",
    },
  });
});

test("aiEditsForPage falls back to gzipped tractate bundle when per-page file is absent", () => {
  const page = `${TEST_BUNDLED_BOOK} 3b`;
  const commentRef = `Rashi on ${page}:1:1`;
  const bundlePath = aiEditsBundlePath(TEST_BUNDLED_BOOK);
  fs.mkdirSync(path.dirname(bundlePath), {recursive: true});
  fs.writeFileSync(bundlePath, gzipSync(Buffer.from(JSON.stringify({
    "3b": {
      [commentRef]: {
        hebrew: "עברית מרוכזת",
        english: "bundled english",
        model: "gemini-4-hydrogen-medium",
      },
    },
  }), "utf-8")));

  expect(aiEditsForPage(page)).toEqual({
    [commentRef]: {
      hebrew: "עברית מרוכזת",
      english: "bundled english",
      model: "gemini-4-hydrogen-medium",
    },
  });
  expect(aiEditsForPage(`${TEST_BUNDLED_BOOK} 4a`)).toBeUndefined();
});

test("aiEditsForPage prefers per-page file over bundled tractate file", () => {
  const page = `${TEST_BUNDLED_BOOK} 3b`;
  const commentRef = `Rashi on ${page}:1:1`;
  const bundlePath = aiEditsBundlePath(TEST_BUNDLED_BOOK);
  fs.mkdirSync(path.dirname(bundlePath), {recursive: true});
  fs.writeFileSync(bundlePath, gzipSync(Buffer.from(JSON.stringify({
    "3b": {
      [commentRef]: {english: "stale bundled"},
    },
  }), "utf-8")));

  writeAiEdit(page, commentRef, {english: "fresh per-page"});
  expect(aiEditsForPage(page)).toEqual({
    [commentRef]: {english: "fresh per-page"},
  });
});

test("aiEditsForPage falls back to bundle for single-word page refs", () => {
  const bundlePath = aiEditsBundlePath(TEST_STANDALONE_PAGE);
  fs.mkdirSync(path.dirname(bundlePath), {recursive: true});
  fs.writeFileSync(bundlePath, gzipSync(Buffer.from(JSON.stringify({
    [TEST_STANDALONE_PAGE]: {
      [`${TEST_STANDALONE_PAGE}:1`]: {english: "standalone"},
    },
  }), "utf-8")));

  expect(aiEditsForPage(TEST_STANDALONE_PAGE)).toEqual({
    [`${TEST_STANDALONE_PAGE}:1`]: {english: "standalone"},
  });
});

test("bundleAiAdditions bundles per-book directories and standalone files cleanly", () => {
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ai-additions-bundle-test-"));
  try {
    const inputDirectory = path.join(temporaryRoot, "input");
    const outputDirectory = path.join(temporaryRoot, "output");
    fs.mkdirSync(path.join(inputDirectory, "Berakhot"), {recursive: true});
    fs.mkdirSync(path.join(inputDirectory, "Bava Batra"), {recursive: true});
    fs.mkdirSync(outputDirectory, {recursive: true});
    fs.writeFileSync(path.join(outputDirectory, "Stale.json.gz"), "stale");

    fs.writeFileSync(
      path.join(inputDirectory, "Berakhot", "2a.json"),
      JSON.stringify({"Rashi on Berakhot 2a:1:1": {english: "first"}}),
    );
    fs.writeFileSync(
      path.join(inputDirectory, "Berakhot", "2b.json"),
      JSON.stringify({"Rashi on Berakhot 2b:1:1": {english: "second"}}),
    );
    fs.writeFileSync(
      path.join(inputDirectory, "Bava Batra", "10a.json"),
      JSON.stringify({"Rashi on Bava Batra 10a:1:1": {english: "third"}}),
    );
    fs.writeFileSync(
      path.join(inputDirectory, "Standalone.json"),
      JSON.stringify({"Standalone:1": {english: "fourth"}}),
    );

    const summary = bundleAiAdditions(inputDirectory, outputDirectory);
    expect(summary.bundlesWritten).toBe(3);
    expect(summary.pagesBundled).toBe(4);
    expect(summary.totalCompressedBytes).toBeGreaterThan(0);

    expect(fs.existsSync(path.join(outputDirectory, "Stale.json.gz"))).toBe(false);
    expect(fs.existsSync(aiEditsBundlePath("Berakhot", outputDirectory))).toBe(true);
    expect(fs.existsSync(aiEditsBundlePath("Bava Batra", outputDirectory))).toBe(true);
    expect(fs.existsSync(aiEditsBundlePath("Standalone", outputDirectory))).toBe(true);
  } finally {
    fs.rmSync(temporaryRoot, {recursive: true, force: true});
  }
});
