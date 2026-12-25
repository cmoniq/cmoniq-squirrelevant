<!-- generated: public-kit.readme-header -->
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/lockup-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./assets/lockup-light.svg" />
    <img src="./assets/lockup-light.svg" alt="squirrelevant by Cmoniq — Cache-aware context pruning proxy" width="616" height="110" />
  </picture>
</p>

<p align="center"><strong>Long agent sessions stay lean and cache-friendly — and nothing that is cut is ever lost.</strong></p>

<p align="center">
  <img src="./assets/badges.svg" alt="Apache-2.0 · Node.js >= 22.19 · OpenAI and Anthropic · 100% Local" width="606" />
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@cmoniq/cmoniq-squirrelevant"><img src="https://img.shields.io/npm/v/%40cmoniq%2Fcmoniq-squirrelevant?style=flat-square&amp;color=0EB39C&amp;label=npm" alt="npm version" /></a>
  &nbsp;
  <a href="https://github.com/cmoniq/cmoniq-squirrelevant/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/cmoniq/cmoniq-squirrelevant/ci.yml?branch=main&amp;style=flat-square&amp;label=CI" alt="CI status" /></a>
</p>

<p align="center">
  <a href="docs/quickstart.md"><strong>Quickstart</strong></a>
  &nbsp;&middot;&nbsp;
  <a href="docs/reference.md"><strong>Technical Reference</strong></a>
  &nbsp;&middot;&nbsp;
  <a href="llms.txt"><strong><code>llms.txt</code> (For Agents)</strong></a>
</p>
<!-- /generated -->

---

**squirrelevant** (`@cmoniq/cmoniq-squirrelevant`) sits on `127.0.0.1` between your AI coding agent and your model providers. It cuts stale context — superseded file reads, aged bulky tool outputs and marked context sections — only when the cut pays off against the provider's prompt cache, and keeps every cut locally under a recall ID.

