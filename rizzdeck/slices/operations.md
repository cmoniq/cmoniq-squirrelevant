```bash
squirrelevant serve [--config <path>]
squirrelevant check [--config <path>] [--json]
squirrelevant recall <id> [--config <path>] [--json]
```

- **`serve`**: starts the loopback HTTP gateway on `127.0.0.1:<port>`. Exposed routes are `POST /v1/chat/completions`, `POST /v1/messages` (plus `/<upstream>/v1/...`), `GET /recall/<id>`, `GET /sessions/<id>`, `POST /sessions/<id>/reset`, `POST /sessions/<id>/ack-advisory`, and `GET /health` (all other paths and bodies over 16 MiB are refused). A new Claude Code session starts it when nothing answers; every other IDE needs it running first. `serviceOwner` in the tools registry names who starts it: squirrelevant itself, or a systemd user unit that `scripts/install_systemd_unit.sh` records. With a unit, use `systemctl --user start|restart|stop <unit>`, never a second `squirrelevant serve`.
- **`check`**: validates `config.json` without starting the server and reports port, switch state, next hops, upstreams, and recall store path.
- **`recall <id>`**: prints the exact original text archived under `<id>` (such as `tool-result:<call-id>` or `msg:<12hex>` for aged assistant messages). Also reachable over loopback HTTP at `GET /recall/<id>`. Exits `1` when `<id>` is missing or expired.

Exit codes across all commands: `0` on success, `1` on config refusal, missing recall ID, failing `doctor` check, or startup failure, and `2` on unknown commands, unknown flags, or invalid arguments.
