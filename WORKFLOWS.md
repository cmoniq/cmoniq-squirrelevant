# squirrelevant — Workflows

The jobs of an agent and a developer with squirrelevant: get back what was cut from the context, and put the gateway in place, switch it off or remove it.

---

## `WF-SRT-01` — Get back what was cut from the context

- **Kind:** `agent`
- **Traces to:** `SRQ-SRT-005`
- **Actor & surfaces:** Agent · Context, `squirrelevant` CLI
- **Trigger:** A recall note stands where needed text was
- **Interaction budget:** `1` command
- **Success criterion:** The complete original text is back
- **Proof:** `test/squirrelevant-recall.test.ts` (`WF-SRT-01`), `test/squirrelevant-errors.test.ts` (`WF-SRT-01`)

| Step | Surface | Action | State & Output | Next |
|---|---|---|---|---|
| 1 | Context | Copy the full id from the note, such as `tool-result:<call-id>` | The exact id | Step 2 |
| 2 | CLI | Run `squirrelevant recall <id>` | The original text | Done |

- **Recovery & edge branches:**
  - **Id mistyped:** exit `1`, with the nearest stored ids → compare them with the note, then rejoin Step 2.
  - **Id expired:** none of the named ids is the one of the note → read the source again, clean end.

---

## `WF-SRT-02` — Put the gateway in place, switch it off or remove it

- **Kind:** `ops`
- **Traces to:** `SRQ-SRT-009`, `SRQ-SRT-013`, `SRQ-SRT-014`, `SRQ-SRT-015`
- **Actor & surfaces:** Developer or agent · `squirrelevant` CLI, `config.json`
- **Trigger:** Setup, suspected trouble with the gateway, or removal
- **Interaction budget:** `3` commands for the setup; `1` change to switch off
- **Success criterion:** `squirrelevant doctor` exits `0`, or the previous addresses are restored
- **Proof:** `test/squirrelevant-lifecycle.test.ts` (`WF-SRT-02`), `test/squirrelevant-update.test.ts` (`WF-SRT-02`), `test/squirrelevant-runtime-toggle.test.ts` (`WF-SRT-02`), `test/squirrelevant-opencode-v2.test.ts` (`WF-SRT-02`)

| Step | Surface | Action | State & Output | Next |
|---|---|---|---|---|
| 1 | CLI | Run `squirrelevant init` | Exit `1` and a preview; nothing is written | Step 2 |
| 2 | CLI | Run `squirrelevant init --yes` | Addresses backed up and routed; an existing configuration is kept | Step 3 |
| 3 | CLI | With the gateway running, run `squirrelevant doctor` | Each check, with a command for each failure | Step 4 |
| 4 | `config.json` | To rule out the gateway, set `"switch": false` | Calls pass unchanged within 200 ms | Step 5 |
| 5 | CLI | To remove it, run `squirrelevant uninstall` | Old addresses restored; the configuration stays | Done |

- **Recovery & edge branches:**
  - **An address leads elsewhere:** `doctor` names it → run `squirrelevant update`, which keeps the configuration, then rejoin Step 3.
  - **`doctor` reports a self loop:** its command uses `--force`, which overwrites the tuned configuration → ask the developer first, then rejoin Step 3.
  - **No backup:** `uninstall` refuses → restore the addresses by hand, clean end.