<!-- generated: public-kit.readme-glance -->
- **Why** — Waits for the cache to pay off · Nothing is ever lost · Reversible setup · Live, fail-safe config → [more](#why-squirrelevant)
- **Better with** — <img src="./assets/companions/rizzstructions.svg" alt="" width="20" height="20" align="absmiddle" /> rizzstructions · <img src="./assets/companions/rattorney.svg" alt="" width="20" height="20" align="absmiddle" /> rattorney → [gains](#better-with-cmoniq)
- **Start** — `npm install -g @cmoniq/cmoniq-squirrelevant` then `squirrelevant init --yes` → [Get Started](#get-started)
- **Surface** — `POST /v1/chat/completions` · `POST /v1/messages` · `GET /recall/<id>` · `GET /sessions/<id>` · `POST /sessions/<id>/reset`, `/ack-advisory` · `GET /health` → [Gateway Surface](#gateway-surface)
<!-- /generated -->

<!-- diagram-spec: ./assets/architecture.json -->
<p align="center">
  <img src="./assets/architecture.svg" alt="Coding Agent -> squirrelevant Loopback Proxy (Cache-Aware Hold + Local Recall Store) -> OpenAI / Anthropic" width="840" />
</p>

```text
BEFORE — every turn still re-sends the first read of the file:
  tool_result  read src/server.ts (lines 1-end)    18,420 bytes, made out of date by a later read

AFTER — once the flush pays off:
  tool_result  Informative note to all agents: squirrelevant has cut the tool result of the read of
               src/server.ts (lines 1-end) from your context, because a later read of the same file
               covered the same range and made this one out of date. It is kept under this id and
               can be recalled with `squirrelevant recall tool-result:call_9f3a`.
```

<p align="center"><sub><em>A superseded file read before and after a flush. The note is the exact text squirrelevant writes; the size and the id are illustrative.</em></sub></p>

## Why squirrelevant

- **Waits for the cache to pay off** — in `cache-aware` mode, newly eligible cuts are held while the provider's prefix cache is warm and flushed only when the read savings beat the rewrite cost, or when the cache TTL runs out.
- **Nothing is ever lost** — every cut leaves a note naming its recall ID and is stored locally; `squirrelevant recall <id>` or `GET /recall/<id>` returns the exact original text.
- **Reversible setup** — `squirrelevant init` chains onto your existing provider `baseURL` or upstream proxy with a self-loop guard and a backup; `squirrelevant uninstall` restores the previous values exactly.
- **Live, fail-safe config** — valid JSON edits apply within 200&nbsp;ms; a broken edit is ignored, so the running gateway keeps serving with its last valid configuration.

<!-- generated: public-kit.readme-companions -->
## Better with Cmoniq

squirrelevant runs on its own. Each tool below adds a gain when it runs next to it.

<details>
<summary><img src="./assets/companions/rizzstructions.svg" alt="" width="20" height="20" align="absmiddle" />&nbsp; <strong>+ rizzstructions</strong> — Re-injected skills, reminders and handbooks never pile up: only the newest copy of each stays in context.</summary>

rizzstructions marks every prompt it injects with its origin. When the same skill, reminder, handbook, manual, domain or instruction is injected again, squirrelevant cuts the older copy, so a long session carries each instruction once instead of once per injection. The cut copy stays recallable like every other cut.

```bash
npm install -g @cmoniq/cmoniq-rizzstructions
rizzstructions init --ide auto
```

→ [github.com/cmoniq/cmoniq-rizzstructions](https://github.com/cmoniq/cmoniq-rizzstructions)

</details>

<details>
<summary><img src="./assets/companions/rattorney.svg" alt="" width="20" height="20" align="absmiddle" />&nbsp; <strong>+ rattorney</strong> — Re-read task records drop out: only the latest view of each task stays in context.</summary>

Every rattorney task command (create, show, edit, update) prints the task as a marked section. When the agent reads the same task again, squirrelevant cuts the earlier view, so the context holds the current state of each task and not its whole reading history.

```bash
npm install -g @cmoniq/cmoniq-rattorney
```

→ [github.com/cmoniq/cmoniq-rattorney](https://github.com/cmoniq/cmoniq-rattorney)

</details>

<sub>All Cmoniq tools: <a href="https://cmoniq.eu">cmoniq.eu</a></sub>
<!-- /generated -->

## Get Started

Requires **Node.js >= 22.19**. Runs 100% locally on loopback — no Docker, database or cloud account required.

```bash
npm install -g @cmoniq/cmoniq-squirrelevant   # 1. Install the CLI
squirrelevant init --yes                      # 2. Chain IDE upstreams and turn cuts on (backup saved)
squirrelevant serve &                         # 3. Start the loopback proxy on 127.0.0.1:8792
squirrelevant doctor --json                   # 4. Verify routing, self-loop guard, recall store and live proxy
```

> [!TIP]
> Want to tune pruning, run it as a service, or hand the setup to your coding agent? The **[5-Minute Quickstart](docs/quickstart.md)** has a copy-paste agent prompt, the tuning recipe and the systemd setup.

## Gateway Surface

squirrelevant exposes loopback proxy, recall, session-coordination, and health routes and refuses everything else (as well as bodies over 16&nbsp;MiB):

| Route | Purpose |
| :--- | :--- |
| `POST /v1/chat/completions` | OpenAI-compatible chat completions (direct providers or upstream proxies) |
| `POST /v1/messages` | Anthropic Messages API (Claude Code and Anthropic SDK callers) |
| `GET /recall/<id>` | Returns the exact text removed under `<id>` from the local recall store |
| `GET /sessions/<id>` | Returns live token count, held cuts, compaction advisory state, and TTL-verified recall pointers |
| `POST /sessions/<id>/reset`, `/ack-advisory` | Resets in-memory epoch state after IDE compaction or acknowledges a once-per-epoch compaction advisory |
| `GET /health` | Returns `200` JSON liveness status without emitting a model-call warning |

<details>
<summary><strong>How the pruning layers, cache-aware epochs, and compaction coordination work</strong></summary>

1. **Standalone protocol rules** *(no prompt markers required)*: cut superseded reads of the same file range (`duplicateFileReads`) and large, aged tool results (`bulkyToolOutputs`).
2. **Marked context control** *(optional)*: cut marked areas and sections that upstream agent harnesses — such as the [Cmoniq companions](#better-with-cmoniq) — write into the prompt, while preserving the configured `keepKinds`.
3. **Break-even epoch scheduler & high-pressure deep clean**: holds cuts in memory per session so forwarded prefixes stay byte-identical until `cacheTtlSeconds` expires, the projected cache-read savings exceed the suffix rewrite cost, or a safety bound (`maxDeferredBytes` / `maxHoldCalls`) triggers. Under opt-in per-route/per-model `pressure` thresholds, runs one atomic lossless `deep_clean` (stricter tool-output pruning plus aged bulky assistant prose archived behind `msg:<hash>` previews) and flags `compaction.recommended = true` in the same boundary if context still exceeds ceiling.
4. **IDE compaction hook (`@cmoniq/cmoniq-ide-adapter`)**: preserves capped, live-verified `squirrelevant recall <id>` pointers across compaction, resets epoch state afterward, and triggers OpenCode's native `ctx.session.compact` when `autoCompact: true` (falling back to a once-per-epoch `/compact` nudge on Claude Code, Codex, and Antigravity). See [docs/reference.md](docs/reference.md) for the exact formulas and all knobs.

</details>

<!-- generated: public-kit.readme-footer -->
## Documentation

| Document | What's Inside |
| :--- | :--- |
| **[Quickstart Guide](docs/quickstart.md)** | 5-minute install, copy-paste agent setup prompt, tuning recipe, recall, and clean uninstall |
| **[Technical Reference](docs/reference.md)** | Complete CLI flags, exit codes, JSON schema, cache-epoch math, structured log events, systemd unit, and TypeScript API |
| **[`llms.txt`](llms.txt)** | Compact machine-friendly entry point for coding agents |

## License

> [!NOTE]
> Licensed under **Apache License 2.0 (`Apache-2.0`)** — free, local, open source software running on your machine.

---

<p align="center">
  <img src="./assets/cmoniq-wordmark.svg" alt="Cmoniq" height="24" />
  <br />
  <sub>Part of the <strong>Cmoniq</strong> modular AI-engineering toolset &middot; <code>@cmoniq/cmoniq-squirrelevant</code></sub>
</p>
<!-- /generated -->
