---
name: modern-rashi
description: Runbook for starting and running continuous RSI (Recursive Self-Improving) modern Hebrew translation for Rashi and Tosafot (rashi_tosafot_modern_hebrew) in talmud.page. The only step required is invoking the command.
metadata:
  version: 2.0.0
---

# Modern Rashi & Tosafot RSI Translation Runbook

Use this skill when asked to run continuous `rashi_tosafot_modern_hebrew` translation for Rashi and Tosafot in `talmud.page`. This task generates Steinsaltz-style interwoven vocalized modern Hebrew (bolding and vocalizing source words with expanded ראשי תיבות, weaving unvocalized modern Hebrew explanations around them), using existing punctuated Hebrew and English from `precomputed/ai_additions/` as reference context and flagging genuine errors in the existing English loudly in PR review.

> [!IMPORTANT]
> The **only step that needs to be done is to invoke the command**. Do not perform any preliminary or manual setup steps — such as looking up canonical book names in `books.ts`, creating git branches, or configuring worktrees. The CLI handles book alias resolution, candidate discovery, translation, commits, pushing, and PR management completely automatically.

## 1. Command Invocation

```bash
npx ts-node rsi_orchestrator/rashi_tosafot_modern_hebrew_cli.ts <BookName> \
  --backend <claude|agy|ollama|gemini-api|t3> \
  [--model-config <ConfigPreset>] \
  --continuous \
  --duration-hours <Hours>
```

You can also invoke it through the universal task runner:

```bash
npx ts-node rsi_orchestrator/run_task_cli.ts rashi_tosafot_modern_hebrew <BookName> \
  --backend <claude|agy|ollama|gemini-api|t3> \
  [--model-config <ConfigPreset>] \
  --continuous \
  --duration-hours <Hours>
```

### Key Parameters:
- **`<BookName>`**: Tractate name or alias (e.g. `Berakhot`, `Chullin`, `Chulin`, `Menachot`, `all`). The CLI looks up book names by alias automatically, so you can pass names directly without looking them up.
- **`--backend`**: `claude`, `agy` (Antigravity CLI), `claude-long-thread`, `agy-long-thread`, `ollama` (local server), `gemini-api`, or `t3` (T3 Code CLI via `t3 thread start --wait --json`).
  - For `t3`, omit `--model` (or use `default`) to use the project's default T3 model, or pass `--model <provider>/<model>[?opt=val&...]` (or set `T3_PROVIDER` with `--model <model>`, and optional `T3_MODEL_OPTIONS`, `T3_PROJECT`, `T3_BASE_DIR`, `T3_CLI_PATH`).
- **`--model-config`**: Named model preset defined in `precomputed/rsi_state/model_routing_config.json` under the backend. Specifies the generator and critique model pairing.
- **`--continuous`**: Runs continuously for the duration, automatically pausing on quota limits and checking hourly until quota recovers.
- **`--duration-hours`**: Duration for the run.
- **`--start-page` / `--section`** (optional): Start or bound processing to specific pages (e.g. `--start-page 10b` or `--section 2a`).
- **`--talmud-only`** (optional): Restrict processing to Talmud masechtot when running across `all` books.
- **`--parallel <N>` / `--concurrency <N>`** (optional): Run `N` comment translation conversations concurrently (requires a positive integer). Each conversation buffers to its own temp log, flushes under a lock on completion, and emits watchdog warnings if a conversation appears stuck or slow (`--stuck-threshold-seconds`, `--slow-threshold-seconds`).

## 2. Antigravity Execution Flags

When running from Antigravity:
- **`BypassSandbox: true`**: Required for LLM CLI and GitHub remote operations.
- **`IsDaemon: true`** with `WaitMsBeforeAsync: 8000`: Allows long-running translation to execute in the background without blocking conversation turns.

## 3. Outputs, Worktree Management & Parallel Runs

- **Outputs**: Saves interwoven modern Hebrew edits to `precomputed/rashi_tosafot_modern_hebrew/<Book>/<Page>.json`. When the task detects a genuine error in an existing English translation, it records `englishCorrection`, updates `precomputed/ai_additions/<Book>/<Page>.json` as `status: "pending"`, and highlights every modified English translation in the PR title, description, and batch comment.
- **Direct Commits & PRs**: The runner commits and pushes pending candidates directly within its active worktree to its own branch and creates/updates a PR for that branch.
- **Parallel Safety**: Multiple translation runs can execute concurrently in separate worktrees without collisions.

## 4. Graceful Stopping & PR Creation

To stop a running runner early, terminate all active agents, commit/push all pending candidates, and create or update the PR:
- Send `SIGINT` to the process:
  ```bash
  kill -INT <PID>
  ```
- The runner will:
  1. Immediately terminate any active LLM agent processes
  2. Create/update the GitHub PR.
  3. Exit cleanly with status 0.
- Sending a second signal while shutdown/push is in progress forces an immediate exit.
