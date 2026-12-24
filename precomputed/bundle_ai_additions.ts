/* eslint-disable no-console */
import * as fs from "fs";
import {gzipSync} from "zlib";
import {readUtf8} from "../files";
import {
  aiEditsBundlePath,
  BUNDLED_OUTPUT_DIR,
  Edit,
  OUTPUT_DIR,
} from "./ai_edits";

export interface BundleAiAdditionsResult {
  bundlesWritten: number;
  pagesBundled: number;
  totalCompressedBytes: number;
}

/**
 * Merges per-page JSON files under `inputDir` (e.g. `precomputed/ai_additions/<Book>/<Page>.json`)
 * into one gzipped JSON bundle per book under `outputDir` so App Engine deploys upload ~36 files
 * instead of thousands of per-page files.
 */
export function bundleAiAdditions(
  inputDirectory: string = OUTPUT_DIR,
  outputDirectory: string = BUNDLED_OUTPUT_DIR,
): BundleAiAdditionsResult {
  fs.rmSync(outputDirectory, {recursive: true, force: true});
  fs.mkdirSync(outputDirectory, {recursive: true});

  if (!fs.existsSync(inputDirectory)) {
    return {bundlesWritten: 0, pagesBundled: 0, totalCompressedBytes: 0};
  }

  let bundlesWritten = 0;
  let pagesBundled = 0;
  let totalCompressedBytes = 0;

  const entries = fs.readdirSync(inputDirectory, {withFileTypes: true})
    .sort((left, right) => left.name.localeCompare(right.name));

  for (const entry of entries) {
    if (entry.isDirectory()) {
      const book = entry.name;
      const bookDirectory = `${inputDirectory}/${book}`;
      const pageFiles = fs.readdirSync(bookDirectory)
        .filter(fileName => fileName.endsWith(".json"))
        .sort();

      const pages: Record<string, Record<string, Edit>> = {};
      let bookPageCount = 0;
      for (const fileName of pageFiles) {
        const pageName = fileName.slice(0, -".json".length);
        pages[pageName] = JSON.parse(readUtf8(`${bookDirectory}/${fileName}`)) as Record<string, Edit>;
        bookPageCount++;
      }

      if (bookPageCount === 0) continue;

      const compressed = gzipSync(Buffer.from(JSON.stringify(pages), "utf-8"));
      fs.writeFileSync(aiEditsBundlePath(book, outputDirectory), compressed);
      bundlesWritten++;
      pagesBundled += bookPageCount;
      totalCompressedBytes += compressed.length;
    } else if (entry.name.endsWith(".json")) {
      const page = entry.name.slice(0, -".json".length);
      const edits = JSON.parse(readUtf8(`${inputDirectory}/${entry.name}`)) as Record<string, Edit>;
      const compressed = gzipSync(Buffer.from(JSON.stringify({[page]: edits}), "utf-8"));
      fs.writeFileSync(aiEditsBundlePath(page, outputDirectory), compressed);
      bundlesWritten++;
      pagesBundled++;
      totalCompressedBytes += compressed.length;
    }
  }

  return {bundlesWritten, pagesBundled, totalCompressedBytes};
}

if (require.main === module) {
  console.log("Bundling AI additions by tractate...");
  const startTime = Date.now();
  const result = bundleAiAdditions();
  const elapsedSeconds = Math.round((Date.now() - startTime) / 100) / 10;
  const compressedMegabytes = Math.round((result.totalCompressedBytes / (1024 * 1024)) * 10) / 10;
  console.log(
    `Bundled ${result.pagesBundled} page(s) into ${result.bundlesWritten} file(s) `
    + `(${compressedMegabytes} MB gzipped) in ${elapsedSeconds}s to ${BUNDLED_OUTPUT_DIR}`,
  );
}
