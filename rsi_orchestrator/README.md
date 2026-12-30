# RSI orchestrator

Self-hosted scripts for the recursive self-improving content agent — see
`RecursiveSelfImprovingAgentPlan.md` at the repo root for the full plan. These run on this
machine (not a separate server, not Managed Agents), authenticated the same way interactive
Claude Code already is here, so usage draws on the existing subscription rather than metered API
billing.

## What's here today

- `agent_runner.ts` — headless agent runner interface wrapping `claude` (`claude -p`) and `agy`
  (`agy -p`). Exported as an injectable function so callers can substitute a fake in tests. Returns the
  response text plus the canonical model ID and cost the CLI reports, so generation records can
  capture what actually ran (needed for Phase 4's model-routing learning).
- `triage_suggestions.ts` — reads open `rsi-suggestion`-labeled GitHub issues (filed via the
  suggestion box in the app UI), has Claude assess each one's feasibility against the current
  codebase, and posts that assessment as an issue comment. **It stops there** — it does not yet
  scaffold a new task type or open a PR. That auto-implement step needs a settled task-type config
  format across more than one task type first; building it now would have nothing real to
  scaffold against. Until then, this gives you a triaged, annotated backlog to act on manually.
- `rsi_task_types.ts` + `rsi_task_engine.ts` + `commentary_candidates.ts` + `precomputed/page_record_store.ts` — the
  generic RSI task framework. Orchestrates queueing, sequential/parallel execution (`work_queue.ts`),
  isolated temp-file logging and stuck/slow watchdogs (`parallel_logger.ts`), model routing,
  long-thread sessions (`long_thread_session.ts`), bounded generate → validate → optional self-critique
  retry loops, continuous 24h quota pacing, two-phase signal handling (`signal_handler.ts`),
  generation-record staleness/needs-human tracking, context usage logging, and PR commits/highlights
  (`commit_pending.ts`). Adding a new task of this shape only requires defining an
  `RsiTaskDefinition<TCandidate, TOutput>` (prompts, parsing, optional deterministic validator /
  critique, candidate discovery, and persistence) and registering it in `task_registry.ts`.
- `task_registry.ts` + `task_cli.ts` + `run_task_cli.ts` — central registry and shared CLI runner
  for every registered RSI task (`npx ts-node rsi_orchestrator/run_task_cli.ts --list-tasks` or
  `npx ts-node rsi_orchestrator/run_task_cli.ts <taskType> <BookName|all> [flags...]`). Kept
  separate from core task modules because `yargs` is ESM-only and breaks under Jest.
- `rashi_tosafot_translation.ts` + `rashi_tosafot_translation_cli.ts` — the first content-generation
  task type (`rashi_tosafot_translation`), replacing `precomputed/sugya_prompt_client.ts`
  (Gemini-based; left in place, unused). Translates and punctuates Rashi/Tosafot comments into
  English + punctuated Hebrew (`precomputed/ai_additions/<Book>/<Page>.json`). Requires
  `cached_outputs/api_request_handler/` to be populated for that book first
  (`npx ts-node cache_all_api_requests.ts`).
- `rashi_tosafot_modern_hebrew.ts` + `rashi_tosafot_modern_hebrew_cli.ts` — secondary Rashi/Tosafot
  task (`rashi_tosafot_modern_hebrew`) generating Steinsaltz-style interwoven modern Hebrew
  translations saved to `precomputed/rashi_tosafot_modern_hebrew/<Book>/<Page>.json` (vocalizing
  every source word with expanded ראשי תיבות, while leaving expansions/explanations unvocalized
  unless ambiguous or an obscure term from the text). Receives the existing punctuated Hebrew and
  English from `precomputed/ai_additions/` as reference context and stays close to the English; when
  it detects a genuine error in the existing English, it records `englishCorrection`, updates
  `precomputed/ai_additions/` as `status: "pending"`, and calls out every modified English
  translation loudly in the PR title, PR description, and batch comment.
- `context_fetch.ts` + `context_fetch_cli.ts` — the only tool a task-type headless call may use
  beyond its initial prompt (a compact page skeleton — see `page_skeleton.ts` — plus the target
  text and worked examples). Narrow and ref-addressed on purpose: an earlier version pointed
  Claude at the raw cached page file and general `Read`/`Grep`/`Glob` access, which real runs
  showed leads to expensive wandering across unrelated books looking for calibration examples
  (see `RSIAgentDesignRetrospective.md`). `context_fetch_cli.ts get-refs '["ref", ...]'` /
  `get-neighbors <ref>` / `get-prior-sugyot <ref>` are size-capped and log exactly which refs were
  requested — that log is what auto-populates a generation record's `dependsOn` (see
  `extractRequestedRefs`), rather than relying on the model to self-report it.
