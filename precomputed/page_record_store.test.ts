import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {pageFromRecordPath, pageRecordPath, PageRecordStore} from "./page_record_store";

interface SampleRecord {
  text: string;
  model?: string;
}

describe("PageRecordStore", () => {
  let temporaryDirectory: string;

  beforeEach(() => {
    temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "page-record-store-test-"));
  });

  afterEach(() => {
    fs.rmSync(temporaryDirectory, {recursive: true, force: true});
  });

  test("pageRecordPath splits multi-word book names and handles standalone page names", () => {
    expect(pageRecordPath("precomputed/example", "Berakhot 2a"))
      .toBe("precomputed/example/Berakhot/2a.json");
    expect(pageRecordPath("precomputed/example", "Bava Batra 76b"))
      .toBe("precomputed/example/Bava Batra/76b.json");
    expect(pageRecordPath("precomputed/example", "Rosh Hashanah 10a"))
      .toBe("precomputed/example/Rosh Hashanah/10a.json");
    expect(pageRecordPath("precomputed/example", "Standalone"))
      .toBe("precomputed/example/Standalone.json");
  });

  test("pageFromRecordPath and store.pageFromPath parse valid book paths and reject others", () => {
    const store = new PageRecordStore<SampleRecord>("precomputed/example/");
    expect(pageFromRecordPath("precomputed/example", "precomputed/example/Berakhot/2a.json"))
      .toBe("Berakhot 2a");
    expect(store.pageFromPath("precomputed/example/Bava Batra/76b.json"))
      .toBe("Bava Batra 76b");
    expect(store.pageFromPath("precomputed/other/Berakhot/2a.json")).toBeUndefined();
    expect(store.pageFromPath("precomputed/example/NotABook/2a.json")).toBeUndefined();
    expect(store.pageFromPath("precomputed/example/Berakhot/2a.txt")).toBeUndefined();
  });

  test("reads undefined when file does not exist and preserves sibling entries on write", () => {
    const store = new PageRecordStore<SampleRecord>(`${temporaryDirectory}/records/`);
    expect(store.readPage("Berakhot 2a")).toBeUndefined();
    expect(store.readEntry("Berakhot 2a", "Rashi on Berakhot 2a:1:1")).toBeUndefined();

    store.writeEntry("Berakhot 2a", "Rashi on Berakhot 2a:1:1", {text: "first", model: "m1"});
    store.writeEntry("Berakhot 2a", "Rashi on Berakhot 2a:1:2", {text: "second", model: "m2"});

    expect(store.readPage("Berakhot 2a")).toEqual({
      "Rashi on Berakhot 2a:1:1": {text: "first", model: "m1"},
      "Rashi on Berakhot 2a:1:2": {text: "second", model: "m2"},
    });
    expect(store.readEntry("Berakhot 2a", "Rashi on Berakhot 2a:1:1")).toEqual({
      text: "first",
      model: "m1",
    });
  });
});
