#!/usr/bin/env bash
# Jewbot one-click setup — macOS / Linux / Raspberry Pi (64-bit).
# $0. Idempotent. Never deletes anything, never uses sudo, never sets JEWBOT_ALLOW_PAID.
# Usage: bash scripts/setup-jewbot.sh [--dry-run] [--model NAME] [--no-pull] [--with-echo] [--start] [--help]
set -u

DRY_RUN=0
MODEL=""
PULL=1
WITH_ECHO=0
START=0
OLLAMA_URL="${OLLAMA_HOST:-http://127.0.0.1:11434}"

say()  { printf '%s\n' "[jewbot] $*"; }
warn() { printf '%s\n' "[jewbot] WARN: $*" >&2; }
die()  { printf '%s\n' "[jewbot] STOP: $1" >&2; exit "${2:-1}"; }
run()  {
  if [ "$DRY_RUN" -eq 1 ]; then say "DRY-RUN would run: $*"; return 0; fi
  say "running: $*"; "$@"
}

usage() {
  cat <<'EOF'
Jewbot setup (free, local, safe to run twice)
  --dry-run      show every step, change nothing
  --model NAME   local Ollama model (default: qwen2.5-coder:7b, Pi: qwen2.5-coder:1.5b)
  --no-pull      skip "ollama pull"
  --with-echo    also pull tinyllama (Echo worker model)
  --start        run "npm start" when done
  --help         this
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=1 ;;
    --model) shift; [ $# -gt 0 ] || die "--model needs a name" 2; MODEL="$1" ;;
    --model=*) MODEL="${1#--model=}" ;;
    --no-pull) PULL=0 ;;
    --with-echo) WITH_ECHO=1 ;;
    --start) START=1 ;;
    -h|--help) usage; exit 0 ;;
    *) usage; die "unknown option: $1" 2 ;;
  esac
  shift
done

[ "$DRY_RUN" -eq 1 ] && say "DRY-RUN mode: nothing gets installed, pulled, started, or written."

# 1) Zero-cost guard
if [ -n "${JEWBOT_ALLOW_PAID:-}" ] && [ "${JEWBOT_ALLOW_PAID}" != "0" ]; then
  warn "JEWBOT_ALLOW_PAID is set. That's the 'spend money' switch. Clearing it for this run."
  warn "Remove it from your shell profile unless the owner approved paid providers."
  unset JEWBOT_ALLOW_PAID
fi
say "spend: \$0 (paid hosts stay refused)"

case "$OLLAMA_URL" in
  http://127.0.0.1:*|http://localhost:*|127.0.0.1:*|localhost:*|http://\[::1\]:*) ;;
  *) die "OLLAMA_HOST=$OLLAMA_URL is not local. This script only talks to local Ollama. Unset OLLAMA_HOST and rerun." 3 ;;
esac
case "$OLLAMA_URL" in http*) ;; *) OLLAMA_URL="http://$OLLAMA_URL" ;; esac

# 2) Machine + default model
OS="$(uname -s 2>/dev/null || echo unknown)"
ARCH="$(uname -m 2>/dev/null || echo unknown)"
if [ -z "$MODEL" ]; then
  if [ "$OS" = "Linux" ] && { [ "$ARCH" = "aarch64" ] || [ "$ARCH" = "arm64" ] || [ "$ARCH" = "armv7l" ]; }; then
    MODEL="qwen2.5-coder:1.5b"; say "Pi / ARM Linux detected -> small model $MODEL"
  else
    MODEL="qwen2.5-coder:7b"
  fi
fi
say "machine: $OS $ARCH, model: $MODEL"

# 3) Dependencies (we check, we don't install behind your back)
MISSING=0
if command -v node >/dev/null 2>&1; then
  NODE_V="$(node -v 2>/dev/null | sed 's/^v//')"; NODE_MAJOR="${NODE_V%%.*}"
  case "$NODE_MAJOR" in ''|*[!0-9]*) NODE_MAJOR=0 ;; esac
  if [ "$NODE_MAJOR" -ge 20 ]; then say "node v$NODE_V ok"; else warn "node v$NODE_V is too old. Need 20+ from https://nodejs.org"; MISSING=1; fi
else
  warn "node not found. Get Node 20+ LTS from https://nodejs.org"; MISSING=1
fi
if command -v npm >/dev/null 2>&1; then say "npm $(npm -v 2>/dev/null) ok"; else warn "npm not found (comes with Node)"; MISSING=1; fi
if command -v git >/dev/null 2>&1; then say "git ok"; else warn "git not found. Install git."; MISSING=1; fi
HAVE_OLLAMA=0
if command -v ollama >/dev/null 2>&1; then HAVE_OLLAMA=1; say "ollama ok"; else
  warn "ollama not found. Free install: https://ollama.com (Linux/Pi official script is on that page — you run it, not me)"
  MISSING=1
fi
if [ "$MISSING" -eq 1 ] && [ "$DRY_RUN" -eq 0 ]; then die "install the missing pieces above, then rerun. Nothing was changed." 4; fi

# 4) Find the repo
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
if [ ! -f "$REPO_DIR/package.json" ] || ! grep -q '"name": "jewbot"' "$REPO_DIR/package.json"; then
  die "run this from inside the jewbot repo (git clone https://github.com/lonniebeal-droid/jewbot.git)" 5
fi
say "repo: $REPO_DIR"

# 5) npm packages (skip if already there)
if [ -f "$REPO_DIR/node_modules/.package-lock.json" ]; then
  say "node_modules already installed — skipping npm install"
else
  (cd "$REPO_DIR" && run npm install) || die "npm install failed — scroll up for the error" 6
fi

# 6) Ollama up?
ollama_up() { command -v curl >/dev/null 2>&1 && curl -fsS --max-time 3 "$OLLAMA_URL/api/tags" >/dev/null 2>&1; }
if ollama_up; then
  say "Ollama answering at $OLLAMA_URL"
elif [ "$HAVE_OLLAMA" -eq 1 ]; then
  say "Ollama not answering. Jewbot autostarts it on boot (JEWBOT_OLLAMA_AUTOSTART), but we'll start it now so we can pull the model."
  if [ "$DRY_RUN" -eq 1 ]; then say "DRY-RUN would run: ollama serve (background, log ~/.jewbot/ollama.log)"; else
    mkdir -p "$HOME/.jewbot"
    nohup ollama serve >>"$HOME/.jewbot/ollama.log" 2>&1 &
    for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do ollama_up && break; sleep 2; done
    if ollama_up; then say "Ollama is up"; else warn "Ollama still not answering. Run 'ollama serve' yourself, then rerun."; fi
  fi
fi

# 7) Models (skip what's already pulled)
have_model() { [ "$HAVE_OLLAMA" -eq 1 ] && ollama list 2>/dev/null | awk 'NR>1{print $1}' | grep -qx "$1"; }
pull_model() {
  if have_model "$1"; then say "model $1 already pulled"; else run ollama pull "$1" || warn "pull failed for $1"; fi
}
if [ "$PULL" -eq 1 ]; then
  pull_model "$MODEL"
  if [ "$WITH_ECHO" -eq 1 ]; then pull_model tinyllama; fi
else
  say "--no-pull: skipping model pulls"
fi

# 8) Done
say "setup done. Next:"
say "  JEWBOT_MODEL=$MODEL npm start"
say "  then read START_HERE.md and docs/FIRST_RUN.md"
if [ "$START" -eq 1 ]; then (cd "$REPO_DIR" && JEWBOT_MODEL="$MODEL" run npm start); fi
exit 0
