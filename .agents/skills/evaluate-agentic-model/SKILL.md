---
name: evaluate-agentic-model
description: Evaluates a new agentic model against an existing baseline model for any registered RSI task using a symmetric N-page crossover (new generator / old critique vs old generator / new critique) on a chosen tractate, then analyzes quantitative metrics and output/critique quality.
metadata:
  version: 2.0.0
---

# Evaluate Agentic Model Skill

Use this skill when asked to evaluate a new model against a baseline ("old") model for any registered RSI `task` (from `rsi_orchestrator/task_registry.ts`, e.g. `rashi_tosafot_modern_hebrew`, `rashi_tosafot_translation`, or future tasks) across a tractate (`masechet`) and `# of pages` (`N`), using a symmetric crossover design:

- **Block A (`N` clean pages)**: `new_model` as **generator**, `old_model` as **critique**
- **Block B (`N` clean pages)**: `old_model` as **generator**, `new_model` as **critique**

> [!NOTE]
> Keep `rsi_orchestrator/` and `precomputed/rsi_state/model_routing_config.json` unmodified during an evaluation run unless the user explicitly asks to add or change production presets. Pass `--model` and `--critique-model` (plus `--backend` / `--critique-backend`) directly to `rsi_orchestrator/run_task_cli.ts <task>`.

---

## 1. Required Inputs & Defaults

Confirm or resolve these five parameters from the user's request:

1. **`task`**:
   - Registered `taskType` from `rsi_orchestrator/task_registry.ts` (run `npx ts-node rsi_orchestrator/run_task_cli.ts --list-tasks` to inspect available tasks, e.g. `rashi_tosafot_modern_hebrew`, `rashi_tosafot_translation`).
2. **`new_model`** (and its backend, e.g. `agy`, `claude`, `ollama`, `gemini-api`, `t3`):
   - For `agy`, verify exact model IDs (including effort suffix like `-medium`, `-high`) via `agy models`.
   - Check `precomputed/rsi_state/model_routing_config.json` to match existing effort conventions (currently `-medium` across active `agy` presets).
3. **`old_model`** (and its critique/generator backend):
   - Defaults to the current `agy` baseline in `precomputed/rsi_state/model_routing_config.json` (`gemini-helium-medium`) if unspecified.
4. **`masechet`**:
   - Tractate name or alias (e.g. `Taanit`, `Shevuot`, `Berakhot`). Canonical name lookup is handled by `books.canonicalNameOrUndefined(...)`.
5. **`num_pages` (`N`)**:
   - Number of pages per direction (`N` pages for Block A + `N` pages for Block B = `2 * N` total pages).

---

## 2. Pre-Flight: Inspect Tractate & Select `2 * N` Clean Pages

Before starting any run:

1. **Check for colliding background runs**:
   ```bash
   ps aux | grep -E "run_task_cli|rashi_tosafot_.*_cli" | grep -v grep || true
   ```
   Do not run two evaluations for the same task on the same pages concurrently.

2. **Find `2 * N` consecutive completely unprocessed (`fresh === 0`) cached pages for the chosen `task`**:
   Write a temporary inspection script outside the repository (e.g. in your artifact scratch directory) and run it with `npx ts-node --project tsconfig.json <scratch_script.ts>`:
   ```ts
   import {books} from "<repo>/books";
   import {getRegisteredTask} from "<repo>/rsi_orchestrator/task_registry";

   const taskType = "<task>";
   const task = getRegisteredTask(taskType);
   if (!task) throw new Error(`Unknown task: ${taskType}`);

   const book = books.canonicalNameOrUndefined("<masechet>");
   if (!book) throw new Error("Unknown masechet");

   const stats = new Map<string, {total: number; fresh: number; byCategory: Record<string, number>}>();
   for (const candidate of task.listCandidatesForBook(books.byCanonicalName[book])) {
     const section = candidate.section;
     const entry = stats.get(section) ?? {total: 0, fresh: 0, byCategory: {}};
     entry.total++;
     if (task.isFresh(candidate)) {
       entry.fresh++;
     } else {
       const category = (candidate as {commentator?: string}).commentator ?? "item";
       entry.byCategory[category] = (entry.byCategory[category] ?? 0) + 1;
     }
     stats.set(section, entry);
   }
   for (const [section, s] of stats.entries()) {
     if (s.fresh === 0) {
       console.log(`${section}: ${s.total} unfresh`, s.byCategory);
     }
   }
   ```
   - Pick the first `N` consecutive clean pages (`fresh === 0`) for **Block A** and the next `N` consecutive clean pages for **Block B**.
   - Avoid partially processed pages so neither block mixes baseline and evaluation records.
   - Verify the two blocks have roughly comparable candidate counts (and category/commentator mix, such as Rashi/Tosafot for commentary tasks) and note any skew in your final analysis.

