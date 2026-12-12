# Install Jewbot (the no-BS version)

Everything here is free. If a step asks for a credit card, you took a wrong turn — stop.

## What you need

| Thing | Why | Check it |
|---|---|---|
| Node.js 20+ | Jewbot is TypeScript + Electron | `node -v` |
| npm | installs the dependencies | `npm -v` |
| git | grabs the code | `git --version` |
| Ollama | the free local brain | `ollama --version` |

Get Node from https://nodejs.org (LTS). Get Ollama from https://ollama.com. Both free.

## Fast path: the one-click setup script

The script checks all of the above, refuses paid settings, installs npm packages, makes sure Ollama answers on `127.0.0.1:11434`, and pulls the right model for the machine. It never deletes anything and it's safe to run twice.

### Mac (Apple silicon or Intel) and Linux

~~~bash
git clone https://github.com/lonniebeal-droid/jewbot.git
cd jewbot
bash scripts/setup-jewbot.sh --dry-run   # look first, touches nothing
bash scripts/setup-jewbot.sh             # do it for real
npm start
~~~

### Windows / the Dell

Open **PowerShell** (not Admin needed):

~~~powershell
git clone https://github.com/lonniebeal-droid/jewbot.git
cd jewbot
powershell -ExecutionPolicy Bypass -File .\scripts\setup-jewbot.ps1 -DryRun
powershell -ExecutionPolicy Bypass -File .\scripts\setup-jewbot.ps1
npm start
~~~

`-ExecutionPolicy Bypass` only applies to that one run. It doesn't change your system setting.

### Raspberry Pi (64-bit OS only)

Same as Linux. The script sees `aarch64` and pulls the small model (`qwen2.5-coder:1.5b`) because a 7B model will cook a Pi. Start it with:

~~~bash
JEWBOT_MODEL=qwen2.5-coder:1.5b npm start
~~~

## Script switches

| Mac/Linux | Windows | What it does |
|---|---|---|
| `--dry-run` | `-DryRun` | Prints every step, runs nothing that changes anything |
| `--model NAME` | `-Model NAME` | Pull/use a different local model |
| `--no-pull` | `-NoPull` | Skip `ollama pull` |
| `--with-echo` | `-WithEcho` | Also pull `tinyllama` (the Echo worker's model) |
| `--start` | `-Start` | Launch `npm start` when setup finishes |
| `--help` | `-Help` | Show the switches |

## What the script will NOT do

- Install Node or Ollama behind your back. It tells you where to get them and stops.
- Use `sudo`, delete files, reset git, or push anything.
- Set `JEWBOT_ALLOW_PAID`. If it finds that set, it warns you loud and clears it for its own run.
- Talk to any Ollama that isn't local. A non-local `OLLAMA_HOST` makes it stop with exit code 3.

## Prebuilt installers (optional)

You can also build installers yourself: `npm run dist` (this OS), `npm run dist:mac`, `npm run dist:linux`, `npm run dist:win`. They're **unsigned** (signing costs money), so macOS Gatekeeper and Windows SmartScreen will complain once. The full rundown is in [README.md](../README.md#install).

## Prove it works without Ollama

~~~bash
npm run typecheck
npm test
~~~

Those smokes mock the model, so they pass even with Ollama off. Next stop: [FIRST_RUN.md](FIRST_RUN.md).
