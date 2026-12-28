`squirrelevant init --yes` and `squirrelevant uninstall` rewrite IDE `baseURL` routing and tool registry entries, while `POST /sessions/<id>/reset` discards cached pruning state for a session:

- Preview `squirrelevant init` without `--yes` first so you see every IDE file that will change.
- Omit `--purge` on `squirrelevant uninstall` unless deleting stored configuration and state was explicitly requested.
- Verify the exact session ID before calling `/sessions/<id>/reset`, and run `squirrelevant check --json` / `squirrelevant doctor --json` after lifecycle changes.
