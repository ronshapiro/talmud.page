import * as fs from "fs";
import {books} from "../books";
import {readUtf8} from "../files";
import {splitOnBookName} from "../refs";
import {writeJson} from "../util/json_files";

/**
 * Resolves the per-page JSON file path under `baseDirectory`, splitting `<Book> <Page>` into
 * `<baseDirectory>/<Book>/<Page>.json` (or `<baseDirectory>/<Page>.json` when `page` has no space).
 */
export function pageRecordPath(baseDirectory: string, page: string): string {
  if (!page.includes(" ")) {
    return `${baseDirectory}/${page}.json`;
  }
  const [book, pageName] = splitOnBookName(page);
  return `${baseDirectory}/${book}/${pageName}.json`;
}

/**
 * Inverse of `pageRecordPath`: extracts `<Book> <Page>` from `<baseDirectory>/<Book>/<Page>.json`
 * when the book matches a canonical book name, or returns `undefined` otherwise.
 */
export function pageFromRecordPath(baseDirectory: string, filePath: string): string | undefined {
  const normalizedPrefix = `${baseDirectory.replace(/\/+$/, "")}/`;
  if (!filePath.startsWith(normalizedPrefix) || !filePath.endsWith(".json")) {
    return undefined;
  }
  const relative = filePath.slice(normalizedPrefix.length, -".json".length);
  const slashIndex = relative.lastIndexOf("/");
  if (slashIndex === -1) return undefined;
  const page = `${relative.slice(0, slashIndex)} ${relative.slice(slashIndex + 1)}`;
  const [bookName] = splitOnBookName(page);
  return books.byCanonicalName[bookName] ? page : undefined;
}

/**
 * Generic ref-keyed per-page JSON store matching the `<baseDirectory>/<Book>/<Page>.json` layout
 * used by precomputed AI task outputs.
 */
export class PageRecordStore<TRecord> {
  public readonly baseDirectory: string;

  constructor(baseDirectory: string) {
    this.baseDirectory = baseDirectory.replace(/\/+$/, "");
  }

  public pathForPage(page: string): string {
    return pageRecordPath(this.baseDirectory, page);
  }

  public pageFromPath(filePath: string): string | undefined {
    return pageFromRecordPath(this.baseDirectory, filePath);
  }

  public readPage(page: string): Record<string, TRecord> | undefined {
    const filePath = this.pathForPage(page);
    if (!fs.existsSync(filePath)) return undefined;
    return JSON.parse(readUtf8(filePath)) as Record<string, TRecord>;
  }

  public readEntry(page: string, ref: string): TRecord | undefined {
    return this.readPage(page)?.[ref];
  }

  /** Read-modify-write a single ref's record, preserving the rest of the page's records. */
  public writeEntry(page: string, ref: string, record: TRecord): void {
    const records = this.readPage(page) ?? {};
    records[ref] = record;
    const filePath = this.pathForPage(page);
    const directory = filePath.slice(0, filePath.lastIndexOf("/"));
    if (!fs.existsSync(directory)) {
      fs.mkdirSync(directory, {recursive: true});
    }
    writeJson(filePath, records);
  }
}
