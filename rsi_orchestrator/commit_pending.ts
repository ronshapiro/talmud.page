import * as fs from "fs";
import {execFile} from "child_process";
import {promisify} from "util";
import {books} from "../books";
import {mergeRefs} from "../ref_merging";
import {splitOnBookName} from "../refs";
import {TaskPrHighlights} from "./rsi_task_types";

const execFileAsync = promisify(execFile);
const REPO = "ronshapiro/talmud.page";
const BASE_BRANCH = "base";
const AI_ADDITIONS_PATH = "precomputed/ai_additions";
const API_REQUEST_HANDLER_TEST_DATA_PATH = "test_data/api_request_handler";

export const DEFAULT_MANAGED_PATHS = [
  AI_ADDITIONS_PATH,
  "precomputed/rsi_state/generation_records",
  "precomputed/rsi_state/context_usage_log",
  API_REQUEST_HANDLER_TEST_DATA_PATH,
];

const DEFAULT_PR_BODY_DESCRIPTION = (
  "Automated batch of newly-generated `status: \"pending\"` translation candidates. Review "
  + "them on their live page (once deployed) with `?rsiReviewKey=<secret>` — this PR itself "
  + "isn't the review surface, just what makes the candidates visible at all."
);

export function buildManagedPathsForTask(
  outputPaths: string[],
  includeApiRequestHandlerTests = true,
): string[] {
  const paths = new Set<string>([
    ...outputPaths,
    "precomputed/rsi_state/generation_records",
    "precomputed/rsi_state/context_usage_log",
  ]);
  if (includeApiRequestHandlerTests || paths.has(AI_ADDITIONS_PATH)) {
    paths.add(API_REQUEST_HANDLER_TEST_DATA_PATH);
  }
  return Array.from(paths);
}

export interface CommitPendingDeps {
  gitStatusPorcelain: () => Promise<string>;
  currentBranch: () => Promise<string>;
  findOpenPr: (
    branch: string,
  ) => Promise<{number: number; title?: string; body?: string} | undefined>;
  commitPendingState: (message: string) => Promise<boolean>;
  push: () => Promise<void>;
  openPr: (branch: string, title: string, body: string) => Promise<number | undefined | void>;
  updatePrTitle?: (prNumber: number, title: string) => Promise<void>;
  updatePrBody?: (prNumber: number, body: string) => Promise<void>;
  addPrComment?: (prNumber: number, comment: string) => Promise<void>;
  getCurrentHeadSha?: () => Promise<string>;
  getDiffStats?: (fromRef: string, toRef: string) => Promise<{
    diff?: string;
    numstat?: string;
    nameStatus: string;
  }>;
  getBranchChangedPaths?: (baseBranch: string, branch: string) => Promise<string[]>;
}

export function parseStatusPaths(statusOut: string): string[] {
  return statusOut
    .split("\n")
    .map(line => line.slice(3).trim())
    .filter(line => line.length > 0)
    .map(filePath => (filePath.startsWith("\"") ? JSON.parse(filePath) as string : filePath));
}

/**
 * Merges one file's local content with what's already committed on the target branch (or
 * undefined if the target branch doesn't have this file at all). `.jsonl` files (the
 * append-only context-usage log) merge by line union — keep the remote's lines, then append any
 * local line not already present. Everything else is treated as a ref-keyed JSON object
 * (task outputs, generation records) and merges by key union, local winning on a duplicate ref.
 */
export function mergeFileContent(
  pathStr: string, remoteRaw: string | undefined, localRaw: string,
): string {
  if (pathStr.endsWith(".jsonl")) {
    const remoteLines = remoteRaw ? remoteRaw.split("\n").filter(line => line.length > 0) : [];
    const remoteSet = new Set(remoteLines);
    const newLocalLines = localRaw.split("\n").filter(line => line && !remoteSet.has(line));
    return [...remoteLines, ...newLocalLines].map(line => `${line}\n`).join("");
  }
  const remoteJson = remoteRaw ? JSON.parse(remoteRaw) as Record<string, unknown> : {};
  const localJson = JSON.parse(localRaw) as Record<string, unknown>;
  return `${JSON.stringify({...remoteJson, ...localJson}, undefined, 2)}\n`;
}

