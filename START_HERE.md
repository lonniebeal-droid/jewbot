# JEWBOT — START HERE

Look. Jewbot is your own Cursor. It runs on **your** machines, on **free local models** through Ollama, and it don't send a dime to nobody. No subscription. No API bill. If something tries to spend money, Jewbot shuts it down.

The main README is the owner's manual — 25K characters of plumbing. This page is the front door. Read this, then go do something.

## The 3-step version

1. **Set it up (one command):**
   - Mac / Linux / Pi: `bash scripts/setup-jewbot.sh`
   - Windows / the Dell: `powershell -ExecutionPolicy Bypass -File .\scripts\setup-jewbot.ps1`
   - Scared? Add `--dry-run` (or `-DryRun`) first. It shows you every move and touches nothing.
2. **Turn it on:** `npm start` — the Jewbot window pops up.
3. **Bark at it:** click **Agent**, type plain English, hit **Send**. Example:
   `List this project and read README.md. Tell me the one-line description.`

That's it. You're running.

## Where to go next

| You want to… | Read this |
|---|---|
| Install it on the Mac, Dell, Linux box, or Pi | [docs/INSTALL.md](docs/INSTALL.md) |
| Do your first real task in 5 minutes | [docs/FIRST_RUN.md](docs/FIRST_RUN.md) |
| Know what to say to it | [docs/BARK_COMMANDS.md](docs/BARK_COMMANDS.md) |
| Read every knob and env var | [README.md](README.md) |

## The rules Jewbot won't break (even if you yell)

- **$0.** Paid and public model hosts get refused. Don't set `JEWBOT_ALLOW_PAID`. Ever. Unless you actually mean to pay.
- **No surprise edits.** Every file change shows a diff. Nothing gets written till you hit **Accept**.
- **No surprise damage.** `rm -rf`, force-push, `git reset --hard` and that whole crew pop a confirm box. **Cancel** is the default.
- **No logging in for you.** DistroKid, Spotify, payment, rental-site publish — those stay human gates. Jewbot preps, you press the button.

## When it acts up

| What you see | What you do |
|---|---|
| Modules panel says Ollama **down** | Hit **Restart Ollama** in the Modules panel. Still down? Run `ollama serve` in a terminal. |
| "model not found" | `ollama pull qwen2.5-coder:7b` (Pi: `qwen2.5-coder:1.5b`) |
| Big job marked **failed** for "too many steps" | Give that task a bigger budget — see [Cascade budgets](docs/FIRST_RUN.md#step-6--run-a-queue-cascade). |
| Mac says the app is from an unidentified developer | Right-click Jewbot → **Open** → **Open**. It's unsigned on purpose (signing costs money). |
| Windows SmartScreen freaks out | **More info** → **Run anyway**. Same reason. |

Built by Lonnie Beal. Atlanta. $0 lane. Let's get it.
