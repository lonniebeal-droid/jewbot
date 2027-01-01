# Changelog

All notable changes to Jewbot are listed here. The packaged app version comes from `package.json`.

## 0.6.0 (unreleased)

### Terminal command approval

- In the desktop app, every command the agent wants to run with `run_terminal` or `ssh_exec` waits for the owner unless it is on the workspace allowlist. The card shows the command, the working directory, the host (`local` or the SSH target), and the agent's reason (`args.reason`). Actions: **Run once**, **Always allow this exact command**, **Always allow prefix** (editable prefix), and **Deny** with an optional note that goes back to the agent as `DENIED: ... Owner note: ...`. No answer, Stop, or a 10 minute timeout denies.
- The allowlist is saved per workspace in `.jewbot/terminal-approval.json` and can be edited from **Command approval** in the Modules panel. Defaults: `ls`, `pwd`, `cat`, `git status`, `git diff`, `git log` (prefixes). A chained command (`;`, `&&`, `||`, `|`, `&`, newlines, subshells) is allowlisted only when every part is. Command substitution (`$(...)`, backticks, `<(...)`), redirects, background jobs, env assignments, wrappers such as `sudo`, and write-capable flags such as `git diff --output` never match.
- Destructive commands and file-changing commands (`rm`, `mv`, ...) keep their existing confirm dialog. The allowlist never skips it.
- Headless, cascade, and inbox runs have no approval card and keep the destructive-only gate. The terminal and SSH panels run commands the owner typed, so they are unchanged.
- Unchecking "Ask before every agent command" in **Command approval** (`"enabled": false`) restores the old destructive-only behavior. Default is on.
- `npm run test:terminal-approval` covers the matcher, the store, both agent tools, deny notes, always-allow, the destructive gate, the off switch, and headless runs.

### Composer review for multi-file agent edits

- In the desktop chat, agent content edits (`write_file`, `apply_edit`, `propose_edit`) are staged in the Composer panel instead of stopping at one Accept card per file. The agent gets a `STAGED` observation and can keep proposing edits to other files. Nothing is written until **Apply accepted**.
- Staged agent edits are reviewed per file or per hunk, like editor-buffer entries. A second proposal for the same path replaces the earlier staged one. **Clear batch** drops every staged file without touching the disk.
- The **Review agent edits here** checkbox is on by default. Turning it off brings back the single-file Accept card.
- Secret paths, deletes, renames, cascade tasks, and headless runs keep their existing gates. They are not staged.
- Apply checks every accepted file first and writes nothing if a file changed on disk after it was staged. Undo refuses to overwrite a file edited after the batch was applied, and undo of a file the batch created removes that file again.
- Composer hunks are applied by line position from the diff. Before, hunks were matched by text, so a pure insertion landed at the top of the file, a repeated line could be changed in the wrong place, a file with no trailing newline failed to apply, and a new file lost its trailing newline.
- `npm run test:composer-agent` covers staging across three files, per-hunk review, new files and their undo, restaging, the stale-file guard, the toggle, secret paths, deletes, and the hunk edge cases.

### Cascade budget and Ollama autostart

- A cascade task may set `max_steps` and `max_wall_time_sec` in `.jewbot/cascade.json`. Absent fields keep the env defaults (`JEWBOT_CASCADE_MAX_STEPS` 8, `JEWBOT_CASCADE_MAX_MS` 180000). The receipt names the budget and whether it was a per-task override or the default.
- On boot, before module health checks, Jewbot probes local Ollama and the host registry. When `127.0.0.1:11434` is down and `JEWBOT_OLLAMA_AUTOSTART` is not `0`, it starts `ollama serve` in the background (`~/.jewbot/ollama.log`) and polls `/api/tags` until 30 seconds have elapsed. Each probe is limited to the time still left in that budget. Success logs `OLLAMA_AUTOSTART_OK`. Failure marks the Ollama module down with `autostart_failed` and does not block boot. **Restart Ollama** stops only the serve process Jewbot started, then launches it again. A process Jewbot did not start is left running, and the Modules panel shows that message. If nothing is listening, the button starts a local serve.

### Music release metadata

- `music_generate_metadata` reads Suno export filenames from the open project, drafts DistroKid track titles and release notes on local Ollama, and writes `.jewbot/music-release.json`.
- DistroKid login, Spotify login, and payment stay blocked human gates. Every run writes `.jewbot/receipts/<id>.md` with `spend: $0`.
- Suno export filenames are collected before unrelated audio can fill the scan.

### TwinRent publish prep