export function extractPagesFromPaths(paths: string[]): string[] {
  const pages = new Set<string>();
  for (const filePath of paths) {
    let candidate: string | undefined;
    const generationMatch = filePath.match(
      /^precomputed\/rsi_state\/generation_records\/[^/]+\/([^/]+)\/([^/]+)\.json$/,
    );
    if (generationMatch) {
      candidate = `${generationMatch[1]} ${generationMatch[2]}`;
    } else {
      const logMatch = filePath.match(
        /^precomputed\/rsi_state\/context_usage_log\/[^/]+\/(.+)\.jsonl$/,
      );
      if (logMatch) {
        [, candidate] = logMatch;
      } else if (!filePath.startsWith("precomputed/rsi_state/")) {
        const outputMatch = filePath.match(/^precomputed\/[^/]+\/([^/]+)\/([^/]+)\.json$/);
        if (outputMatch) {
          candidate = `${outputMatch[1]} ${outputMatch[2]}`;
        }
      }
    }
    if (!candidate || !candidate.includes(" ")) continue;
    const [bookName] = splitOnBookName(candidate);
    if (books.byCanonicalName[bookName]) {
      pages.add(candidate);
    }
  }
  return Array.from(pages);
}

export function formatPrTitle(
  task: string,
  backend: string,
  pages: string[],
  titleSuffix?: string,
): string {
  const prefix = `${task} | ${backend}`;
  const suffix = titleSuffix ? ` ${titleSuffix}` : "";
  if (pages.length === 0) {
    return `${prefix}${suffix}`;
  }
  const mergedPages = Array.from(mergeRefs(pages, {requireContiguity: true}).keys());
  const groupedByBook = new Map<string, string[]>();
  for (const mergedPage of mergedPages) {
    if (mergedPage.includes(" ")) {
      const [bookName, pageRange] = splitOnBookName(mergedPage);
      if (!groupedByBook.has(bookName)) {
        groupedByBook.set(bookName, []);
      }
      groupedByBook.get(bookName)!.push(pageRange);
    } else {
      if (!groupedByBook.has("")) {
        groupedByBook.set("", []);
      }
      groupedByBook.get("")!.push(mergedPage);
    }
  }

  const formattedTractates: string[] = [];
  for (const [bookName, ranges] of groupedByBook.entries()) {
    if (bookName) {
      formattedTractates.push(`${bookName} ${ranges.join(", ")}`);
    } else {
      formattedTractates.push(ranges.join(", "));
    }
  }

  const pagesList = formattedTractates.join(", ");
  if (pagesList.length > 150) {
    const truncated = formattedTractates.slice(0, 5).join(", ");
    return `${prefix}: ${truncated} (+${formattedTractates.length - 5} more)${suffix}`;
  }
  return `${prefix}: ${pagesList}${suffix}`;
}

export interface FileEditStat {
  path: string;
  mode: "add" | "delete" | "modify";
  addedLines: number;
  modifiedLines: number;
  deletedLines: number;
}

