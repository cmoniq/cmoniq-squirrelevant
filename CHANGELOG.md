# Changelog

All notable changes to `@cmoniq/cmoniq-squirrelevant` are documented in this file.

## 0.8.0 - 2027-01-01

### Added

- Track lifetime per-session, per-`(nextHop, model)` token usage totals on `GET /sessions/<id>`, and best-effort report anonymized per-session token totals to `quotapus` (`POST /v1/usage/sessions`) when `quotapusUrl` is configured or discovered in the Cmoniq tools registry (zero network calls when absent; silent fail-open when unreachable).

### Fixed

- `squirrelevant recall` now suggests only the nearest matching recall IDs when an unknown ID is given.
- `squirrelevant doctor` now resolves environment-configured proxy addresses properly.

### Documentation

- Documented session token usage reporting (`quotapusUrl`), doctor env address resolution, and user workflows (`WORKFLOWS.md`).

## 0.7.2 - 2026-12-30

### Changed

- Require `@cmoniq/cmoniq-rizzler` `^0.8.0`.

### Fixed

- Downgrade expected caller-disconnect and shutdown aborts from `WARN` to `INFO`.

### Documentation

- Document `stream_aborted` and `models.aborted` events in the reference documentation.

## 0.7.1 - 2026-12-29

### Changed

- Require `@cmoniq/cmoniq-config` `^0.10.0`, `@cmoniq/cmoniq-ide-adapter` `^0.16.0`, and `@cmoniq/cmoniq-rizzler` `^0.7.0` so the shared IDE plugin stays on `ide-adapter` 0.16.0 or later.

### Fixed

- Resolve backup and sibling filesystem paths cross-platform on Windows.
- Honor disabled IDEs from `cmoniq-tools.json` when wiring IDE hooks.

## 0.7.0 - 2026-12-28

### Added

- A new Claude Code session starts the squirrelevant proxy when it is not running, for example after a restart of the computer. The session waits up to 2 seconds for the proxy; if it does not come up, the session names the command to run.
- The tools registry names who starts the proxy (`serviceOwner`): squirrelevant itself, or your systemd user unit. With a unit, Claude Code asks systemd for the proxy, so there is never a second one. `scripts/install_systemd_unit.sh` records the unit, and its new `--remove` option deletes the unit again.

### Documentation

- Describe when Claude Code starts the proxy, how to record your own unit, and that other IDEs still need it running first.

## 0.6.1 - 2026-12-28

### Changed

- Require `@cmoniq/cmoniq-ide-adapter` `^0.14.0` and `@cmoniq/cmoniq-rizzler` `^0.5.0`.

### Fixed

- Validate lifecycle CLI flags strictly and require `pushFunction` during rizzplay installation.
- Subsume inner section cuts only when the enclosing pruned area actually removes them.
- Abort waiting upstream provider calls immediately on service stop or caller hangup.

### Documentation

- Document the hashed fallback session key, the `doctor` report fields, and the compaction hook in the reference, and remove local home paths from the `doctor` example.

## 0.6.0 - 2026-12-26

### Added

- Add a loopback session API, bounded recall compaction hook, and standalone `ide-adapter` slot lifecycle.
- Add 3-stage pressure deep-clean, aged assistant message pruning, and compaction advisories.
- Pass through read-only `GET /v1/models*` requests upstream.

### Fixed

- Prevent `deep_clean` from re-flushing every 4 KB above threshold, log bounded upstream HTTP 400 excerpts, and roll back rejected flushes.
- Keep pruned `tool_result` blocks and thinking assistant turns non-empty, and drop emptied system messages and empty text blocks after cuts.
- Clear reset epoch sizing to avoid dead-epoch shadowing, log 404 session misses at `DEBUG`, ignore mid-conversation system/developer messages in session keys, and emit 20-second keepalive progress for silent upstream hops.
- Harden upstream connection pooling, recall writes, standalone pruning defaults, and Claude Code session keys.

### Documentation

- Document the loopback session API, decoupled IDE compaction hook, 3-stage pressure deep-clean, ceiling-calibration tips, `GET /v1/models*` passthrough events, `upstream_bad_request` events, `maxHoldCalls` defaults, and `storePath` tilde expansion.

## 0.5.0 - 2026-12-24

### Added

- Add opt-in telemetry (`squirrelevant telemetry`), feedback submission (`squirrelevant feedback`), `doctor` telemetry status, opt-in lifecycle pulses, local usage recording, and `rizzplay` `pushFunction` integration.
- Strip Terraform context artifacts and prune earlier matching `rizzstructions` sections per origin.

### Changed

