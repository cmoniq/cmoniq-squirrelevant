<!-- generated: public-kit.docs-breadcrumb -->
<p align="left">
  <img src="../assets/icon.svg" alt="squirrelevant" width="28" height="28" align="absmiddle" />
  &nbsp;&nbsp;
  <a href="../README.md">README</a> &nbsp;/&nbsp; <a href="quickstart.md">Quickstart</a> &nbsp;/&nbsp; <strong>Technical Reference</strong> &nbsp;/&nbsp; <a href="../llms.txt"><code>llms.txt</code></a>
</p>
<!-- /generated -->

# squirrelevant Technical Reference

Authoritative specification of `@cmoniq/cmoniq-squirrelevant` — HTTP routes, CLI commands, JSON configuration, cache-aware epoch economics, standalone pruning rules, recall store, structured logging, systemd service, and TypeScript exports.

<!-- generated: public-kit.reference-jump -->
> **Jump to:** [HTTP Routes](#http-routes) · [Command-Line Interface](#command-line-interface) · [Configuration File](#configuration-file) · [Cache-Aware Epoch Knobs (cache)](#cache-aware-epoch-knobs-cache) · [Standalone Pruning Rules (standalone)](#standalone-pruning-rules-standalone) · [Recall Store](#recall-store) · [Structured Logging](#structured-logging) · [Systemd User Service](#systemd-user-service) · [Build & Test (From Source)](#build--test-from-source) · [TypeScript Library Surface](#typescript-library-surface)
<!-- /generated -->

---

## HTTP Routes

The gateway binds exclusively to loopback (`127.0.0.1`). Requests exceeding **16 MiB** or targeting any other path are refused.

| Route | Behavior |
| :--- | :--- |
| `POST /v1/chat/completions` | Forwards OpenAI-compatible chat completion calls to the configured next hop after context control |
| `POST /v1/messages` | Forwards Anthropic Messages API calls to the configured next hop after context control |
| `POST /<upstream>/v1/chat/completions`, `POST /<upstream>/v1/messages` | Forwards calls to the named entry in `upstreams[<upstream>]` after context control |
| `GET /recall/<id>` | Returns the original text stored under `<id>` from the local recall store |
| `GET /sessions/<id>` | Returns live prompt tokens, held cuts, compaction advisory state, TTL-verified `activeRecallIds`, and lifetime per-`(nextHop, model)` token `usage` totals for `<id>` (`SRQ-SRT-023`) |
| `POST /sessions/<id>/reset` | Clears in-memory epoch, recall, and advisory state for `<id>` after IDE compaction |
| `POST /sessions/<id>/ack-advisory` | Marks the current epoch's compaction advisory acknowledged so IDE hooks fire at most once per epoch |
| `GET /health` | Returns `200` JSON liveness status (`{ ok, status, service, switched, uptimeSeconds }`) without logging a model-call outcome |

---

## Command-Line Interface

```text
squirrelevant serve [--config <path>]                                  serve the gateway on the loopback interface
squirrelevant check [--config <path>] [--json]                         check the configuration and print what it would do
squirrelevant recall <id> [--config <path>] [--json]                   print what the control cut under that id
squirrelevant init [--config <path>] [--port <n>] [--upstream-openai <url>] [--upstream-anthropic <url>] [--ide auto|opencode|claude-code|none] [--yes] [--force] [--json]
                                                                       chain existing IDE upstreams through squirrelevant, write config + backup, register IDE hooks, and install bundled skills
squirrelevant update [--config <path>] [--ide auto|opencode|claude-code|none] [--json]
                                                                       refresh consumer routing, IDE hooks, bundled skills, and tools registry without overwriting config
squirrelevant uninstall [--config <path>] [--purge] [--json]           restore prior IDE upstreams from backup, remove bundled skills and unused IDE plugin slots, and remove tools registry entry (`--purge` also deletes config and recall store)
squirrelevant doctor [--config <path>] [--json]                        verify config, loopback reachability, self-loop absence, recall store, IDE routing, tools registry, IDE hooks, and bundled skills
squirrelevant telemetry [status|preview|enable|mute|disable|reset-id] [--json]
                                                                       inspect, preview, enable, mute, disable, or rotate optional anonymous telemetry (`dailyPulse` defaults to off)
squirrelevant feedback [--rating 1-5] [--category <cat>] [--summary <text>] [--origin human|agent_assisted] [--dry-run|--send] [--json]
                                                                       preview (default) or send redacted voluntary product feedback
squirrelevant help                                                     print usage
squirrelevant version                                                  print version
```

### CLI Contract & Exit Codes

- `--help` / `-h` prints usage for the current command level and exits `0`.
- Unknown commands or flags are refused with the unrecognized token, nearest match, and exact usage hint.
- With `--json`, `check`, `recall`, `init`, `update`, `uninstall`, and `doctor` write a single machine-readable JSON document to `stdout` while keeping diagnostics on `stderr`.
- **Config path resolution order:** `--config <path>` / `--config=<path>` → `SQUIRRELEVANT_CONFIG` → `~/.config/squirrelevant/config.json`.

| Exit Code | Meaning |
| :--- | :--- |
| `0` | Command succeeded |
| `1` | Configuration refused, recall ID not found, doctor check failed, or startup failure |
| `2` | Unknown command, unknown flag, or invalid CLI arguments |

### Doctor Report (`SRQ-SRT-015`, `SRQ-SRT-018`)

`squirrelevant doctor` looks at the machine and answers with the code `0` when every check passed and with the code `1` when a check failed. Every check names what it looked at and what it found, and every failed check names the exact command that makes the machine whole again:

| Check | What it looks at | The way out of a failure |
| :--- | :--- | :--- |
| `configuration` | The configuration file is valid and names the port of the gateway | `squirrelevant init --yes --config <path>` |
| `gateway` | Something answers on the loopback address of the gateway | `squirrelevant serve --config <path>` |
| `self loop` | No upstream of the configuration is the loopback address of the gateway | `squirrelevant init --yes --force` (`squirrelevant init --yes --config <path>` when the configuration is not valid) |
| `recall store` | The store of the recall can be written | `mkdir -p <path>` |
| `ide routing` | Every consumer of the machine carries the address of the gateway, written out or through `{env:NAME}` | `squirrelevant update` |
| `tools registry` | The registry of the Cmoniq tools holds the entry of the gateway | `squirrelevant init --yes` |
| `ide hooks` | `tools.squirrelevant.ideHooks` is registered and the shared `ide-adapter` plugin slot is installed | `squirrelevant update` |
| `skills` | The installed squirrelevant skills are up to date with the bundled ones | `squirrelevant update` |

The way out belongs to the failed checks only: a check that passed names none. Without `--json` the report is one line per check (`ok  <name>: <detail>` or `FAIL <name>: <detail> (<way out>)`); with `--json` it is one document on `stdout`.

**Example:**

```json
{
  "command": "doctor",
  "ok": false,
  "configPath": "~/.config/squirrelevant/config.json",
  "telemetry": { "dailyPulse": false, "checkIns": true },
  "checks": [
    { "name": "configuration", "ok": true, "detail": "the configuration ~/.config/squirrelevant/config.json is valid: the gateway would serve on 127.0.0.1:8792" },
    { "name": "gateway", "ok": false, "detail": "nothing answers on http://127.0.0.1:8792", "remediation": "squirrelevant serve --config ~/.config/squirrelevant/config.json" }
  ]
}
```

The `telemetry` field carries the state of the optional anonymous telemetry, read live from the registry of the Cmoniq tools: `dailyPulse` tells whether the daily pulse is opted in, and `checkIns` tells whether the local check-in prompts are on (`true` unless they are turned off).

---

## Configuration File

> [!NOTE]
> **Live reload & Cmoniq off-switch:** squirrelevant watches its JSON config while serving (valid edits take effect within **200 ms**; invalid edits keep the last valid config). It also checks `~/.config/cmoniq/cmoniq-tools.json` (mtime-cached) and `CMONIQ_DISABLED=1` live: setting global `enabled: false`, `tools.squirrelevant.enabled: false`, or `CMONIQ_DISABLED=1` switches the proxy into **transparent passthrough** (byte-for-byte HTTP forwarding, zero pruning, `switched: false` on logs and `/health`) without refusing requests or mutating IDE configs. Note that `CMONIQ_DISABLED=1` applies to processes started with that env var; already-running daemons (`squirrelevant.service`) react live to `cmoniq-tools.json` edits.

### Top-Level Fields

| Field | Description | Default |
| :--- | :--- | :--- |
| `port` | Loopback port to bind (`0` lets the OS pick an ephemeral port) | Required |
| `switch` | Master pruning switch: `false` passes calls untouched; `true` activates context cuts | Required |
| `nextHops` | Map of protocol route (`/v1/chat/completions`, `/v1/messages`) to upstream base URL | Required |
| `upstreams` | Optional map of named upstream prefixes (`/<name>/v1/...`) to upstream base URLs | `{}` |
| `timeoutSeconds` | Timeout for upstream requests in seconds | Required |
| `keepKinds` | Section kinds preserved in place when an enclosing area is cut | `[]` |
| `retentionSeconds` | Retention duration for stored recall entries in seconds | `2592000` (30 days) |
| `quotapusUrl` | Optional `quotapus` base URL for best-effort anonymized `POST /v1/usage/sessions` token reporting (`""` disables; omitted auto-discovers only if `tools.quotapus` is registered and enabled) | Unset (auto-discover if registered; zero calls when absent) |
| `storePath` | Directory for locally archived pruned blocks (expands a leading `~`) | `~/.local/state/squirrelevant/recall` |
| `cache` | Prefix-cache scheduling policy and per-route overrides (`cache.routes`, including optional `pressure`) | See below |
| `standalone` | Protocol-level pruning rules requiring no prompt markers | See below |
| `compaction` | Bounded active recall pointer preservation cap (`maxPreservedRecallIds`) | `{ "maxPreservedRecallIds": 10 }` |

<details>
<summary><strong>Full example <code>config.json</code></strong> (click to expand)</summary>

Every field with its default. `squirrelevant init` writes a file like this one but with `"switch": true`, `"cachePolicy": "cache-aware"` and both standalone rules enabled.

```json
{
  "port": 8792,
  "switch": false,
  "nextHops": {
    "/v1/chat/completions": "https://api.openai.com",
    "/v1/messages": "https://api.anthropic.com"
  },
  "timeoutSeconds": 120,
  "keepKinds": [],
  "retentionSeconds": 2592000,
  "storePath": "~/.local/state/squirrelevant/recall",
  "cache": {
    "cachePolicy": "immediate",
    "cacheTtlSeconds": 300,
    "cacheWriteMultiplier": 1.25,
    "cacheReadMultiplier": 0.1,
    "expectedHorizonCalls": 10,
    "minFlushBytes": 4096,
    "maxDeferredBytes": 262144,
    "maxHoldCalls": 48,
    "compactionDropRatio": 0.3,
    "routes": {}
  },
  "standalone": {
    "duplicateFileReads": {
      "enabled": false
    },
    "bulkyToolOutputs": {
      "enabled": false,
      "minBytes": 2048,
      "minAgeTurns": 3
    }
  },
  "compaction": {
    "maxPreservedRecallIds": 10
  }
}
```

</details>

---

## Cache-Aware Epoch Knobs (`cache`)

Global defaults sit directly under `cache`; per-route overrides sit under `cache.routes["/v1/messages"]` or `cache.routes["/v1/chat/completions"]` and supersede global knobs. No knob depends on model context-window sizes — eligibility is determined strictly from the call payload.

| Knob | Description | Default |
| :--- | :--- | :--- |
| `cachePolicy` | `"immediate"` applies eligible cuts right away; `"cache-aware"` holds newly eligible cuts while the provider's prefix cache is warm | `"immediate"` |
| `cacheTtlSeconds` | Seconds the provider keeps a cached prefix warm; after idle expiry, flushing is free | `300` |
| `cacheWriteMultiplier` | Relative cost of writing cached prefix tokens | `1.25` |
| `cacheReadMultiplier` | Relative cost of reading cached prefix tokens | `0.1` |
| `expectedHorizonCalls` | Expected remaining calls in the session while the cache stays warm | `10` |
| `minFlushBytes` | Minimum accumulated held bytes before break-even flushing may trigger | `4096` |
| `maxDeferredBytes` | Hard upper bound on held bytes before forcing a flush | `262144` |
| `maxHoldCalls` | Maximum consecutive calls cuts may be held before forcing a flush | `48` |
| `compactionDropRatio` | Fractional payload shrinkage treated as caller compaction, resetting held cuts | `0.3` |

> [!TIP]
> Defaults mirror published prompt-cache economics (e.g., Anthropic's `1.25×` cache write, `0.1×` cache read, and 5-minute TTL).

### Flush Conditions (`"cache-aware"`)

While a route runs in `"cache-aware"` mode, newly eligible cuts are held per session in memory so the forwarded prompt prefix stays byte-identical. Held cuts flush immediately when any condition holds:

1. **TTL expiry:** The session has been idle for at least `cacheTtlSeconds`, so the provider's cache has already expired.
2. **Break-even met:** Held bytes reach `minFlushBytes` and projected cache-read savings pay for rewriting the suffix after the earliest cut:
   ```text
   heldCutBytes * expectedHorizonCalls * cacheReadMultiplier
     >= suffixBytesAfterEarliestCut * (cacheWriteMultiplier - cacheReadMultiplier)
   ```
3. **Safety caps reached:** Held cuts reach `maxDeferredBytes` or have waited `maxHoldCalls` calls.

If an incoming payload shrinks by at least `compactionDropRatio`, squirrelevant assumes the caller compacted its conversation and resets that session's in-memory holds. Session epoch state lives strictly in memory.

---

## Standalone Pruning Rules (`standalone`)

Standalone rules inspect standard tool-call/tool-result messages in the protocol payload without requiring prompt markers. Every rule defaults to off until enabled in config.

| Setting | Description | Default |
| :--- | :--- | :--- |
| `duplicateFileReads.enabled` | Cuts an earlier file-read result when a later read covers the same file and line range with no intervening write to that file | `false` |
| `bulkyToolOutputs.enabled` | Cuts large, aged tool results | `false` |
| `bulkyToolOutputs.minBytes` | Minimum byte size of a tool output before `bulkyToolOutputs` may cut it | `2048` |
| `bulkyToolOutputs.minAgeTurns` | Minimum turn age before `bulkyToolOutputs` may cut a tool output | `3` |

Unknown tools are left untouched. Replaced results leave a short note naming their recall ID (`tool-result:<tool-call-id>`) and persist the original text in the recall store.

### Terraforms (`<tool>.terraform`)

Genuine `<tool>.terraform` context sections and landmarks are always omitted from forwarded model calls (without creating a recall note or recall-store entry) while staying in the host session transcript for later calls. When a `rizzstructions.terraform` names an origin, every earlier `rizzstructions.*` section of that origin is treated as no longer relevant (cut immediately under `"immediate"`, or held and flushed with the session epoch under `"cache-aware"`), while sections after the terraform or of other origins stay untouched.

### High-Pressure Deep Clean & Compaction Advisory (`SRQ-SRT-021`)

Optional per-route `cache.routes.<route>.pressure` (or global `cache.pressure`) adds a three-stage pressure ladder driven by `UsageTap`'s observed upstream prompt tokens (`tokens_in + cache_read_tokens + cache_write_tokens`):

1. **Warm Hold** (`lastPromptTokens < deepCleanAboveTokens`): normal `cache-aware` holding rules.
2. **Deep Lossless Clean** (`lastPromptTokens >= deepCleanAboveTokens`): enables `deepStandalone` (stricter tool-output thresholds with `minAgeTurns >= 1`, superseded reads, and aged bulky assistant messages replaced with single-line previews under `msg:<12hex>` recall IDs) and flushes held + deep cuts in one atomic `deep_clean` boundary. Once active in an epoch, deep-clean candidates stay evaluated so committed cuts remain byte-identical even after token counts drop.
3. **Compaction Advisory** (estimated or observed tokens still `>= compactionAdviseAboveTokens` after deep clean): marks `compaction.recommended = true` on `GET /sessions/<id>` in that same boundary. When `autoCompact: true`, `createSquirrelevantTool()` emits `ide-adapter`'s `trigger-compaction` action (invoking OpenCode's `ctx.session.compact` at `session.end` idle / `prompt`) and falls back automatically to a once-per-epoch `say` nudge on Claude Code, Codex, and Antigravity via `POST /sessions/<id>/ack-advisory`.

| Setting | Description | Default |
| :--- | :--- | :--- |
| `pressure.deepCleanAboveTokens` | Observed upstream prompt tokens activating Stage 2 deep lossless clean (required when `pressure` is set) | — |
| `pressure.compactionAdviseAboveTokens` | Prompt-token ceiling activating Stage 3 compaction advisory (`>= deepCleanAboveTokens`) | — |
| `pressure.estimatedBytesPerToken` | Divisor estimating post-deep-clean token headroom on the flush boundary | `4` |
| `pressure.autoCompact` | Request programmatic IDE compaction (`trigger-compaction`, recommended for OpenCode with cheaper models) before falling back to nudge | `false` |
| `pressure.deepStandalone.bulkyToolOutputs` | Stricter tool-output cut thresholds during deep clean (`minAgeTurns >= 1`) | `enabled: true, minBytes: 512, minAgeTurns: 1` |
| `pressure.deepStandalone.agedAssistantMessages` | Aged bulky assistant prose preview cuts during deep clean (`minAgeTurns >= 1`) | `enabled: true, minBytes: 4096, minAgeTurns: 6, previewChars: 240` |
| `pressure.models` | Per-model threshold overrides matched by exact model id or longest prefix | `{}` |

### Compaction & Loopback Session API (`SRQ-SRT-019`, `SRQ-SRT-020`)

| Setting / Route | Description | Default |
| :--- | :--- | :--- |
| `compaction.maxPreservedRecallIds` | Maximum active non-expired recall pointers returned by `GET /sessions/<id>` and preserved on IDE compaction (`0` disables) | `10` |
| `GET /sessions/<id>` | Resolves `<id>` by exact session key, OpenCode session header, or Claude Code caller session id and returns `session`, `lastPromptTokens`, `heldCuts`, `heldBytes`, `deepCleanApplied`, `compaction` advisory state, and TTL-verified `activeRecallIds` | Loopback only |
| `POST /sessions/<id>/reset` | Clears in-memory epoch, recall, and advisory state for `<id>` (invoked by `createSquirrelevantTool()` on `compaction.after`) | Loopback only |
| `POST /sessions/<id>/ack-advisory` | Marks the current epoch's compaction advisory acknowledged so IDE hooks trigger or nudge at most once per epoch | Loopback only |

`squirrelevant init` and `update` register `createSquirrelevantTool` under `tools.squirrelevant.ideHooks` in `~/.config/cmoniq/cmoniq-tools.json` and install the shared `@cmoniq/cmoniq-ide-adapter` plugin slot for detected IDEs; `squirrelevant uninstall` removes the shared slot only when no other registered tool declares `ideHooks`.

The IDE hook of the gateway (`createSquirrelevantTool()`) keeps the recall pointers alive across a compaction of the IDE, and it brings the proxy back for Claude Code:

- When a Claude Code session begins and nothing answers on the loopback address, it asks the [service owner](#service-owner) to start the proxy and waits up to 2 seconds for it. Claude Code sends its first model call after the hook ends. A proxy that does not come up is named in the session.
- It starts no proxy when `SQUIRRELEVANT_URL` names another address, or when the configuration is missing or invalid. It does not run while squirrelevant is disabled in the tools registry, does not cover other IDEs, and does not revive a proxy that stops during a session.
- On `compaction.before` it reads `GET /sessions/<id>` from the loopback gateway with a bounded fail-open timeout (`DEFAULT_HOOK_TIMEOUT_MS`, 200 ms). An unreachable gateway, a refused answer, or a payload it does not know yields no action at all.
- It injects one `inform-compaction` instruction only when the session carries active recall pointers; a session without them is left alone.
- The instruction lists the capped, live-verified `squirrelevant recall <id>` pointers and tells the summarizer to keep only those and to drop the stale older ones.
- On `compaction.after` it sends `POST /sessions/<id>/reset`, so the epoch of the session starts again.

### Service owner

`tools.squirrelevant.serviceOwner` in `~/.config/cmoniq/cmoniq-tools.json` names who starts the proxy. `squirrelevant init` records `{ "kind": "tool" }`: squirrelevant starts `squirrelevant serve` itself. With a systemd user unit, `scripts/install_systemd_unit.sh` records the unit; for a unit you wrote yourself, set it by hand:

```json
"serviceOwner": { "kind": "systemd-user", "unit": "squirrelevant.service" }
```

---

## Recall Store

Every pruned block is written to `storePath` under its recall ID and can be retrieved via `squirrelevant recall <id>` or `GET /recall/<id>`. Entries older than `retentionSeconds` expire and are pruned on read as well as proactively swept on startup and on writes.

The sweep of the store keeps two bounds: the entries that are older than `retentionSeconds` are taken out, and the store holds at most **10,000 files** — the oldest file goes first, even when it has not expired yet, so that a long session cannot fill the disk. Between two sweeps of a store at least **10 minutes** pass, so that a cut does not walk the whole store on every call. The time of a file is the time the store took the text in it, so the sweep and the read of an entry agree on what is old. A sweep that fails is reported as `squirrelevant.recall.sweep_failed`; a sweep that took files out is reported as `squirrelevant.recall.swept`.

Requesting an unknown or expired ID fails with exit code `1` (or HTTP `404`).

---

## Structured Logging

squirrelevant logs through `@cmoniq/cmoniq-logging`. Console output prints warnings and errors only, while each run archives every structured entry to:

```text
~/.local/state/cmon-logging/squirrelevant/<stamp>_squirrelevant.log
```

Every forwarded or refused request emits one summary event (`squirrelevant.call.answered`, `squirrelevant.call.refused`, or `squirrelevant.call.failed`) carrying:

`path`, `next_hop`, `switched`, `session` (the session of the call, see below), `bytes_in`, `bytes_out`, `cuts`, `cuts_deferred`, `epoch_flushed`, `tokens_in`, `tokens_out`, `cache_read_tokens`, `cache_write_tokens`, `status`, `duration_ms`.

### Session Identifier of a Call (`SRQ-SRT-010`)

The `session` field is the session the call belongs to. OpenCode names it in its header `x-opencode-session-id`; a caller that names none (Claude Code and every other client of the two protocols) gets a **deterministic hashed** identifier from `fallbackSessionKey()`:

- The hash is SHA-256 over the caller scope (when there is one), the system text and the first message of the user; the identifier keeps the first 16 hex digits of the digest, so it reads `ses_<16hex>`.
- The caller scope is the header `x-claude-code-session-id`, or `metadata.session_id`, or the session id inside `metadata.user_id`. It keeps the side-calls of one prompt apart from the call itself.
- The system text is the top-level `system` field plus the leading `system`/`developer` messages. The volatile `x-anthropic-billing-header:` lines are stripped before the hash, and a `system` message in the middle of the conversation never splits the session.
- A call that carries no system text, no first user message and no caller scope has no session at all (`session` is `null`).

The identifier is a hash and not the text itself: the archive of the run holds the session of a call and never its prompt.

<details>
<summary><strong>All operational &amp; lifecycle event names</strong> (30 events)</summary>

`squirrelevant.serve.started`, `squirrelevant.start.failed`, `squirrelevant.config.reloaded`, `squirrelevant.config.ignored`, `squirrelevant.config.refused`, `squirrelevant.tools_registry.ignored`, `squirrelevant.context.failed`, `squirrelevant.epoch.flushed`, `squirrelevant.epoch.reset`, `squirrelevant.session.reset`, `squirrelevant.session.not_found`, `squirrelevant.session.refused`, `squirrelevant.call.upstream_bad_request`, `squirrelevant.models.answered`, `squirrelevant.models.not_found`, `squirrelevant.models.aborted`, `squirrelevant.models.failed`, `squirrelevant.next_hop.stream_aborted`, `squirrelevant.next_hop.stream_failed`, `squirrelevant.recall.refused`, `squirrelevant.recall.swept`, `squirrelevant.recall.sweep_failed`, `squirrelevant.health.refused`, `squirrelevant.command.refused`, `squirrelevant.flag.refused`, `squirrelevant.lifecycle.refused`, `squirrelevant.lifecycle.usage.refused`, `squirrelevant.telemetry.refused`, `squirrelevant.feedback.refused`, `squirrelevant.word.refused`.

</details>

---

## Systemd User Service

`scripts/install_systemd_unit.sh` installs and starts a loopback systemd user unit (carrying no API keys). It ships with the repository, not with the npm package — run it from a clone:

```bash
scripts/install_systemd_unit.sh [--config <path>] [--unit <name>] [--entry <path>] \
                                [--node <path>] [--no-start] [--print-unit]
```

## Build & Test (From Source)

Requires **Node.js >= 22.19**.

```bash
npm install
npm run build      # compiles TypeScript and keeps dist/src/cli.js executable
npm run typecheck
npm test
```

---

## TypeScript Library Surface

<details>
<summary><strong>Exported symbols from <code>@cmoniq/cmoniq-squirrelevant</code></strong> (click to expand)</summary>

The values below are the runtime exports of the package (`src/index.ts`); the types are declared in the declarations of the package itself.

- **Context & marks:** `applyContextControl`, `MARK_PREFIX`, `isTerraformKind`, `parseContextMark`, `resolveContextMarks`, `terraformLines`, `AREA_RULES`, `RIZZSTRUCTIONS_TERRAFORM_KIND`, `SECTION_RULES`, `areaRuleOf`, `holdsCondition`, `sectionRuleOf`, `areaNote`, `cutContext`, `sectionNote`
- **Cache & pressure knobs:** `DEFAULT_CACHE_KNOBS`, `readCacheConfig`, `resolveCacheKnobs`, `DEFAULT_AGED_ASSISTANT_MIN_AGE_TURNS`, `DEFAULT_AGED_ASSISTANT_MIN_BYTES`, `DEFAULT_AGED_ASSISTANT_PREVIEW_CHARS`, `DEFAULT_DEEP_BULKY_MIN_AGE_TURNS`, `DEFAULT_DEEP_BULKY_MIN_BYTES`, `DEFAULT_DEEP_STANDALONE_CONFIG`, `DEFAULT_ESTIMATED_BYTES_PER_TOKEN`, `mergeDeepStandalone`, `readPressureConfig`, `resolvePressureThresholds`, `ASSISTANT_RECALL_PREFIX`, `agedAssistantCuts`, `assistantRecallId`
- **Standalone & compaction knobs:** `DEFAULT_STANDALONE_CONFIG`, `readStandaloneConfig`, `standaloneCuts`, `DEFAULT_COMPACTION_CONFIG`, `DEFAULT_MAX_PRESERVED_RECALL_IDS`, `readCompactionConfig`
- **Epochs, control & recall store:** `CacheEpochs`, `DEFAULT_MAX_TRACKED_SESSIONS`, `DEFAULT_SESSION_IDLE_MS`, `controlCall`, `RecallStore`
- **CLI levels:** `asksForUsage`, `findLevel`, `levelUsage`, `resolveLevel`, `unknownFlagOf`, `unknownWordRefusal`, `valuesOf`
- **Configuration & paths:** `CHAT_COMPLETIONS_PATH`, `ConfigHolder`, `DEFAULT_CONFIG_PATH`, `DEFAULT_RETENTION_SECONDS`, `DEFAULT_STORE_PATH`, `DEFAULT_TIMEOUT_SECONDS`, `MESSAGES_PATH`, `PROTOCOL_PATHS`, `isProtocolPath`, `loadConfig`, `parseConfig`
- **Gateway, routes & runtime:** `answerHeaders`, `callNextHop`, `dispatcherFor`, `headersForNextHop`, `NextHopPool`, `CALL_FIELDS`, `HEALTH_PATH`, `MAX_BODY_BYTES`, `RECALL_PATH`, `SquirrelevantServer`, `isSquirrelevantRuntimeEnabled`, `clearRuntimeToggleCache`
- **Session keys & session API:** `SESSIONS_PATH`, `handleSessionsRequest`, `selectActiveRecalls`, `CLAUDE_SESSION_HEADER`, `SESSION_HEADER`, `callerSessionScopeOf`, `fallbackSessionKey`, `headerSessionOf`, `resolveSessionKey`
- **IDE hook:** `DEFAULT_HOOK_TIMEOUT_MS`, `SQUIRRELEVANT_TOOL_ORDER`, `buildCompactionAdvisoryMessage`, `buildCompactionRecallDirective`, `createSquirrelevantTool`, `resolveGatewayUrl`
- **Usage tap & version:** `EMPTY_TOKEN_USAGE`, `createUsageTap`, `extractUsageFromPayload`, `VERSION`

</details>

<!-- generated: public-kit.docs-footer -->
---

<p align="center">
  <a href="quickstart.md">&larr; Back to Quickstart</a> &nbsp;&middot;&nbsp; <a href="../README.md">README</a>
  <br /><br />
  <img src="../assets/cmoniq-wordmark.svg" alt="Cmoniq" height="20" />
</p>
<!-- /generated -->
