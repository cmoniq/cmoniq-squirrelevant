# Changelog

All notable changes to `@cmoniq/cmoniq-squirrelevant` are documented in this file.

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