- `twinrent_mark` advances title, description, photos, and price on `.jewbot/twinrent-plan.json`. Publish stays blocked and cannot be marked done.
- `twinrent_draft` still uses local Ollama after `assertLocalSpendOnly` and now stores the staged note on that plan. Every draft and mark writes `.jewbot/receipts/<id>.md` with `spend: $0`.

### Echo worker

- `echo_task` still answers on local Ollama after `assertLocalSpendOnly`, then enqueues a follow-up on `.jewbot/cascade.json`. The runner is not started and human gates are not approved.
- Every Echo run writes `.jewbot/receipts/<id>.md` with the timestamp, module, receipt id, follow-up task id, status, and `spend: $0`. A credential or keystroke task writes a refused receipt that does not store the task text, and does not enqueue.
- A follow-up is appended on the cascade runner already open for that project. A `running` task on disk stays running.

### Desktop agent flow

- SSH sessions for a saved device dial `tailscale_ip` when that field is set. `remote_read` and `remote_write` use the open SFTP session, and a remote write still waits for Accept.
- `delete_file`, `rename_file`, and shell `rm` / `mv` / `rename` show a dry-run diff or command preview and do nothing until the owner accepts.
- Chat lines, the last goal, and a pending approval are stored in `.jewbot/session.json` and loaded again after a restart.
- The desktop agent uses the blunt `based` voice unless `~/.jewbot/settings.json` sets `persona` to `off` or another value. The voice text still forbids weakening a gate.

### Action inbox

- Polls a ju-command-center inbox (`inbox/*.json`), claims with an atomic rename to `work/<id>.claimed.json`, and writes `receipts/<id>.json`.
- Receipts include date/time, project, worker, changes, verification, receipt id, status `VERIFIED` / `PARTIAL` / `BLOCKED`, blocker, next action, and `spend=$0`.
- A step that needs a person is `BLOCKED`. Confirm gates are not auto-approved. A public inbox URL is refused.

### SSH device identity

- A host in `~/.jewbot/hosts.json` can name a device (`mac`, `dell`, `pi`, `pixel`, `iphone`) plus `tailscale_ip`, `tailscale_hostname`, `os`, and `role`.
- Each device keeps its own `privateKeyPath`. The key file is not read into the host record, and an inline private key is refused.
- `tailscale_ip` must sit in `100.64.0.0/10`.

### Bounded files

- Agent reads and writes refuse a file over 200,000 characters instead of silently truncating it.
- After every Accepted write, local and SFTP, the file is read back and the SHA-256 must match. A mismatch throws.

### Street Trader curriculum

- The existing `street-trader` module now cites a read-only curriculum export, ranked with the M11 `nomic-embed-text` index and a keyword fallback when Ollama embeddings are down.
- `src/modules/street_trader` re-exports that module and its tool JSON schemas. The registry id stays `street-trader`.
- A session receipt appends to a local JSONL file. The Master 3 continuation exporter targets `1uKlLWyaa6Q8dOC22Z-jWXCRWXr_lAYdxU-QRi69bjh4`, stays stubbed and off, and has no credentials in the repo.
- When local Ollama is offline, `street_ask` still passes `assertLocalSpendOnly` and returns `local model offline` instead of calling a paid host.

### Persona

- `persona: "based"` in `~/.jewbot/settings.json` adds a witty, blunt, profane voice to the agent system prompt.
- The setting is off unless that exact value is present. It does not approve a destructive command, a secret, a paid host, or a file write.

## 0.5.0 — 2026-11-21

Production checks on free GitHub-hosted runners. No paid APIs and no repository secrets.

- An Ubuntu job installs Ollama from the official install script, pulls `qwen2.5-coder:0.5b` and `nomic-embed-text`, and runs a headless agent task (read, propose, Accept, test) plus a fill-in-the-middle call and an embedding.
- An Electron job opens the window under Xvfb and waits until the Monaco editor mounts.
- The README user guide covers install on Mac, Windows, and a Raspberry Pi, first-run Ollama, LAN hosts, SSH hosts, MCP, rules, and the safety gates.

## 0.4.0 — 2026-11-21

Local MCP, background tasks on a LAN host, and offline docs. Installers stay unsigned. This changelog does not push a git tag.

### M19 — MCP client

- Stdio servers come from `~/.jewbot/mcp.json`. A URL, token, or password in that file is refused.
- `mcp_call` reaches the agent only after that server's allow toggle is on. Off means the process does not start.
- The MCP panel lists the local servers.

### M20 — Background agents