export function parseDiffStats(diffOrNumstatOut: string, nameStatusOut: string): FileEditStat[] {
  const modeByPath = new Map<string, "add" | "delete" | "modify">();
  for (const line of nameStatusOut.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split("\t");
    const statusCode = parts[0].charAt(0).toUpperCase();
    let mode: "add" | "delete" | "modify" = "modify";
    if (statusCode === "A") mode = "add";
    else if (statusCode === "D") mode = "delete";
    else if (statusCode === "M" || statusCode === "R") mode = "modify";

    let rawPath = parts[parts.length - 1].trim();
    if (rawPath.startsWith("\"")) {
      rawPath = JSON.parse(rawPath) as string;
    }
    modeByPath.set(rawPath, mode);
  }

  type LineStats = {addedLines: number; modifiedLines: number; deletedLines: number};
  const statsByPath = new Map<string, LineStats>();
  const isDiff = diffOrNumstatOut.includes("@@ ") || diffOrNumstatOut.includes("diff --git");

  if (isDiff) {
    let currentFile: string | undefined;
    for (const line of diffOrNumstatOut.split("\n")) {
      if (line.startsWith("--- ")) {
        const raw = line.slice(4).trim();
        if (raw !== "/dev/null") {
          currentFile = raw.startsWith("\"") ? (JSON.parse(raw) as string).slice(2) : raw.slice(2);
        }
      } else if (line.startsWith("+++ ")) {
        const raw = line.slice(4).trim();
        if (raw !== "/dev/null") {
          currentFile = raw.startsWith("\"") ? (JSON.parse(raw) as string).slice(2) : raw.slice(2);
        }
      } else if (line.startsWith("@@ ") && currentFile) {
        const match = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
        if (match) {
          if (!statsByPath.has(currentFile)) {
            statsByPath.set(currentFile, {addedLines: 0, modifiedLines: 0, deletedLines: 0});
          }
          const deletedCount = match[2] === undefined ? 1 : parseInt(match[2], 10);
          const addedCount = match[4] === undefined ? 1 : parseInt(match[4], 10);
          const modifiedCount = Math.min(deletedCount, addedCount);
          const stat = statsByPath.get(currentFile)!;
          stat.modifiedLines += modifiedCount;
          stat.addedLines += (addedCount - modifiedCount);
          stat.deletedLines += (deletedCount - modifiedCount);
        }
      }
    }
  } else {
    for (const line of diffOrNumstatOut.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const parts = trimmed.split("\t");
      if (parts.length < 3) continue;
      const addedRaw = parts[0].trim();
      const deletedRaw = parts[1].trim();
      let rawPath = parts.slice(2).join("\t").trim();
      if (rawPath.startsWith("\"")) {
        rawPath = JSON.parse(rawPath) as string;
      }
      const addedLines = addedRaw === "-" ? 0 : parseInt(addedRaw, 10) || 0;
      const deletedLines = deletedRaw === "-" ? 0 : parseInt(deletedRaw, 10) || 0;
      statsByPath.set(rawPath, {addedLines, modifiedLines: 0, deletedLines});
    }
  }

  const stats: FileEditStat[] = [];
  const seenPaths = new Set<string>();

  for (const [filePath, lineStats] of statsByPath.entries()) {
    seenPaths.add(filePath);
    const mode = modeByPath.get(filePath) ?? "modify";
    stats.push({
      path: filePath,
      mode,
      addedLines: lineStats.addedLines,
      modifiedLines: lineStats.modifiedLines,
      deletedLines: lineStats.deletedLines,
    });
  }

  for (const [filePath, mode] of modeByPath.entries()) {
    if (!seenPaths.has(filePath)) {
      stats.push({path: filePath, mode, addedLines: 0, modifiedLines: 0, deletedLines: 0});
    }
  }

  stats.sort((left, right) => left.path.localeCompare(right.path));
  return stats;
}

export function formatDiffStatsTable(stats: FileEditStat[]): string {
  if (stats.length === 0) return "No file changes in this batch.";

  const rows: string[] = [];
  rows.push("### File Changes\n");
  rows.push("| File | Mode | Added Lines | Modified Lines | Deleted Lines |");
  rows.push("| :--- | :---: | ---: | ---: | ---: |");

  let totalAdded = 0;
  let totalModified = 0;
  let totalDeleted = 0;

  for (const stat of stats) {
    totalAdded += stat.addedLines;
    totalModified += stat.modifiedLines;
    totalDeleted += stat.deletedLines;
    rows.push(
      `| \`${stat.path}\` | ${stat.mode} | +${stat.addedLines} | ~${stat.modifiedLines} | -${stat.deletedLines} |`,
    );
  }

  rows.push(`| **Total** | | **+${totalAdded}** | **~${totalModified}** | **-${totalDeleted}** |`);

  return rows.join("\n");
}

export interface CommitPendingOptions {
  task?: string;
  backend?: string;
  pages?: string[];
  message?: string;
  prBodyDescription?: string;
  formatPrHighlights?: (changedPaths: string[]) => TaskPrHighlights | undefined;
}

