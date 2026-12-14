#!/usr/bin/env bash
# Exercises setup-jewbot.sh against stub node/npm/git/ollama/curl in a throwaway HOME. No network, no real installs.
SUITE=dryrun; . "$(dirname "$0")/lib.sh"
T="$(mktemp -d)"; trap 'rm -r "$T"' EXIT   # only our own temp dir
mkrepo() { mkdir -p "$T/repo/scripts"; cp "$ROOT/scripts/setup-jewbot.sh" "$T/repo/scripts/"; cp "$ROOT/tests/fixtures/package.json" "$T/repo/package.json"; }
mkbin() { # $1 = dir, $2 = "up"|"down" ollama, $3 = models listed
  mkdir -p "$1"
  printf '#!/bin/sh\necho v22.11.0\n' > "$1/node"
  printf '#!/bin/sh\necho "npm $*" >> "%s/calls"\n[ "$1" = "-v" ] && echo 10.9.0\nexit 0\n' "$T" > "$1/npm"
  printf '#!/bin/sh\necho "git version 2.45.0"\n' > "$1/git"
  printf '#!/bin/sh\necho "ollama $*" >> "%s/calls"\nif [ "$1" = list ]; then echo "NAME ID SIZE MODIFIED"; for m in %s; do echo "$m abc 4GB now"; done; fi\nexit 0\n' "$T" "$3" > "$1/ollama"
  if [ "$2" = up ]; then printf '#!/bin/sh\nexit 0\n' > "$1/curl"; else printf '#!/bin/sh\nexit 7\n' > "$1/curl"; fi
  chmod +x "$1"/*
}
SYS="/usr/bin:/bin"
runit() { # env... -- args
  : > "$T/calls"; OUT="$(env -i HOME="$T/home" PATH="$BIN:$SYS" "$@" bash "$T/repo/scripts/setup-jewbot.sh" ${ARGS} 2>&1)"; RC=$?
}
mkrepo; mkdir -p "$T/home"

# 1 dry-run, everything present, Ollama down, nothing pulled yet
BIN="$T/bin1"; mkbin "$BIN" down ""; ARGS="--dry-run"; runit
check "dry-run exits 0" [ "$RC" -eq 0 ]
check "dry-run announces itself" grep -q "DRY-RUN mode" <<<"$OUT"
check "dry-run would npm install" grep -q "DRY-RUN would run: npm install" <<<"$OUT"
check "dry-run would start ollama" grep -q "DRY-RUN would run: ollama serve" <<<"$OUT"
check "dry-run would pull default model" grep -q "DRY-RUN would run: ollama pull qwen2.5-coder:7b" <<<"$OUT"
check "dry-run never ran npm install" bash -c "! grep -q 'npm install' '$T/calls'"
check "dry-run never ran ollama pull/serve" bash -c "! grep -Eq 'ollama (pull|serve)' '$T/calls'"
check "dry-run created no ~/.jewbot" [ ! -e "$T/home/.jewbot" ]
check "dry-run created no node_modules" [ ! -e "$T/repo/node_modules" ]
check "spend line printed" grep -q 'spend: \$0' <<<"$OUT"

# 2 custom model + echo model
ARGS="--dry-run --model llama3.2:3b --with-echo"; runit
check "custom model pulled" grep -q "would run: ollama pull llama3.2:3b" <<<"$OUT"
check "--with-echo pulls tinyllama" grep -q "would run: ollama pull tinyllama" <<<"$OUT"
ARGS="--dry-run --no-pull"; runit
check "--no-pull skips pulls" bash -c "grep -q 'skipping model pulls' <<<\"\$0\" && ! grep -q 'ollama pull' <<<\"\$0\"" "$OUT"

# 3 paid switch gets cleared, not honored
ARGS="--dry-run"; runit JEWBOT_ALLOW_PAID=1
check "paid switch warns" grep -q "JEWBOT_ALLOW_PAID is set" <<<"$OUT"
check "paid switch still exits 0 (cleared)" [ "$RC" -eq 0 ]

# 4 non-local OLLAMA_HOST refused before anything runs
ARGS="--dry-run"; runit OLLAMA_HOST=https://api.openai.com
check "non-local OLLAMA_HOST exit 3" [ "$RC" -eq 3 ]
check "non-local host: zero tool calls" [ ! -s "$T/calls" ]
ARGS="--dry-run"; runit OLLAMA_HOST=127.0.0.1:11434
check "bare 127.0.0.1:11434 accepted" [ "$RC" -eq 0 ]

# 5 missing ollama on a real run stops with 4 and changes nothing
BIN="$T/bin5"; mkbin "$BIN" down ""; rm "$BIN/ollama"; ARGS=""; runit
check "missing ollama exit 4" [ "$RC" -eq 4 ]
check "missing ollama: no npm install" bash -c "! grep -q 'npm install' '$T/calls'"

# 6 outside the repo
cp "$T/repo/package.json" "$T/pkg.bak"; echo '{"name": "not-jewbot"}' > "$T/repo/package.json"
BIN="$T/bin1"; ARGS="--dry-run"; runit
check "wrong repo exit 5" [ "$RC" -eq 5 ]
cp "$T/pkg.bak" "$T/repo/package.json"

# 7 flags
ARGS="--help"; runit; check "--help exit 0" [ "$RC" -eq 0 ]
ARGS="--bogus"; runit; check "unknown flag exit 2" [ "$RC" -eq 2 ]

# 8 idempotent real run: deps installed, Ollama up, model present -> no installs, no pulls
mkdir -p "$T/repo/node_modules"; : > "$T/repo/node_modules/.package-lock.json"
BIN="$T/bin8"; mkbin "$BIN" up "qwen2.5-coder:7b"; ARGS=""; runit
check "idempotent run exit 0" [ "$RC" -eq 0 ]
check "skips npm install when present" grep -q "skipping npm install" <<<"$OUT"
check "skips pull when model present" grep -q "model qwen2.5-coder:7b already pulled" <<<"$OUT"
check "idempotent: no install/pull calls" bash -c "! grep -Eq 'npm install|ollama pull' '$T/calls'"

# 9 real run, model missing -> pulls exactly that model
BIN="$T/bin9"; mkbin "$BIN" up ""; ARGS=""; runit
check "real run pulls missing model" grep -qx "ollama pull qwen2.5-coder:7b" "$T/calls"
finish