- Queue a goal on an allowlisted LAN SSH host. The command talks only to `127.0.0.1:11434` on that host.
- Public and paid hosts are refused. The reply comes back as a diff.
- Accept writes the files. The run itself does not.

### M21 — Local docs

- `@docs` searches rows in the M11 embedding store. A chosen local folder is indexed there.
- A public http(s) page is fetched once and cached under `.jewbot/index`. The next index uses the cache.
- Paid-provider hosts are refused. A codebase reindex keeps the `docs:` rows.

## 0.3.0 — 2026-11-21

Remote workspace, the agent loop, local model choice, and project rules. Installers stay unsigned. This changelog does not push a git tag.

### M15 — Remote SSH workspace

- Open a folder on a host from `~/.jewbot/hosts.json` over SFTP.
- The file tree, editor save, and text search stay inside that remote root.
- A remote terminal command is `cd` into the folder, then the command. Host-key confirm and the destructive grant still apply. Unknown hosts are refused.

### M16 — Agent loop v2

- Plan, act, and observe with a step budget (`maxSteps` or `JEWBOT_AGENT_MAX_STEPS`, default 12).
- Invalid JSON tool calls from a small local model are retried before the step is spent.
- Fix tests runs the command through the terminal first. Destructive commands stay behind the confirm grant.
- Stop still aborts the running request.

### M17 — Model manager

- List and pull models on a local or LAN Ollama host. Public hosts are refused.
- Delete uses the confirm grant. The window asks before the grant is minted.
- Chat, autocomplete, embeddings, and inline edit read their model from `~/.jewbot/settings.json` when that file sets one. An env override still wins. Other keys in the file are left in place.

### M18 — Rules

- `.jewbot/rules.md` and a `rules.md` in the active folder and its parents are added to the agent system prompt.
- The Rules checkbox writes `rules` in `~/.jewbot/settings.json`. Off means those files stay out of the prompt. Missing settings leave rules on. Other keys in the file stay put.

### Window wiring

- Ctrl/Cmd+K in the editor asks local Ollama for an inline edit and shows Accept / Reject.
- The chat box expands `@file`, `@folder`, and `@codebase` with `expandMentions` before send.
- The window has a composer panel: add the editor buffer, accept or reject each file or hunk, apply, and undo the batch.
- A git sidebar runs status, diff, stage, unstage, commit, and branch switch. Push, reset, and clean ask first and use the confirm grant. Commit does not push.
- `npm run build` copies Monaco `vs/` into `dist/renderer` and fails if that package is missing, so dev and packaged builds mount the editor.

## 0.2.0 — 2026-11-21

Cursor-parity editor work on local Ollama only. Installers stay unsigned. This changelog does not push a git tag.

### M9 — Editor

- Monaco pane (`#monacoEditor`) with file tabs and a project tree.
- Dirty tabs show a `•` marker.
- Ctrl/Cmd+S writes human typing immediately inside the project jail.
- Agent text stays on the M3 diff until the owner presses Accept.

### M10 — Tab autocomplete

- Inline ghost text from Ollama fill-in-the-middle (`POST /api/generate` with `suffix`).
- Default model `qwen2.5-coder:1.5b` (`JEWBOT_COMPLETE_MODEL` overrides it).
- Debounced and cancellable. Tab accepts, Esc dismisses.
- Disabled when the host registry has no healthy local Ollama. Every generate call passes `assertLocalSpendOnly`.

### M11 — Semantic codebase index

- Local embeddings via Ollama `POST /api/embed` with `nomic-embed-text`, stored in `.jewbot/index/vectors.json`.
- Re-index skips unchanged files and paths ignored the same way as M4 (`.gitignore`, `node_modules`, `dist`, `.git`, secrets).
- Agent tool `semantic_search`. Chat mentions `@file`, `@folder`, and `@codebase` expand locally.

### M12 — Composer

- Multi-file agent edits land in one review batch.
- Accept or reject a whole file or one hunk.
- Apply writes only the accepted text. One undo restores every file in that apply.

### M13 — Git panel

- Status, staged and unstaged diffs, stage, unstage, commit, and branch switch stay local.
- A commit message can be drafted on local Ollama after `assertLocalSpendOnly`.
- Push, force-push, reset, and clean wait for the existing confirm grant. Commit never pushes.

### M14 — Inline edit

- A selection plus a prompt goes to local Ollama after `assertLocalSpendOnly`.
- The model reply replaces only that selection and is shown as a unified diff.
- Accept writes it. Reject leaves the file alone.

## 0.1.0 — 2026-11-10