function buildPrBody(
  baseDescription: string,
  highlightsMarkdown?: string,
): string {
  if (!highlightsMarkdown) {
    return baseDescription;
  }
  return `${highlightsMarkdown}\n\n---\n\n${baseDescription}`;
}

/**
 * Commits + pushes any locally-modified files under the managed paths (generated candidates a task
 * type just wrote, plus its generation-record/context-usage audit trail) directly in the current
 * worktree onto its branch, opening a PR if none is currently open.
 * No-ops if nothing changed this run.
 */
export async function commitAndPushPendingCandidates(
  optionsOrMessage: string | CommitPendingOptions,
  deps: CommitPendingDeps,
): Promise<void> {
  const options: CommitPendingOptions = typeof optionsOrMessage === "string"
    ? {message: optionsOrMessage}
    : optionsOrMessage;

  const status = await deps.gitStatusPorcelain();
  if (!status.trim()) return;

  const branch = await deps.currentBranch();
  if (branch === BASE_BRANCH || branch === "HEAD") {
    throw new Error(
      `Cannot commit pending candidates directly to "${branch}". `
      + "Run translation in a dedicated feature branch or worktree.");
  }

  const runPaths = parseStatusPaths(status);
  const runPages = extractPagesFromPaths(runPaths);
  const task = options.task ?? "rashi_tosafot_translation";
  const backend = options.backend ?? "claude";
  const commitPages = (options.pages && options.pages.length > 0) ? options.pages : runPages;
  const batchHighlights = options.formatPrHighlights?.(runPaths);
  const commitMessage = options.message
    ?? formatPrTitle(task, backend, commitPages, batchHighlights?.titleSuffix);

  const preCommitSha = deps.getCurrentHeadSha ? await deps.getCurrentHeadSha() : undefined;

  const committed = await deps.commitPendingState(commitMessage);
  if (!committed) return;

  await deps.push();

  const postCommitSha = deps.getCurrentHeadSha ? await deps.getCurrentHeadSha() : undefined;

  let prPages = commitPages;
  let branchPaths = runPaths;
  if (deps.getBranchChangedPaths) {
    try {
      const changedOnBranch = await deps.getBranchChangedPaths(BASE_BRANCH, branch);
      if (changedOnBranch.length > 0) {
        branchPaths = changedOnBranch;
      }
      const allPages = extractPagesFromPaths(changedOnBranch);
      if (allPages.length > 0) {
        prPages = allPages;
      }
    } catch {
      // Keep runPaths / prPages
    }
  }

  const branchHighlights = options.formatPrHighlights?.(branchPaths);
  const title = formatPrTitle(task, backend, prPages, branchHighlights?.titleSuffix);
  const baseBodyDescription = options.prBodyDescription ?? DEFAULT_PR_BODY_DESCRIPTION;
  const prBody = buildPrBody(baseBodyDescription, branchHighlights?.markdown);

  const openPr = await deps.findOpenPr(branch);
  let targetPrNumber: number | undefined;

  if (!openPr) {
    const prNumber = await deps.openPr(branch, title, prBody);
    if (typeof prNumber === "number") {
      targetPrNumber = prNumber;
    } else {
      const newlyOpened = await deps.findOpenPr(branch);
      targetPrNumber = newlyOpened?.number;
    }
  } else {
    targetPrNumber = openPr.number;
    if (openPr.title !== title && deps.updatePrTitle) {
      await deps.updatePrTitle(openPr.number, title);
    }
    if (branchHighlights?.markdown && openPr.body !== prBody && deps.updatePrBody) {
      await deps.updatePrBody(openPr.number, prBody);
    }
  }

  if (targetPrNumber && deps.addPrComment) {
    const commentSections: string[] = [];
    if (batchHighlights?.markdown) {
      commentSections.push(batchHighlights.markdown);
    }
    if (deps.getDiffStats && preCommitSha && postCommitSha) {
      const diffStats = await deps.getDiffStats(preCommitSha, postCommitSha);
      const stats = parseDiffStats(diffStats.diff ?? diffStats.numstat ?? "", diffStats.nameStatus);
      if (stats.length > 0) {
        commentSections.push(formatDiffStatsTable(stats));
      }
    }
    if (commentSections.length > 0) {
      await deps.addPrComment(targetPrNumber, commentSections.join("\n\n"));
    }
  }
}