- `signal_handler.ts` — graceful process shutdown coordinator for RSI runners. Intercepts OS signals,
  draining the active comment on first `SIGINT` before committing/pushing PR work and exiting cleanly,
  and immediately cancelling active agent child processes via `agent_runner.ts` and forcing exit
  on a second `SIGINT` (or immediate-stop signals).
- `precomputed/rsi_state/triage_log.json` (created on first run) — tracks which issue numbers have
  already been triaged, so re-running doesn't re-comment on the same issue.
- `precomputed/rsi_state/model_routing.ts` + `model_routing_config.json` — per-task-type model
  choice (`generateModel`/`critiqueModel`), read instead of a hardcoded constant so a future
  routing tuner (Phase 4 — not built yet) can propose changes here from logged outcomes. A task
  type with no entry throws rather than silently falling back to a default — uncontrolled model
  selection is exactly what went unnoticed in PR #54's real runs until someone happened to inspect
  a generation record. Note the config file is named `model_routing_config.json`, not
  `model_routing.json` — sharing a basename with the `.ts` module makes Node's extensionless
  `require`/`import` resolve to the `.json` file instead of the module, silently shadowing every
  export (hit this for real while building it).
- `precomputed/rsi_state/budget.ts` + `budget_config.json` — the human-driven schedule: per task
  type, `enabled`/`maxCallsPerRun`/`maxCallsPerDay`/`priority`, plus a top-level `pausedUntil`
  kill switch. Hand-edit this file to turn a task type on/off or change its caps — no code change
  needed. Ships with every task type `enabled: false`, matching the "not wired in on purpose until
  you deliberately turn it on" stance below.
- `status_cli.ts` (`npx ts-node rsi_orchestrator/status_cli.ts`) — the read side of the budget
  loop: today's/this week's call counts and cost per task type against `budget_config.json`'s
  caps, and whether anything is currently paused. Check this before enabling a task type, raising
  a cap, or pausing everything ahead of unrelated Claude Code work. `status_cli.ts context
  [--since YYYY-MM-DD] [--task <taskType>]` instead prints per-model context_fetch usage for
  generate calls (`context_usage_report.ts`): how often calls fetch, refs per fetch, and how many
  refs land off the target's page, off its book, or on the tractate's first pages. Run it with
  `--since` set to the date of a prompt change to see whether the change reduced wasted fetches.
- `prompts/*.md` — the translation task's prompts, as markdown templates rendered by
  `prompt_template.ts`. Each line break in a file is a line break in the prompt, `{{param}}` is
  filled in by the caller, and a line holding only an empty param is dropped. Edit these to change
  what the agent is told; the leading `<!-- -->` comment in each lists its params.
- `schedule_runner.ts` — the actual scheduled-run entrypoint. Each invocation ("tick") reads
  `budget_config.json`, and for every enabled/under-cap/unpaused task type runs one bounded batch
  (capped by `maxCallsPerRun` and the remaining daily budget), then stops — never an open-ended
  run. See "Scheduling" below for wiring this into launchd.

- **In-page review (Phase 3, translation only)** — `rashi_tosafot_translation.ts` now writes every
  generated candidate with `status: "pending"` (see `precomputed/ai_edits.ts`) instead of shipping
  it live. Pending content still renders to every site visitor, badged as pending — only the
  approve/edit/reject action is gated. A reviewer visits any page with `?rsiReviewKey=<secret>`
  once; the client persists it (`js/rsiReviewKey.ts`) and shows Approve/Edit/Reject controls
  (`js/RsiReviewControls.tsx`) on every pending comment from then on. Those controls call
  `POST /api/rsi-review-decision` (`express.ts`), which checks the key against `RSI_REVIEW_KEY`
  and opens a PR via the GitHub REST API (`rsi_review_pr.ts` — no git checkout needed; see that
  file for how). Decisions batch **per reviewer**: each browser remembers its own last-known-open
  PR number (`rsiReviewPrNumberPreference`) and sends it along as `knownPrNumber`; the server
  reuses that specific PR (if still open) rather than opening a new one per click, but two
  reviewers batching at the same time never share a branch, since each only ever reuses a PR it
  was itself handed back. Merging a PR is what closes that reviewer's current batch; their next
  decision after that starts a fresh one. A reviewer also enters a name/email once
  (`rsiReviewerIdentityPreference`, prompted via a modal on first use), included in every
  PR/commit this flow creates for attribution — self-reported, not verified, since this codebase
  has no login system. **Requires two env vars set in the deployment environment**, neither
  committed anywhere: `CREATE_ISSUE_ACCESS_TOKEN` (already required above, `repo`-scoped) and
  `RSI_REVIEW_KEY` (a secret string of your choosing — this is the value you put in the
  `?rsiReviewKey=` link). Segmentation-audit review (writing to
  `precomputed/segmentation_overrides.ts` instead of `ai_edits.ts`) is a deliberate fast-follow,
  not built yet — see the RSI Phase 3 plan.

