<!-- generated: public-kit.docs-breadcrumb -->
<p align="left">
  <img src="../assets/icon.svg" alt="squirrelevant" width="28" height="28" align="absmiddle" />
  &nbsp;&nbsp;
  <a href="../README.md">README</a> &nbsp;/&nbsp; <strong>Quickstart</strong> &nbsp;/&nbsp; <a href="reference.md">Technical Reference</a> &nbsp;/&nbsp; <a href="../llms.txt"><code>llms.txt</code></a>
</p>
<!-- /generated -->

# squirrelevant Quickstart

Trim stale context from AI coding-agent sessions **without breaking provider prompt caches** — and recover any pruned block losslessly by ID in under five minutes.

---

## Why squirrelevant

Long coding-agent sessions re-send the same source files and bulky terminal logs dozens of times. Naively deleting old messages mid-session invalidates your provider's cached prompt prefix and can cost *more* than keeping the noise.

**squirrelevant** runs locally on `127.0.0.1` between your coding agent and your OpenAI-compatible or Anthropic upstream:

- **Waits for break-even** — holds newly eligible cuts while the provider's prompt cache is warm and flushes them only when read savings beat the rewrite cost.
- **Works standalone** — cuts superseded file reads and aged bulky tool outputs from the first run, with zero prompt instrumentation required.
- **Never loses data** — archives every pruned payload locally so you or your agent can recover it verbatim with `squirrelevant recall <id>`.
- **100% reversible** — backs up your prior `baseURL` / proxy settings before chaining and restores them verbatim on `squirrelevant uninstall`.

> [!IMPORTANT]
> `squirrelevant init` turns cuts on right away: it writes `"switch": true` with the `cache-aware` policy and both standalone rules enabled. To watch the routing first, set `"switch": false` in the config — the gateway then passes every call through untouched until you switch it back on (recipe 1).

---

## 5-Minute Install

Requires **Node.js >= 22.19**.

```bash
# 1. Install the CLI
npm install -g @cmoniq/cmoniq-squirrelevant

# 2. Write config, save a reversible upstream backup, chain detected IDEs, and install bundled skills
squirrelevant init --yes

# 3. Validate the active config
squirrelevant check --json

# 4. Start the loopback proxy (Claude Code starts it again by itself after a reboot; other IDEs need it running first)
squirrelevant serve &

# 5. Verify config, self-loop guard, recall store, IDE routing, skills, and live loopback proxy
squirrelevant doctor --json
```

<details>
<summary><strong>Optional <code>init</code> flags</strong> (custom port, explicit upstream URLs, target IDE)</summary>

| Flag | Purpose |
| :--- | :--- |
| `--port <n>` | Bind a custom loopback port (default: `8792`) |
| `--upstream-openai <url>` | Set an explicit OpenAI-compatible next hop |
| `--upstream-anthropic <url>` | Set an explicit Anthropic Messages next hop |
| `--ide auto\|opencode\|claude-code\|none` | Target one IDE, or `none` to write only the gateway config |
| `--config <path>` | Write config to a custom path (default: `~/.config/squirrelevant/config.json`) |
| `--force` | Overwrite an existing config file |

</details>

---

## Copy-Paste Agent Prompt

> [!TIP]
> Prefer letting your coding agent handle setup? Paste this prompt verbatim — every command returns deterministic `--json` output on `stdout`:

```text
Install and initialize @cmoniq/cmoniq-squirrelevant.
Run `squirrelevant init --yes --json`, then `squirrelevant check --json`, start `squirrelevant serve` in the background, and run `squirrelevant doctor --json`.
Report any failing doctor check with its exact remediation command, and confirm the loopback port and chained upstream URLs.
```

---

## Core Recipes

### 1. Pause or tune pruning

`init` writes `~/.config/squirrelevant/config.json` with cuts on. Change the fields below **inside that file** (the snippet shows only them; every other field stays as `init` wrote it) — the running proxy hot-reloads valid changes within **200 ms**. To pause every cut (pass-through), set the switch off; to cut bulky tool outputs earlier or later, change their thresholds (defaults shown):

```json
{
  "switch": false,
  "standalone": {
    "bulkyToolOutputs": {
      "enabled": true,
      "minBytes": 2048,
      "minAgeTurns": 3
    }
  }
}
```

Validate your changes anytime without restarting:

```bash
squirrelevant check --json
```

### 2. Recall a pruned payload

Every cut leaves a compact note in the conversation naming its ID (for example `tool-result:<tool-call-id>`). Fetch the full original text via CLI or HTTP:

```bash
# CLI (plain text or machine-readable JSON)
squirrelevant recall <id>
squirrelevant recall <id> --json

# Loopback HTTP endpoint
curl -s http://127.0.0.1:8792/recall/<id>
```

### 3. Guided compaction for OpenCode with cheaper models

When running **OpenCode** with smaller or cheaper models (such as MiniMax, Qwen, DeepSeek, or Haiku-class models), reasoning quality degrades much earlier as context grows than with flagship 1M-context models — and those models benefit from tighter, guided compaction timing instead of waiting passively for an 80% emergency cutoff.

Add an explicit `pressure` block under `cache.routes` to combine **one lossless deep clean** (stricter tool-output pruning + aged bulky assistant messages replaced with short previews behind `msg:<hash>` recall notes) with **automatic programmatic compaction** in OpenCode (`autoCompact: true` via `@cmoniq/cmoniq-ide-adapter`'s `trigger-compaction` action) only when deep pruning cannot bring tokens back below the ceiling:

```json
{
  "cache": {
    "cachePolicy": "cache-aware",
    "routes": {
      "/v1/chat/completions": {
        "pressure": {
          "deepCleanAboveTokens": 120000,
          "compactionAdviseAboveTokens": 145000,
          "autoCompact": true,
          "deepStandalone": {
            "duplicateFileReads": { "enabled": true },
            "bulkyToolOutputs": { "enabled": true, "minBytes": 512, "minAgeTurns": 1 },
            "agedAssistantMessages": { "enabled": true, "minBytes": 4096, "minAgeTurns": 6, "previewChars": 240 }
          }
        }
      },
      "/anthropic/v1/messages": {
        "pressure": {
          "deepCleanAboveTokens": 700000,
          "compactionAdviseAboveTokens": 780000,
          "autoCompact": false,
          "models": {
            "claude-haiku": { "deepCleanAboveTokens": 140000, "compactionAdviseAboveTokens": 160000 }
          }
        }
      }
    }
  }
}
```

On **OpenCode** (`autoCompact: true`), `squirrelevant`'s IDE hook calls OpenCode's native `ctx.session.compact` cleanly at the idle/turn boundary once lossless pruning is exhausted. On **Claude Code, Codex, and Antigravity**, hooks cannot trigger compaction programmatically, so `squirrelevant` falls back automatically to a single once-per-epoch `/compact` nudge.

> [!TIP]
> **Calibrate thresholds to your real compaction ceiling:** Inspect `tokens_in + cache_read_tokens` right before compaction in `~/.local/state/cmon-logging/squirrelevant/` and set `deepCleanAboveTokens` ~20–25% below your IDE's actual auto-compact ceiling (for example `280000` / `340000` when Claude Code auto-compacts around `~367k`, or `700000` / `780000` on a full 1M auto-compact tier). Because `config.json` hot-reloads within 200 ms, you can tune thresholds live without restarting the gateway.

### 4. Clean uninstall (restores prior IDE settings)

```bash
# Restore prior IDE upstreams from backup, remove installed skills, and unregister the tool (keeps config)
squirrelevant uninstall --json

# Restore prior IDE upstreams and delete the squirrelevant config and recall store too
squirrelevant uninstall --purge --json
```

<details>
<summary><strong>Run as a background systemd user service (Linux)</strong></summary>

From a clone of the repository (the script is not part of the npm package):

```bash
scripts/install_systemd_unit.sh --config ~/.config/squirrelevant/config.json
```

Pass `--print-unit` to inspect the generated unit first, or `--no-start` to write it without starting.

The script records the unit as the owner of the proxy, so Claude Code and `wotter` ask systemd to start it and never start a second one. Pass `--remove` to stop and delete the unit. If you wrote your own unit, [record it as the owner](reference.md#service-owner).

</details>

<!-- generated: public-kit.docs-footer -->
---

<p align="center">
  <a href="reference.md"><strong>Next: Technical Reference &rarr;</strong></a>
  <br /><br />
  <img src="../assets/cmoniq-wordmark.svg" alt="Cmoniq" height="20" />
</p>
<!-- /generated -->
