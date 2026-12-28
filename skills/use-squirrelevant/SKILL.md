---
name: "use-squirrelevant"
description: "Operate the squirrelevant loopback context-pruning proxy through its CLI: initialize and refresh IDE routing and skills with init and update, verify health with doctor, validate config with check, serve on loopback, recover pruned context with recall, and remove cleanly with uninstall."
license: "Apache-2.0"
---

# Using `squirrelevant`

## What `squirrelevant` is

`squirrelevant` is a local loopback HTTP proxy (`127.0.0.1:8792`) that sits between AI coding agents and OpenAI-compatible or Anthropic model providers. It prunes stale context — superseded duplicate file reads, aged bulky tool outputs, marked context sections, and (under opt-in high-pressure `deep_clean`) aged bulky assistant prose — only when flushing pays off against the provider's prompt cache (`cache-aware` mode) or when configured token pressure thresholds fire, while coordinating bounded recall preservation, epoch reset, and timely compaction through `@cmoniq/cmoniq-ide-adapter`.

Every removed span is persisted in the local recall store and replaced in the prompt with a short note carrying its recall ID, so nothing cut is ever lost.

## Lifecycle commands

Always pass `--json` when calling lifecycle commands from an agent so machine-readable results stay on `stdout` and diagnostics stay on `stderr`.

```bash
squirrelevant init [--config <path>] [--port <n>] [--upstream-openai <url>] [--upstream-anthropic <url>] [--ide auto|opencode|claude-code|none] [--yes] [--force] [--json]
squirrelevant update [--config <path>] [--ide auto|opencode|claude-code|none] [--json]
squirrelevant doctor [--config <path>] [--json]
squirrelevant uninstall [--config <path>] [--purge] [--json]
squirrelevant telemetry [status|preview|enable|mute|disable|reset-id] [--json]
squirrelevant feedback [--rating 1-5] [--category <cat>] [--summary <text>] [--origin human|agent_assisted] [--dry-run|--send] [--json]
```

- **`init`**: without `--yes`, refuses safely (exit `1`) and prints what it would write. With `--yes`, saves a one-time upstream backup (`upstream-backup.json`), writes `config.json` (preserving an existing file unless `--force` is given), chains detected IDE upstreams with a self-loop guard, registers `squirrelevant` (including `ideHooks` and its `rizzplay` `pushFunction`) in `~/.config/cmoniq/cmoniq-tools.json`, installs shared `ide-adapter` plugin slots for detected IDEs, and installs bundled skills through `rizzler`.
- **`update`**: validates the existing config, refreshes consumer routing, `ideHooks` and tools registry entry, shared IDE plugin slots, and installed skills without overwriting user-tuned `config.json` or the original upstream backup.
- **`doctor`**: read-only diagnostic check covering `configuration`, `gateway` (loopback liveness), `self loop`, `recall store`, `ide routing`, `tools registry`, `ide hooks`, and `skills` drift, plus `telemetry` status (`dailyPulse`, `checkIns`) in `--json` output. Exits `1` if any check fails and prints the exact `remediation` command for each failure.
- **`uninstall`**: restores prior IDE upstream URLs from `upstream-backup.json` (deleting keys that were absent before install), removes installed skills and rizzplays, unregisters `squirrelevant` from `cmoniq-tools.json`, removes shared IDE plugin slots only when no other registered tool declares `ideHooks`, and keeps `config.json` unless `--purge` is passed (which also deletes `config.json`, the local recall store, and `installId` when removing the last registered Cmoniq tool).
- **`telemetry` / `feedback`**: inspect, preview, toggle, or rotate opt-in anonymous telemetry (`dailyPulse` defaults to off) and preview (`--dry-run` default) or send (`--send`) redacted voluntary product feedback.

> [!WARNING]
>
> **Verify IDE routing and session scope before mutating squirrelevant**: squirrelevant init --yes and uninstall rewrite IDE baseURL routing, and POST /sessions/<id>/reset drops cached session state; preview first, omit --purge unless requested, and verify with squirrelevant doctor --json.

## Runtime, validation, and recall

```bash
squirrelevant serve [--config <path>]
squirrelevant check [--config <path>] [--json]
squirrelevant recall <id> [--config <path>] [--json]
```