## Running manually

```sh
npx ts-node rsi_orchestrator/triage_suggestions.ts
npx ts-node rsi_orchestrator/run_task_cli.ts --list-tasks
npx ts-node rsi_orchestrator/rashi_tosafot_translation_cli.ts Zevachim --section 2a --limit 2
npx ts-node rsi_orchestrator/rashi_tosafot_translation_cli.ts Zevachim --section 2a --parallel 4
npx ts-node rsi_orchestrator/rashi_tosafot_translation_cli.ts Zevachim --start-page 10b --continuous --duration-hours 24 --concurrency 4
npx ts-node rsi_orchestrator/rashi_tosafot_modern_hebrew_cli.ts Berakhot --section 2a --limit 2
npx ts-node rsi_orchestrator/run_task_cli.ts rashi_tosafot_modern_hebrew Berakhot --section 2a --parallel 4
npx ts-node rsi_orchestrator/status_cli.ts
npx ts-node rsi_orchestrator/status_cli.ts context --since 2026-10-21
npx ts-node rsi_orchestrator/schedule_runner.ts   # honors budget_config.json — no-ops if nothing
                                                   # is enabled/unpaused/under its daily cap
```

## Adding a new RSI task

1. Create a storage helper with `new PageRecordStore<MyRecord>("precomputed/my_task")` (or reuse an
   existing store) and add prompt template(s) under `rsi_orchestrator/prompts/`.
2. Define an `RsiTaskDefinition<TCandidate, TOutput>` in `rsi_orchestrator/<my_task>.ts`:
   - `taskType`, `description`, `promptVersion`, `managedOutputPaths`
   - `listCandidates`, `isFresh` (via `checkGenerationRecordFreshness`), `getSourceText`
   - `buildGenerationPrompt`, `parseGenerationOutput`, optional `validateOutput`, optional
     `buildCritiquePrompt`, `saveOutput`, and optional `formatPrHighlights`
3. Register the task in `rsi_orchestrator/task_registry.ts` (and optionally add a disabled entry in
   `precomputed/rsi_state/budget_config.json` and ignore its output directory in `.gcloudignore` /
   `.github/workflows/deploy-gcp.yml`). It immediately works with `run_task_cli.ts`,
   `schedule_runner.ts`, `status_cli.ts`, parallel execution, continuous quota pacing, signal
   handling, and automated PRs.

Requires the `gh` CLI authenticated with access to `ronshapiro/talmud.page` (already true on this
machine) and the `claude` CLI logged in (already true, since this reuses that login).

## Scheduling (not installed — do this deliberately)

This is not wired into cron/launchd yet on purpose: it's the kind of thing that should be turned
on deliberately, since it'll consume Claude usage and post to GitHub on a recurring, unattended
schedule. macOS launchd (not cron) is the right tool here — it survives sleep/wake better and
doesn't silently no-op if the machine was asleep at the scheduled time the way cron can. Example
plist for a daily run at 3am, once you're ready to turn it on:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>page.talmud.rsi-triage</string>
  <key>ProgramArguments</key>
  <array>
    <string>/Users/ronsh/.nvm/versions/node/v24.18.1/bin/npx</string>
    <string>ts-node</string>
    <string>rsi_orchestrator/triage_suggestions.ts</string>
  </array>
  <key>WorkingDirectory</key>
  <string>/Users/ronsh/talmud.page</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/Users/ronsh/.nvm/versions/node/v24.18.1/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>StartCalendarInterval</key>
  <dict>
    <key>Hour</key>
    <integer>3</integer>
    <key>Minute</key>
    <integer>0</integer>
  </dict>
  <key>StandardOutPath</key>
  <string>/tmp/rsi-triage.log</string>
  <key>StandardErrorPath</key>
  <string>/tmp/rsi-triage.log</string>
</dict>
</plist>
```

To install: save as `~/Library/LaunchAgents/page.talmud.rsi-triage.plist`, then
`launchctl load ~/Library/LaunchAgents/page.talmud.rsi-triage.plist`. `WorkingDirectory` and the
`node`/`npx` path should point at wherever the real (non-worktree) checkout of this repo lives on
this machine — adjust before installing.

For content generation, the equivalent plist would point `ProgramArguments` at
`rsi_orchestrator/schedule_runner.ts` instead, on a more frequent interval (e.g. every 30–60
minutes, not once a day — see `schedule_runner.ts`'s module doc for why short ticks are
deliberate). Unlike the triage plist, this one is safe to install even before you're ready to use
it: `budget_config.json` ships with every task type `enabled: false`, so a scheduled tick is a
no-op until you hand-edit that file to turn one on.