- Require `@cmoniq/cmoniq-config` `^0.5.0` and `@cmoniq/cmoniq-logging` `^0.7.0`.

### Documentation

- Document `squirrelevant telemetry`, `squirrelevant feedback`, Terraform stripping, and origin-scoped section pruning across `README.md`, `docs/reference.md`, and `llms.txt`.

## 0.4.1 - 2026-12-23

### Fixed

- Check geometric line-range enclosure accurately when preserving keep-set sections.
- Use one consistent timestamp per cut in the recall store and report sweep failures explicitly.

### Documentation

- Document gateway event names and recall-store bounds in `docs/reference.md`.

## 0.4.0 - 2026-12-22

### Added

- Add the `update` lifecycle command and `uninstall --purge` flag to match the uniform Cmoniq 4-command lifecycle.
- Ship bundled `use-squirrelevant` skill delivery via `@cmoniq/cmoniq-rizzler` across lifecycle commands and ship the compiled `install-squirrelevant` bootstrap skill.

### Changed

- Resolve XDG configuration and state roots through `@cmoniq/cmoniq-config` (`^0.4.0`) and require `@cmoniq/cmoniq-rizzler` `^0.2.0`.
- Relicense `@cmoniq/cmoniq-squirrelevant` from FSL-1.1-ALv2 to Apache-2.0, update package `homepage` to `https://cmoniq.eu/#tool-squirrelevant`, and add thin GitHub Actions CI workflow and live npm/CI badges.

### Fixed

- Support OpenCode V2 provider entries when wiring and checking IDE routing.

### Documentation

- Document `update`, `uninstall --purge`, bundled skill delivery, and declarative architecture diagram spec across `README.md`, `docs/quickstart.md`, `docs/reference.md`, and `llms.txt`.

## 0.3.0 - 2026-12-22

### Added

- Export `isSquirrelevantRuntimeEnabled` and `clearRuntimeToggleCache` for live mtime-cached evaluation of the global off-switch (`CMONIQ_DISABLED=1`, `enabled: false`) and per-tool toggle (`tools.squirrelevant.enabled: false`) in `cmoniq-tools.json`.
- Bypass context pruning and forward requests transparently to the configured upstream whenever the runtime toggle disables squirrelevant, with `GET /health` and `GET /recall/<id>` remaining available and malformed manifests failing open.

### Changed

- Require `@cmoniq/cmoniq-config` `^0.3.0`.

### Documentation

- Document runtime off-switch passthrough behavior and toggle precedence in `docs/reference.md` and `llms.txt`.
## 0.2.3 - 2026-12-22

### changed

- ship verbatim FSL-1.1-ALv2 LICENSE (SRQ-HRN-116)

### fixed

- init writes the gateway address under the key Claude Code reads (SRQ-SRT-013)
- support --version and -V in the squirrelevant CLI (SRQ-HRN-093)

## 0.2.2 - 2026-12-22

### Fixed

- Add a `GET /health` endpoint and proactively prune expired entries in the recall store.

### Documentation

- Document `GET /health` and proactive recall-store pruning.

## 0.2.1 - 2026-12-22

### Fixed

- Read the CLI version dynamically from `package.json` instead of using a hardcoded constant.
- Align the declared Node.js engine floor with the requirements of dependencies.

### Documentation

- Update README and reference docs to match the package's declared Node.js version floor.

## 0.2.0 - 2026-12-20

### Added

- Local loopback context-pruning proxy (`127.0.0.1:8792`) for OpenAI-compatible (`/v1/chat/completions`) and Anthropic (`/v1/messages`) APIs with named upstream prefixes.
- Cache-aware pruning policy (`cache-aware`) that holds eligible cuts while the provider prefix cache is warm and flushes when read savings beat the rewrite cost, plus standalone rules for superseded file reads and aged bulky tool outputs.
- Lossless local recall store accessible via `squirrelevant recall <id>` and `GET /recall/<id>`.
- Full reversible lifecycle CLI (`init`, `check`, `doctor`, `serve`, `recall`, `uninstall`) with deterministic `--json` output on `stdout` and structured diagnostics on `stderr`.
- Live JSON and SSE cache telemetry with per-call outcome logging and automatic session key resolution.
- Complete public documentation kit (`README.md`, `docs/quickstart.md`, `docs/reference.md`, `llms.txt`, and brand assets).

### Fixed

- Keep committed cut notes byte-identical across turns, reset committed cuts on compaction, and guard standalone cuts against marked context sections.
- Pass `squirrelevant doctor --json` IDE routing checks on clean machines with no configured IDE consumers.
- Drop trailing `/v1` from OpenRouter and Ollama upstream defaults and ensure graceful shutdown writes the final run summary line.