3. **Smoke-test a new model (optional, recommended for unfamiliar models)**:
   Run 1 candidate on the first page of Block A with `--limit 1 --no-push`:
   ```bash
   npx ts-node rsi_orchestrator/run_task_cli.ts <task> <Book> \
     --section <first_page> --limit 1 \
     --backend <new_backend> --model <new_model> \
     --critique-backend <old_backend> --critique-model <old_model> \
     --no-push
   ```
   (Because the output is recorded on disk, Block A will pick up cleanly from candidate #2 when started.)

---

## 3. Running the Two `N`-Page Blocks

### Important CLI & Orchestrator Gotchas

1. **Do NOT use `--continuous` for fixed-page evaluation**:
   Continuous mode loops as long as any candidate remains `!isFresh(candidate)`. If a stubborn candidate exhausts `DEFAULT_MAX_GENERATION_ATTEMPTS` (5) and is skipped without a generation record, `--continuous` would spin retrying it until `--duration-hours` expires.
2. **Always pass full amud sections to `--section`**:
   `task_cli.ts` filters with `candidate.section.startsWith(FLAGS.section!)`. Full amud strings (`3b`, `10a`) match uniquely, whereas a bare daf like `3` would also match `30a`, `30b`, `31a`.
3. **Pass `--no-push` during the evaluation runs**:
   Running with `--no-push` avoids premature `git commit` / `git push` / `updateApiRequestHandlerTestsViaCli` calls, allowing Block A and Block B to run safely in parallel in the same worktree on disjoint pages.
4. **Always capture `--debug` stdout/stderr with ISO timestamps to log files**:
   `context_usage_log` records `toolUses`, `model`, `costUsd`, and `timestamp`, **not** `[critique] rejected: <reason>`, `[retry] feedback...`, `Giving up...`, or deterministic validation failures. Only the CLI stdout (enabled by default with `--debug=true`) contains those signals.

### Parallel Section-Runner Pattern

Write a temporary runner script (in your scratch directory, outside the repo) that runs each block's pages sequentially while saving timestamped logs and sleeping/retrying only on rate-limit stops (`Stopping: hit the usage limit`):

```ts
import {spawn} from "child_process";
import * as fs from "fs";
import * as path from "path";

// Args: <task> <book> <genBackend> <genModel> <critBackend> <critModel> <logPath> <s1,s2,...>
const [task, book, genBackend, genModel, critBackend, critModel, logPath, sectionsCsv] = process.argv.slice(2);
const sections = sectionsCsv.split(",").map(s => s.trim()).filter(Boolean);
const RATE_LIMIT_SLEEP_MS = 30 * 60 * 1000;

fs.mkdirSync(path.dirname(logPath), {recursive: true});
const logStream = fs.createWriteStream(logPath, {flags: "a"});
const logLine = (line: string) => {
  const stamped = `[${new Date().toISOString()}] ${line}`;
  console.log(stamped);
  logStream.write(`${stamped}\n`);
};

function runSection(section: string): Promise<{code: number | null; hitRateLimit: boolean}> {
  return new Promise((resolve, reject) => {
    const child = spawn("npx", [
      "ts-node", "rsi_orchestrator/run_task_cli.ts", task,
      book, "--section", section,
      "--backend", genBackend, "--model", genModel,
      "--critique-backend", critBackend, "--critique-model", critModel,
      "--no-push",
    ], {stdio: ["ignore", "pipe", "pipe"], env: process.env});
    let hitRateLimit = false;
    let outBuf = "";
    let errBuf = "";
    const flush = (buf: string, isErr: boolean) => {
      const lines = buf.split("\n");
      const tail = lines.pop() ?? "";
      for (const line of lines) {
        if (isErr && /Stopping: hit the usage limit/i.test(line)) hitRateLimit = true;
        logLine(isErr ? `[ERR] ${line}` : line);
      }
      return tail;
    };
    child.stdout?.on("data", c => { outBuf = flush(outBuf + c.toString(), false); });
    child.stderr?.on("data", c => { errBuf = flush(errBuf + c.toString(), true); });
    child.on("error", reject);
    child.on("close", code => {
      if (outBuf.trim()) logLine(outBuf);
      if (errBuf.trim()) {
        if (/Stopping: hit the usage limit/i.test(errBuf)) hitRateLimit = true;
        logLine(`[ERR] ${errBuf}`);
      }
      resolve({code, hitRateLimit});
    });
  });
}

(async () => {
  for (const section of sections) {
    while (true) {
      const {code, hitRateLimit} = await runSection(section);
      if (code !== 0) process.exit(code ?? 1);
      if (!hitRateLimit) break;
      logLine(`[Runner] Usage limit hit on ${task} ${book} ${section}; sleeping 30m...`);
      await new Promise(r => setTimeout(r, RATE_LIMIT_SLEEP_MS));
    }
  }
})().finally(() => logStream.end());
```

Launch **Block A** and **Block B** in parallel (`IsDaemon: false` so Antigravity notifies you automatically when each finishes) — or sequentially if quota is tight:
- **Block A**: `<task> <book> <new_backend> <new_model> <old_backend> <old_model> <scratch>/blockA.log <page1,...,pageN>`
- **Block B**: `<task> <book> <old_backend> <old_model> <new_backend> <new_model> <scratch>/blockB.log <pageN+1,...,page2N>`

---

## 4. Analyze Performance Across Both Scenarios

Once both blocks finish, write an analysis script in your scratch directory combining all four artifact/log sources per block:
1. Timestamped runner logs (`blockA.log`, `blockB.log`)
2. `precomputed/rsi_state/context_usage_log/<task>/<Book> <page>.jsonl`
3. `precomputed/rsi_state/generation_records/<task>/<Book>/<page>.json`
4. The task's output files (`task.managedOutputPaths`, e.g. `precomputed/rashi_tosafot_modern_hebrew/<Book>/<page>.json` plus any flagged `englishCorrection` edits in `precomputed/ai_additions/<Book>/<page>.json` for `rashi_tosafot_modern_hebrew`, or `precomputed/ai_additions/<Book>/<page>.json` for `rashi_tosafot_translation`) + source candidates from `task.listCandidatesForBook`

### Metrics to Compute per Block (Split by Relevant Category, e.g. Rashi vs Tosafot)

1. **Completion & Acceptance Rates**:
   - Total candidates vs saved (output store + `generation_records`) vs give-ups (`Giving up on ... after 5 attempts`) vs unexpected errors (`Skipping ...`)
   - **First-pass acceptance rate**: candidates accepted on attempt 1 with zero retries (`1 gen + 1 crit`)
   - **Attempt distribution**: 1, 2, 3, 4, 5 attempts, and give-ups
2. **Rejection Root Causes**:
   - **Deterministic local validation rejections** (`task.validateOutput` — e.g. `validateModernHebrewOutput` for `rashi_tosafot_modern_hebrew`, such as `<abbr>` / `<span class="explanation">` misuse, unbalanced HTML tags, or over-vocalized explanation text; or `verifyProposedHebrewWording` for `rashi_tosafot_translation`, such as modified source text or untouchable abbreviation wrapping): identifiable both from `[retry] feedback` in stdout and from consecutive `generate` calls in `context_usage_log` with no `critique` call in between.
   - **Malformed JSON / agent errors**: parse failures or CLI errors retried with feedback.
   - **Critique rejections**: count and categorize every `[critique] rejected: <reason>` line (task-specific rule disputes, accuracy/omission, formatting/HTML constraints, false-positive nitpicks vs valid catches).
3. **Latency, Token Burn & Cost-Effectiveness**:
   - **Wall-clock latency & throughput**: seconds per `generate` call, per `critique` call, and total per candidate (mean, median, p95, total block runtime) parsed from timestamped stdout logs.
   - **Subscription / quota footprint (for CLI backends like `agy`)**: `callsPerSaved` (`gen` + `crit` calls divided by saved candidates) and total tool turns per call/block, distinguishing avoidable format/prompt-churn retries from genuine quality retries.
   - **Direct API cost (`costUsd`)**: sum and average `costUsd` from `context_usage_log` when reported by the backend (`claude`, `gemini-api`).
   - **Token & multi-turn probing (when `costUsd` is `undefined`, e.g. `agy`)**: `context_usage_log` omits `usage` token counts even though `runHeadlessAgy` receives `input_tokens`, `cache_read_tokens`, `output_tokens`, and `thinking_tokens` (counted toward billed output on Gemini models). Run a small controlled probe from your scratch script calling `agy -p --output-format stream-json --model <model>` with the real generator and critique prompts for `<task>` on 3–5 representative candidates parsed via `parseAgyStreamJsonLines` (from `rsi_orchestrator/agent_runner.ts`), and cross-check probed tool counts against full-block averages. Note any CLI system-prompt/tool-schema baseline overhead when extrapolating from `agy` probes to `--backend gemini-api`.
   - **Cost per accepted edit & 2x2 pairing projection**: combine published per-1M pricing (uncached input, cached input read, and output *including* thinking tokens — checking both introductory/promotional rates and standard post-introductory rates, plus Batch/Flex if applicable) with per-call token profiles and observed `callsPerSaved` multipliers to estimate cost per saved item and per 1,000 items across all four pairings (`new+old`, `old+new`, `new+new`, `old+old`), including a normalized retry-rate comparison if one model suffered preventable prompt-rule churn.
4. **Context Fetch & All-Tool Behavior**:
   - Run `computeContextReport` (from `rsi_orchestrator/context_usage_report.ts`) filtered to each block's pages for both `callKind: "generate"` and `callKind: "critique"` (scoped to `<task>`) to compare `fetch%`, `refs/fetch`, `own-seg%`, `off-page%`, `off-book%`, `2a-3b%`, and subcommand counts (`get-refs`, `get-neighbors`, `search`, `get-comment-refs`, `get-prior-sugyot`, `wikipedia`).
   - Also tally **all** `toolUses` types directly from `context_usage_log` (`run_command` vs `read_file`, `search_web`, etc.), because `computeContextReport` only inspects `run_command` calls and `runHeadlessAgy`'s `allowedTools` filter does not block `read_file` wandering — unnecessary `read_file` loops inflate latency, multi-turn uncached input, and cache-read token cost.
   - Check whether the critique model respected the no-lookup instruction (`0` disallowed `read_file`/`search_web` calls and `fetch%` near `0%`, except rare Wikipedia checks).

### Qualitative & Crossover Audit

Inspect actual saved edits from `task.managedOutputPaths` against source text (from `task.listCandidatesForBook`):
- **Spot-check accepted attempt-1 outputs** across both blocks covering short, medium, and complex/long candidates (e.g. for `rashi_tosafot_modern_hebrew`, check vocalization discipline, expanded ראשי תיבות, faithfulness to existing English, and whether any `englishCorrection` was warranted).
- **Audit rejected-then-accepted pairs**: look at `[critique] rejected: <reason>` vs the final saved edit to classify whether each critique rejection was a **genuine catch** (wrong meaning, broken HTML/validation rule, missed expansion/tag, bad punctuation) or a **false positive / over-strict nitpick**.
- **Inspect every give-up (if any)** to see whether the generator failed to follow feedback or the critique was miscalibrated.

### Report Format

Present a clear comparative summary covering:
1. Header stating the evaluated `task`, `masechet`, Block A/B page ranges, and models/backends
2. Side-by-side metrics table (`Block A: new gen / old crit` vs `Block B: old gen / new crit`)
3. Rejection & failure breakdown (validation vs JSON vs critique categories, with genuine-catch vs false-positive assessment)
4. Speed & context/all-tool fetch comparison (including any non-`run_command` tool wandering)
5. Cost-effectiveness & token/tool-turn efficiency (per-item and per-1,000-item API-equivalent cost at current and standard pricing across pairings, token/thinking/tool-turn drivers, and subscription call/turn/wall-clock efficiency)
6. Qualitative output highlights & concrete examples (with exact `ref` links/citations)
7. Recommendation on whether `new_model` improves over `old_model` for `<task>` as generator, as critique, both, or neither — weighing quality, speed, and cost-effectiveness (and whether another effort level should be tested).

---

## 5. Finalize Test Data & Open PR

Once both blocks and analysis are complete:

1. **Update cached handler test data** (same step `commit_pending.ts` runs):
   ```bash
   npx ts-node __tests__/api_request_handler_runner.ts --use_cached_inputs true
   ```
2. **Commit before running `npm test` / `pre-commit`**:
   - Confirm no temporary/scratch files exist inside the repository (`git status`).
   - Stage `.agents/skills/evaluate-agentic-model/SKILL.md` (if added/updated), the task's `managedOutputPaths` (e.g. `precomputed/rashi_tosafot_modern_hebrew/...` and/or `precomputed/ai_additions/...`), `precomputed/rsi_state/...`, and `test_data/api_request_handler/...` and commit with `--no-verify` (matching `commit_pending.ts`, because `rsi_orchestrator/commit_pending.test.ts` invokes `commitPendingState("Test commit message")` during `npm test` and will commit any uncommitted or staged `MANAGED_PATHS` files if `pre-commit` runs `npm test`).
   - Commit with a concise, complete sentence (no Conventional Commit prefixes).
3. **Verify checks, push, and open a PR**:
   - Run `pre-commit/custom.sh` and `npm test` on the clean committed tree (verifying `git log -n 2` shows your clean commit and `git status` is clean), push with `git push -u origin HEAD`, and create a PR summarizing the crossover evaluation results for `<task>`.
