Config path resolution order: `--config <path>` → `SQUIRRELEVANT_CONFIG` → `~/.config/squirrelevant/config.json`.

- **Live reload**: while `serve` runs, valid edits to `config.json` apply within 200 ms; invalid edits are ignored so the gateway keeps serving its last valid configuration.
- **Standalone pruning knobs (`standalone`)**: `duplicateFileReads.enabled` cuts superseded reads of the same file and range; `bulkyToolOutputs` cuts aged large outputs (`minBytes`, `minAgeTurns`).
- **Cache-aware epoch knobs (`cache`)**: `cachePolicy` (`"cache-aware"` or `"immediate"`), `cacheTtlSeconds`, `cacheWriteMultiplier`, `cacheReadMultiplier`, `expectedHorizonCalls`, `minFlushBytes`, `maxDeferredBytes`, `maxHoldCalls`, `compactionDropRatio`, and per-route overrides under `cache.routes`.
- **Transparent passthrough off-switch**: setting `"switch": false` in `config.json`, `CMONIQ_DISABLED=1`, or `"enabled": false` (globally or under `tools.squirrelevant`) in `~/.config/cmoniq/cmoniq-tools.json` switches the proxy into byte-for-byte passthrough without modifying IDE settings.
