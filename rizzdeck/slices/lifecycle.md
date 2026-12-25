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