First installable build. Milestones M0 through M7, plus the local modules and LAN routing below. Installers are unsigned. Code signing and Apple notarization are off because they cost money. That stays an owner decision. Spend stays $0.

### LAN multi-host Ollama routing (#17)

- Host registry in `JEWBOT_OLLAMA_HOSTS` or `~/.jewbot/ollama-hosts.json`. List order is the fallback order (mac, dell, pi, then `127.0.0.1:11434`).
- Each host passes `assertLocalSpendOnly` before `GET /api/tags`. Only loopback, private LAN, Tailscale `100.64.0.0/10`, and IPv6 unique-local addresses are contacted.
- Hub `health()` lists every host and selects the first healthy host that has the requested model. Public and paid hosts are not fetched. No new SSH actions.

### TwinRent (#16)

- Local listing checklist in `.jewbot/twinrent-plan.json`. The file stores step ids and statuses. The publish step stays blocked.
- `twinrent_draft` uses local Ollama after `assertLocalSpendOnly`. Credentials, keystrokes, and tenant contacts are refused. Nothing is posted to a rental site.

### Echo (#15)

- Local worker on Ollama at `http://127.0.0.1:11434`, model `tinyllama`.
- `health()` pings `GET /api/tags`. `echo_task` calls `chatOnce` after `assertLocalSpendOnly`.
- Credential and keystroke requests do not fetch. There is no cloud agent.

### Music release (#14)

- Local weekly album checklist in `.jewbot/music-release.json`.
- Agent tools: `music_list_releases`, `music_next_free`, `music_mark`. Marking a release done waits for the owner.
- DistroKid, store login, and payment stay human gates. Optional notes use local Ollama only.

### M7 — Packaging

- electron-builder config for macOS dmg and zip (arm64 and x64), Linux AppImage and deb (x64 and arm64), and Windows NSIS (x64).
- `npm run dist`, `dist:linux`, `dist:mac`, and `dist:win`. `node-pty` and ssh2's optional `cpu-features` are rebuilt with `electron-builder install-app-deps` (`@electron/rebuild`). ssh2's optional `sshcrypto.node` is left out: Electron does not export the OpenSSL symbols it needs, and ssh2 uses its JavaScript crypto instead.
- Header version badge and an About dialog read `package.json` (`0.1.0`). `--jewbot-version` prints the same version and exits.
- GitHub Actions (`.github/workflows/build.yml`): pull requests run typecheck and `npm test`. A `v*` tag builds the installers and uploads them to a draft GitHub Release. The workflow does not publish the release and does not need repository secrets.
- Raspberry Pi (64-bit) uses the arm64 packages and a small Ollama model (`qwen2.5-coder:1.5b`).

### M6 — Cascade

- A task queue in the open project's `.jewbot/cascade.json` runs one local-model task, then starts the next.
- A step that needs a person (destructive command, file Accept, secret read, SSH host key, passphrase) is marked blocked and skipped. The model cannot approve it.
- Optional acceptance command. Stop and Pause. One markdown receipt per finished task.

### M5 — SSH

- Sessions via `ssh2` to hosts listed in `~/.jewbot/hosts.json`.
- First connection shows the host-key fingerprint and stores it only after you confirm.
- Streamed remote exec. Destructive remote commands use the same confirmation grant as the local terminal.
- Passphrases stay in memory for the session and are not written to the hosts file.

### M4 — Project context

- Gitignore-aware index of the open folder: compact tree, `find_files`, `search_context`.
- Skips secrets, binaries, `node_modules`, `.git`, and symlinks that point outside the project.
- The model receives a short snapshot, not the whole repo. Embeddings are not required.

### M3 — File edits

- `write_file` and `apply_edit` show a unified diff.
- Nothing is written until Accept. Reject leaves the file alone. Undo restores the previous bytes.
- Secret paths need that confirm. Ignored directories stay closed.

### M2 — Terminal

- The terminal panel streams stdout and stderr for a command in the open project.
- Destructive patterns (`rm -rf`, `git push --force`, and the rest) open a confirm dialog. Cancel does not run the command.
- A model flag such as `approved: true` does not skip the dialog.

### M1 — Ollama chat

- Streaming chat and agent modes against local Ollama (`http://127.0.0.1:11434` by default).
- Agent tools `read_file` and `list_dir`, jailed to the open project.
- A non-local or paid host is refused unless `JEWBOT_ALLOW_PAID=1`.

### M0 — Scaffold

- Electron and TypeScript app, module layout, and the safety smoke.
- Default spend gate is local-only.