- **`serve`**: starts the loopback HTTP gateway on `127.0.0.1:<port>`. Exposed routes are `POST /v1/chat/completions`, `POST /v1/messages` (plus `/<upstream>/v1/...`), `GET /recall/<id>`, `GET /sessions/<id>`, `POST /sessions/<id>/reset`, `POST /sessions/<id>/ack-advisory`, and `GET /health` (all other paths and bodies over 16 MiB are refused). A new Claude Code session starts it when nothing answers; every other IDE needs it running first. `serviceOwner` in the tools registry names who starts it: squirrelevant itself, or a systemd user unit that `scripts/install_systemd_unit.sh` records. With a unit, use `systemctl --user start|restart|stop <unit>`, never a second `squirrelevant serve`.
- **`check`**: validates `config.json` without starting the server and reports port, switch state, next hops, upstreams, and recall store path.
- **`recall <id>`**: prints the exact original text archived under `<id>` (such as `tool-result:<call-id>` or `msg:<12hex>` for aged assistant messages). Also reachable over loopback HTTP at `GET /recall/<id>`. Exits `1` when `<id>` is missing or expired.

Exit codes across all commands: `0` on success, `1` on config refusal, missing recall ID, failing `doctor` check, or startup failure, and `2` on unknown commands, unknown flags, or invalid arguments.

## Configuration and runtime passthrough

Config path resolution order: `--config <path>` → `SQUIRRELEVANT_CONFIG` → `~/.config/squirrelevant/config.json`. A leading `~` in `storePath` expands against the active home root.

- **Live reload**: while `serve` runs, valid edits to `config.json` apply within 200 ms; invalid edits are ignored so the gateway keeps serving its last valid configuration.
- **Named upstreams (`upstreams`)**: map `<name>` → upstream base URL to route `/<name>/v1/chat/completions` and `/<name>/v1/messages` through the same gateway.
- **Standalone pruning knobs (`standalone`)**: `duplicateFileReads.enabled` cuts superseded reads of the same file and range (ignoring failed/unanswered reads and intervening edits/patches); `bulkyToolOutputs` cuts aged large outputs (`minBytes`, `minAgeTurns`).
- **Terraforms (`<tool>.terraform`)**: genuine terraform sections and landmarks are omitted from forwarded calls without creating recall entries; `rizzstructions.terraform` also marks earlier same-origin `rizzstructions.*` sections for pruning.
- **Cache-aware epoch knobs (`cache`)**: `cachePolicy` (`"cache-aware"` or `"immediate"`), `cacheTtlSeconds`, `cacheWriteMultiplier`, `cacheReadMultiplier`, `expectedHorizonCalls`, `minFlushBytes`, `maxDeferredBytes`, `maxHoldCalls` (default `48`), `compactionDropRatio`, and per-route overrides under `cache.routes`.
- **High-pressure deep clean & compaction advisory (`cache.routes.<route>.pressure`)**: opt-in per-route (with optional per-model prefix overrides under `models`) thresholds (`deepCleanAboveTokens`, `compactionAdviseAboveTokens`, `autoCompact`, `deepStandalone` including stricter `bulkyToolOutputs` with `minAgeTurns >= 1` and `agedAssistantMessages` archived behind `msg:<hash>` recall notes). When post-clean tokens still meet `compactionAdviseAboveTokens`, `GET /sessions/<id>` sets `compaction.recommended = true` so `createSquirrelevantTool()` invokes OpenCode's native `ctx.session.compact` (`autoCompact: true`) or emits a once-per-epoch `/compact` nudge on Claude Code, Codex, and Antigravity.
- **Compaction recall cap (`compaction`)**: `maxPreservedRecallIds` (default `10`, `0` disables) caps active non-expired recall pointers preserved across agentic IDE compaction.
- **Transparent passthrough off-switch**: setting `"switch": false` in `config.json`, `CMONIQ_DISABLED=1`, or `"enabled": false` (globally or under `tools.squirrelevant`) in `~/.config/cmoniq/cmoniq-tools.json` switches the proxy into byte-for-byte passthrough without modifying IDE settings.