async function runSubcommand(
  file: string,
  args: string[],
  debug = false,
): Promise<{stdout: string; stderr: string}> {
  if (debug) {
    // eslint-disable-next-line no-console
    console.log(`  [subcommand] ${file} ${args.join(" ")}`);
  }
  return execFileAsync(file, args, {maxBuffer: 50 * 1024 * 1024});
}

async function gitStatusPorcelainViaCli(
  managedPaths: string[],
  debug = false,
): Promise<string> {
  const {stdout} = await runSubcommand(
    "git", ["status", "--porcelain", "--untracked-files=all", "--", ...managedPaths], debug);
  return stdout;
}

async function currentBranchViaCli(debug = false): Promise<string> {
  const {stdout} = await runSubcommand("git", ["rev-parse", "--abbrev-ref", "HEAD"], debug);
  return stdout.trim();
}

async function findOpenPrViaGh(
  branch: string, debug = false,
): Promise<{number: number; title?: string; body?: string} | undefined> {
  const {stdout} = await runSubcommand("gh", [
    "pr", "list", "--repo", REPO, "--head", branch, "--state", "open",
    "--json", "number,title,body",
  ], debug);
  const prs = JSON.parse(stdout) as Array<{number: number; title: string; body?: string}>;
  return prs[0];
}

export async function updateApiRequestHandlerTestsViaCli(debug = false): Promise<void> {
  const tsNodeBinary = fs.existsSync("./node_modules/.bin/ts-node")
    ? "./node_modules/.bin/ts-node"
    : "ts-node";
  const runnerArguments = [
    "__tests__/api_request_handler_runner.ts",
    "--use_cached_inputs",
    "true",
  ];
  try {
    await runSubcommand(tsNodeBinary, runnerArguments, debug);
  } catch {
    await runSubcommand("npx", ["ts-node", ...runnerArguments], debug);
  }
}

export type UpdateApiTestsMode = boolean | "if-ai-additions-changed";

async function shouldRunApiRequestHandlerTestUpdate(
  mode: UpdateApiTestsMode,
  debug: boolean,
): Promise<boolean> {
  if (mode === true) return true;
  if (mode === false) return false;
  const aiAdditionsStatus = await gitStatusPorcelainViaCli([AI_ADDITIONS_PATH], debug);
  return aiAdditionsStatus.trim().length > 0;
}

export async function commitPendingStateViaCli(
  message: string,
  debug = false,
  updateTests: (debug?: boolean) => Promise<void> = updateApiRequestHandlerTestsViaCli,
  managedPaths: string[] = DEFAULT_MANAGED_PATHS,
  updateApiTestsMode: UpdateApiTestsMode = true,
): Promise<boolean> {
  if (await shouldRunApiRequestHandlerTestUpdate(updateApiTestsMode, debug)) {
    await updateTests(debug);
  }
  const existingManagedPaths = managedPaths.filter(managedPath => fs.existsSync(managedPath));
  if (existingManagedPaths.length > 0) {
    await runSubcommand("git", ["add", ...existingManagedPaths], debug);
  }
  const {stdout: statusOutput} = await runSubcommand(
    "git", ["status", "--porcelain", "--", ...managedPaths], debug);
  if (!statusOutput.trim()) {
    if (debug) {
      // eslint-disable-next-line no-console
      console.log("  [commit] nothing to commit, working tree clean.");
    }
    return false;
  }
  await runSubcommand("git", ["commit", "--no-verify", "-m", message], debug);
  return true;
}

async function pushViaCli(debug = false): Promise<void> {
  await runSubcommand("git", ["push", "-u", "origin", "HEAD"], debug);
}

async function openPrViaGh(
  branch: string, title: string, body: string, debug = false,
): Promise<number | undefined> {
  const {stdout} = await runSubcommand("gh", [
    "pr", "create", "--repo", REPO, "--base", BASE_BRANCH, "--head", branch,
    "--title", title, "--body", body,
  ], debug);
  const match = stdout.match(/\/pull\/(\d+)/);
  return match ? parseInt(match[1], 10) : undefined;
}

