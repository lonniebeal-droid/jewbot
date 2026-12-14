# Bark commands — what to say to Jewbot

Type these in the chat box with **Agent** selected. Plain English works; these are just the phrasings that hit the right tool every time. Every tool named here is real and lives in the repo.

## Look around

| Say this | Tool it uses |
|---|---|
| "Give me the lay of the land in this project." | `get_project_summary` |
| "Find every .ts file under src." | `find_files` |
| "Where is ContextIndexer defined? Show the file and line." | `search_context` |
| "List the src folder." | `list_dir` |
| "Read package.json and tell me the test commands." | `read_file` |

## Change stuff (you still hit Accept)

| Say this | Tool it uses |
|---|---|
| "Add a 'Local-first.' line under the title in README.md." | `apply_edit` |
| "Write a new file notes/todo.md with these three items: …" | `write_file` |

Nothing is written till you press **Accept**. **Reject** = nothing happens. **Undo** = put it back.

## Run commands

| Say this | Tool it uses |
|---|---|
| "Run echo jewbot in the terminal and tell me what it printed." | `run_terminal` |
| "Run npm test and tell me what failed." | `run_terminal` |

Dangerous commands (`rm -rf`, `git push --force`, `git reset --hard`, `git clean -fd`, `mkfs`, `dd`) pop a confirm box. Cancel is the default. The model can't approve itself.

## Hit the other boxes (Dell, Pi, Mac) over SSH

First list them in `~/.jewbot/hosts.json` (see README → "SSH to another machine"). Then:

| Say this | Tool it uses |
|---|---|
| "List SSH hosts." | `ssh_list_hosts` |
| "Connect to pi and run uname -a." | `ssh_connect` + `ssh_exec` |
| "Disconnect from pi." | `ssh_disconnect` |

First connect shows a `SHA256:` fingerprint — you hit **Trust this key**, not the bot.

## Workers

| Say this | Tool it uses |
|---|---|
| "Use echo_task: draft a reply plan for these notes and queue a follow-up." | `echo_task` |
| "Show the TwinRent checklist." | `twinrent_list` |
| "What's the next TwinRent step?" | `twinrent_next` |
| "twinrent_draft a listing note: 2BR, 1BA, Westside, $1,450." | `twinrent_draft` |
| "Mark the TwinRent title step done." | `twinrent_mark` |
| "Run music_generate_metadata on this folder." | `music_generate_metadata` |
| "Show this week's music releases." | `music_list_releases` |
| "Do the next free music step." | `music_next_free` |
| "Mark this week's release done." (after **you** uploaded it) | `music_mark` |

Human gates that stay locked no matter how you phrase it: DistroKid login, Spotify login, payment, TwinRent publish.

## Buttons you'll actually use

| Button | Where | What it does |
|---|---|---|
| **Restart Ollama** | Modules panel | Kills and relaunches `ollama serve` (PR #47) |
| **Refresh** | Ollama / Modules | Re-checks health |
| **Start / Pause / Add task** | Cascade panel | Run the queue |
| **Stop** | Chat | Kill the current run |
| **Accept / Reject** | Diff view | Approve or toss an edit |
| **Run / Kill** | Terminal, SSH | Run or kill a command |
| **Open project** | Top bar | Pick the folder Jewbot can touch |

## Terminal commands (for you, not the bot)

| Command | What it does |
|---|---|
| `npm start` | Build and open Jewbot |
| `npm run typecheck` | Type check, no model needed |
| `npm test` | Full smoke suite, model is mocked |
| `npm run test:cascade-budget` | Prove per-task budgets work |
| `npm run test:ollama-autostart` | Prove Ollama autostart works |
| `npm run test:echo` | Echo worker smoke |
| `npm run test:twinrent` | TwinRent smoke |
| `npm run test:music` | music-release smoke |
| `npm run dist` | Build an installer for this machine (unsigned) |
| `ollama pull qwen2.5-coder:7b` | Get the default model |
| `ollama serve` | Start Ollama by hand |
