---
name: rsi_clone_and_run
description: Guide for cloning talmud.page, checking out the cached_outputs submodule on remote environments (such as Google Colab or remote GPU instances), installing dependencies, and launching RSI translation runs.
metadata:
  version: 1.0.0
---

# RSI Clone & Run Runbook

Use this skill when preparing and launching agentic runs in new environments.

Once the environment is cloned and dependencies are set up, see the default RSI skill [continuous-rsi-agent](../continuous-rsi-agent/SKILL.md) for detailed invocation flags, runtime options, and graceful shutdown controls.

---

## 1. GitHub Authentication (Private Submodule)

The main repository is public, but the cached API responses live in a private submodule:
- Main repository: `https://github.com/ronshapiro/talmud.page.git`
- Cached outputs repository: `https://github.com/ronshapiro/talmud.page-cached_outputs.git`

To check out the submodule on a remote machine (like Colab), configure GitHub credentials using a personal access token (`GITHUB_TOKEN` or `GH_TOKEN` with `repo` read access) or authenticate via GitHub CLI:

```bash
# If using a GitHub token (e.g. in Colab notebook or environment):
git config --global url."https://${GITHUB_TOKEN}@github.com/".insteadOf "https://github.com/"

# Or interactively via GitHub CLI:
gh auth login
```

---

## 2. Clone Repository & Check Out Submodule

Clone the main repository and initialize the `cached_outputs` submodule.

> [!IMPORTANT]
> The `cached_outputs/api_request_handler/` directory must be populated for translation candidate discovery and context fetching to work without live Sefaria API hits.

---

## 3. Install Node.js Dependencies

```bash
npm ci    # or npm install
```

---

## 5. Launch Continuous RSI Translation

Launch the continuous translation runner using the CLI:

### Running with Antigravity (`agy`) Cloud Backend

```bash
npx ts-node rsi_orchestrator/rashi_tosafot_translation_cli.ts all \
  --backend agy \
  --continuous \
  --duration-hours 24
```

### Running with Claude Backend

```bash
npx ts-node rsi_orchestrator/rashi_tosafot_translation_cli.ts all \
  --backend claude \
  --model-config sonnet-5.5 \
  --continuous \
  --duration-hours 24
```

---

## 6. Next Steps & Default RSI Skill

For comprehensive details on:
- Targeting specific tractates or starting pages (`--start-page`, `--section`, book aliases)
- Antigravity execution flags (`BypassSandbox: true`, `IsDaemon: true`)
- Worktree management and parallel runs
- Graceful shutdown signals (`SIGINT`, `SIGTERM`, `SIGUSR1`) and automatic GitHub PR creation

Refer to the default RSI runbook:
👉 **[continuous-rsi-agent](../continuous-rsi-agent/SKILL.md)**