async function updatePrTitleViaGh(
  prNumber: number, title: string, debug = false,
): Promise<void> {
  await runSubcommand("gh", [
    "api", `repos/${REPO}/pulls/${prNumber}`, "-X", "PATCH", "-f", `title=${title}`,
  ], debug);
}

async function updatePrBodyViaGh(
  prNumber: number, body: string, debug = false,
): Promise<void> {
  await runSubcommand("gh", [
    "api", `repos/${REPO}/pulls/${prNumber}`, "-X", "PATCH", "-f", `body=${body}`,
  ], debug);
}

async function addPrCommentViaGh(
  prNumber: number, comment: string, debug = false,
): Promise<void> {
  await runSubcommand("gh", [
    "pr", "comment", String(prNumber), "--repo", REPO, "--body", comment,
  ], debug);
}

async function getCurrentHeadShaViaCli(debug = false): Promise<string> {
  const {stdout} = await runSubcommand("git", ["rev-parse", "HEAD"], debug);
  return stdout.trim();
}

async function getDiffStatsViaCli(
  fromRef: string, toRef: string, managedPaths: string[], debug = false,
): Promise<{diff: string; numstat: string; nameStatus: string}> {
  const {stdout: diff} = await runSubcommand(
    "git", ["diff", "-U0", fromRef, toRef, "--", ...managedPaths], debug);
  const {stdout: numstat} = await runSubcommand(
    "git", ["diff", "--numstat", fromRef, toRef, "--", ...managedPaths], debug);
  const {stdout: nameStatus} = await runSubcommand(
    "git", ["diff", "--name-status", fromRef, toRef, "--", ...managedPaths], debug);
  return {diff, numstat, nameStatus};
}

async function getBranchChangedPathsViaCli(
  baseBranch: string, _branch: string, managedPaths: string[], debug = false,
): Promise<string[]> {
  const {stdout} = await runSubcommand(
    "git", ["diff", "--name-only", `origin/${baseBranch}...HEAD`, "--", ...managedPaths], debug);
  return stdout.split("\n").map(line => line.trim()).filter(line => line.length > 0);
}

export function makeRealCommitPendingDeps(options?: {
  debug?: boolean;
  managedPaths?: string[];
  updateApiTestsMode?: UpdateApiTestsMode;
  updateApiRequestHandlerTests?: (debug?: boolean) => Promise<void>;
}): CommitPendingDeps {
  const debug = options?.debug ?? false;
  const managedPaths = options?.managedPaths ?? DEFAULT_MANAGED_PATHS;
  const updateApiTestsMode = options?.updateApiTestsMode ?? true;
  const updateTestsFunction = options?.updateApiRequestHandlerTests
    ?? updateApiRequestHandlerTestsViaCli;
  return {
    gitStatusPorcelain: () => gitStatusPorcelainViaCli(managedPaths, debug),
    currentBranch: () => currentBranchViaCli(debug),
    findOpenPr: branch => findOpenPrViaGh(branch, debug),
    commitPendingState: message => commitPendingStateViaCli(
      message, debug, updateTestsFunction, managedPaths, updateApiTestsMode,
    ),
    push: () => pushViaCli(debug),
    openPr: (branch, title, body) => openPrViaGh(branch, title, body, debug),
    updatePrTitle: (prNumber, title) => updatePrTitleViaGh(prNumber, title, debug),
    updatePrBody: (prNumber, body) => updatePrBodyViaGh(prNumber, body, debug),
    addPrComment: (prNumber, comment) => addPrCommentViaGh(prNumber, comment, debug),
    getCurrentHeadSha: () => getCurrentHeadShaViaCli(debug),
    getDiffStats: (fromRef, toRef) => getDiffStatsViaCli(fromRef, toRef, managedPaths, debug),
    getBranchChangedPaths: (baseBranch, branch) => getBranchChangedPathsViaCli(
      baseBranch, branch, managedPaths, debug),
  };
}

export const realCommitPendingDeps: CommitPendingDeps = makeRealCommitPendingDeps();
