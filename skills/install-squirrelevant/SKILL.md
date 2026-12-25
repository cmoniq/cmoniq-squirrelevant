---
name: "install-squirrelevant"
description: "Install, initialize, verify, update, or uninstall @cmoniq/cmoniq-squirrelevant on a developer machine using non-interactive CLI commands with --json output."
license: "Apache-2.0"
---

# Install squirrelevant

## Bootstrap

Use this skill when installing, initializing, diagnosing, updating, or removing `@cmoniq/cmoniq-squirrelevant`.

## Safety Invariants

- Always pass `--json` to lifecycle commands so machine-readable results stay on `stdout` and diagnostics stay on `stderr`.
- Never edit `~/.claude/settings.json` or `opencode.json` manually for `squirrelevant`; `init` writes a one-time upstream backup (`upstream-backup.json`) and chains existing provider URLs with a self-loop guard, and `uninstall` restores the exact prior values.
- Never pass `--force` to `init` or `--purge` to `uninstall` unless the user explicitly asks to overwrite `config.json` or delete the local recall store.

## 1. Install

Requires **Node.js >= 22.19**.

```bash
node --version
npm install -g @cmoniq/cmoniq-squirrelevant
squirrelevant version
```

## 2. Preview and Initialize

```bash
# Safe refusal preview without --yes (writes nothing, exit 1)
squirrelevant init --json

# Apply setup: write config, save upstream backup, chain detected IDEs, register tool, install skills
squirrelevant init --yes --json

# Optional: restrict consumer routing or use a custom loopback port
squirrelevant init --yes --ide none --port 8792 --json
```

Validate the written configuration before starting the loopback gateway:

```bash
squirrelevant check --json
```

## 3. Start and Verify with Doctor

```bash
squirrelevant serve &
squirrelevant doctor --json
```

Inspect every entry in `checks[]` (`configuration`, `gateway`, `self loop`, `recall store`, `ide routing`, `tools registry`, `ide hooks`, `skills`). If any check reports `ok: false`, run its `remediation` command and re-run `squirrelevant doctor --json`.

## 4. Update

```bash
npm update -g @cmoniq/cmoniq-squirrelevant
squirrelevant update --json
squirrelevant doctor --json
```

`update` refreshes consumer routing, bundled skills, and the tools registry entry while keeping user-tuned `config.json` and the original upstream backup intact.

## 5. Uninstall

```bash
# Restore prior IDE upstreams from backup, remove skills, and unregister tool (keeps config and recall store)
squirrelevant uninstall --json

# Restore prior IDE upstreams and also delete config.json and the local recall store
squirrelevant uninstall --purge --json
```
