import * as fs from "fs";
import {WeightBasedLruCache} from "../cache";
import {readAndParseGzippedJsonFile, readUtf8} from "../files";
import {writeJson} from "../util/json_files";

import {splitOnBookName} from "../refs";

export interface Edit {
  hebrew?: string;
  english?: string;
  // Set by the RSI orchestrator on newly generated candidates; absent (the default for every
  // pre-existing shipped edit) means live. Replaced by `approved` on formal approval.
  status?: "pending";
  // Unrecognized reviewers who have voted to approve this pending edit so far. Once 3 distinct
  // unrecognized reviewers approve, `status: "pending"`, `pendingApprovals`, and
  // `pendingRejections` are replaced by `approved`.
  pendingApprovals?: string[];
  // Unrecognized reviewers who have voted to reject this pending edit so far. Once 3 distinct
  // unrecognized reviewers reject, the edit entry is deleted.
  pendingRejections?: string[];
  // The username of the recognized reviewer who approved this edit, or the list of unrecognized
  // reviewers whose votes reached the formal approval threshold. Replaces `status: "pending"`.
  approved?: string | string[];
  model?: string;
}

export const OUTPUT_DIR = "precomputed/ai_additions";
export const BUNDLED_OUTPUT_DIR = "precomputed/ai_additions_bundled";

type BundledBookEdits = Record<string, Record<string, Edit>>;

// Keep memory bounded on App Engine F1 instances while serving hot tractates from memory.
const MAX_CACHED_BUNDLES = 6;
function createBundleCache(): WeightBasedLruCache<BundledBookEdits> {
  return new WeightBasedLruCache<BundledBookEdits>(MAX_CACHED_BUNDLES, () => 1);
}
let bundleCache = createBundleCache();

export function clearAiEditsBundleCache(): void {
  bundleCache = createBundleCache();
}

export function aiEditsPath(page: string): string {
  if (!page.includes(" ")) {
    return `${OUTPUT_DIR}/${page}.json`;
  }
  const [book, pageName] = splitOnBookName(page);
  return `${OUTPUT_DIR}/${book}/${pageName}.json`;
}

export function aiEditsBundlePath(book: string, bundledDirectory = BUNDLED_OUTPUT_DIR): string {
  return `${bundledDirectory}/${book}.json.gz`;
}

function readPerPageAiEdits(page: string): Record<string, Edit> | undefined {
  const fileName = aiEditsPath(page);
  if (!fs.existsSync(fileName)) return undefined;
  return JSON.parse(readUtf8(fileName)) as Record<string, Edit>;
}

function loadBundledBook(book: string): BundledBookEdits | undefined {
  const cached = bundleCache.get(book);
  if (cached) return cached;

  const bundlePath = aiEditsBundlePath(book);
  if (!fs.existsSync(bundlePath)) return undefined;

  const loaded = readAndParseGzippedJsonFile<BundledBookEdits>(bundlePath);
  bundleCache.put(book, loaded);
  return loaded;
}

export function aiEditsForPage(page: string): Record<string, Edit> | undefined {
  const perPage = readPerPageAiEdits(page);
  if (perPage) return perPage;

  const [book, pageName] = page.includes(" ") ? splitOnBookName(page) : [page, page];
  return loadBundledBook(book)?.[pageName];
}

/** Read-modify-write a single ref's edit, preserving the rest of the page's edits. */
export function writeAiEdit(page: string, ref: string, edit: Edit): void {
  const edits = readPerPageAiEdits(page) ?? {};
  edits[ref] = edit;
  const fileName = aiEditsPath(page);
  const directory = fileName.slice(0, fileName.lastIndexOf("/"));
  if (!fs.existsSync(directory)) {
    fs.mkdirSync(directory, {recursive: true});
  }
  writeJson(fileName, edits);
}
