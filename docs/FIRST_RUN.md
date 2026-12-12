# First run: turn it on, do one real thing (5 minutes)

You ran the setup script ([INSTALL.md](INSTALL.md)). Now let's make Jewbot earn its keep.

## Step 1 — Turn it on

~~~bash
npm start
~~~

Windows: same command in PowerShell. The Jewbot window opens with Chat on the left and Terminal, SSH, Modules, Cascade panels around it.

## Step 2 — Make sure the brain is awake

On boot Jewbot checks Ollama on `127.0.0.1:11434` (and any hosts in `~/.jewbot/ollama-hosts.json`). If local Ollama is down, it starts `ollama serve` by itself, logs to `~/.jewbot/ollama.log`, and waits up to 30 seconds. Look at the **Modules** panel:

- **ok** — you're good.
- **down** with `autostart_failed` — click **Restart Ollama**. Still down? Open a terminal and run `ollama serve`, then hit **Refresh**.

Don't want auto-start? Set `JEWBOT_OLLAMA_AUTOSTART=0`. The **Restart Ollama** button still works.

> Autostart + Restart Ollama came in PR #47 (merged to main 2026-12-12).

## Step 3 — Point it at a project

Click **Open project** and pick a folder. Jewbot can only read and write inside that folder. Or start it already aimed:

~~~bash
JEWBOT_PROJECT_ROOT="$PWD" npm start
~~~

## Step 4 — First bark

Pick **Agent** (it can use tools) — **Chat** is the same brain with no tools. Type this and hit **Send**:

~~~text
List this project and read README.md. Tell me the one-line description.
~~~

You'll see words stream in and tool cards pop up (`list_dir`, `read_file`). That's the agent working. **Stop** kills it mid-sentence if it's rambling.

## Step 5 — Let it change a file (safely)

~~~text
Add a "Local-first." line under the title in README.md.
~~~

Jewbot shows a diff. **Accept** writes it. **Reject** (or Escape) leaves the file alone. Changed your mind after Accept? **Undo**.

## Step 6 — Run a queue (Cascade)

Got a list of jobs? Open the **Cascade** panel, fill in a Title, a Prompt, and (optional) an Acceptance command, hit **Add task**, then **Start**. Jewbot runs them one after another and writes a receipt for each one at `.jewbot/receipts/<id>.md`.

~~~text
Title: Readme check
Prompt: Read README.md and reply with FINAL and the one-line description.
Acceptance: node -e "process.exit(0)"
~~~

**Big jobs need a bigger budget.** By default a task gets 8 steps and 3 minutes, then it's marked **failed**. For a long lane, open `.jewbot/cascade.json` in the project and add two fields to that task:

~~~json
{ "title": "Long lane", "prompt": "…", "max_steps": 30, "max_wall_time_sec": 900 }
~~~

The receipt says which budget it used (per-task override or default). Machine-wide defaults: `JEWBOT_CASCADE_MAX_STEPS` and `JEWBOT_CASCADE_MAX_MS`.

> Per-task cascade budgets came in PR #47 (merged to main 2026-12-12).

Cascade will **not** approve dangerous stuff for you. If a task needs a destructive command, a file write, a secret, or an SSH key confirm, it gets marked **blocked** and the runner moves on. You handle that step yourself.

## Step 7 — Use the workers (Echo, TwinRent, music-release)

These run on local Ollama only and every run drops a receipt in `.jewbot/receipts/` with `spend: $0`.

| Worker | Bark this | What happens |
|---|---|---|
| Echo | "Use echo_task: summarize today's TODO.md and queue a follow-up." | Answers on local `tinyllama`, then adds a follow-up task to `.jewbot/cascade.json`. It doesn't hit Start for you. Needs `ollama pull tinyllama` (or run setup with `--with-echo`). |
| TwinRent | "twinrent_draft a listing note for the 2BR, then twinrent_mark title done." | Stages the note in `.jewbot/twinrent-plan.json` and walks the checklist: title → description → photos → price. **Publish stays a human gate.** |
| music-release | "Run music_generate_metadata on this folder." | Reads Suno export filenames in the open project, drafts DistroKid titles + release notes, writes `.jewbot/music-release.json`. **DistroKid login, Spotify login, and payment stay blocked.** |

> Echo follow-ups, TwinRent publish-prep, and `music_generate_metadata` came in PR #46, which landed on main as rebased PR #48 (2026-12-12).

## Step 8 — Check your receipts

~~~bash
ls .jewbot/receipts/
~~~

Every cascade task and every worker run leaves one. That's the paper trail.

You're done. Keep [BARK_COMMANDS.md](BARK_COMMANDS.md) open — it's the cheat sheet.
