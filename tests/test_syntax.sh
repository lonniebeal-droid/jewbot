#!/usr/bin/env bash
SUITE=syntax; . "$(dirname "$0")/lib.sh"
for f in "$ROOT"/scripts/setup-jewbot.sh "$ROOT"/tests/*.sh; do
  check "bash -n $(basename "$f")" bash -n "$f"
done
check "setup-jewbot.sh has shebang" grep -q '^#!/usr/bin/env bash' "$ROOT/scripts/setup-jewbot.sh"
if command -v pwsh >/dev/null 2>&1; then
  check "pwsh parses setup-jewbot.ps1" pwsh -NoProfile -Command "\$e=\$null; [System.Management.Automation.Language.Parser]::ParseFile('$ROOT/scripts/setup-jewbot.ps1',[ref]\$null,[ref]\$e) | Out-Null; if (\$e.Count) { exit 1 }"
else
  echo "SKIP pwsh parse (pwsh not installed on this box) — static ps1 checks run in test_zero_cost.sh"
fi
balanced() { node -e '
const s=require("fs").readFileSync(process.argv[1],"utf8").replace(/#.*$/gm,"").replace(/"(?:[^"`]|`.)*"|'"'"'[^'"'"']*'"'"'/g,"");
let st=[],m={")":"(","}":"{","]":"["};for(const c of s){if("({[".includes(c))st.push(c);else if(m[c]){if(st.pop()!==m[c])process.exit(1)}}process.exit(st.length?1:0)' "$1"; }
check "ps1 brackets balanced" balanced "$ROOT/scripts/setup-jewbot.ps1"
finish
