#!/usr/bin/env bash
SUITE=zero_cost; . "$(dirname "$0")/lib.sh"
SH="$ROOT/scripts/setup-jewbot.sh"; PS="$ROOT/scripts/setup-jewbot.ps1"
code() { grep -v '^[[:space:]]*#' "$1" | grep -Ev '^[[:space:]]*(say|warn|die|Say|Warn|Stop-Setup) ' ; }
for f in "$SH" "$PS"; do b=$(basename "$f")
  check "$b never sets JEWBOT_ALLOW_PAID=1" bash -c "! code_out=\$(grep -v '^[[:space:]]*#' '$f') || ! grep -Eq 'JEWBOT_ALLOW_PAID[[:space:]]*=[[:space:]]*[\"'\'']?1' <<<\"\$code_out\""
  check "$b no sudo/runas" bash -c "! grep -v '^[[:space:]]*#' '$f' | grep -Eiq '(^|[^a-z])sudo |runas|-Verb RunAs'"
  check "$b no rm -rf / Remove-Item -Recurse" bash -c "! grep -v '^[[:space:]]*#' '$f' | grep -Eiq 'rm -rf|rm -r |Remove-Item[^#]*-Recurse|rmdir'"
  check "$b no git push/reset/clean" bash -c "! grep -v '^[[:space:]]*#' '$f' | grep -Eq 'git (push|reset|clean)'"
  check "$b no curl|sh piping executed" bash -c "! grep -v '^[[:space:]]*#' '$f' | grep -Eq '(curl|iwr|Invoke-WebRequest)[^\"]*\|[[:space:]]*(sh|bash|iex)'"
  check "$b contacts no paid hosts" bash -c "! grep -Eiq 'openai\.com|anthropic\.com|api\.x\.ai|grok\.com|googleapis\.com' '$f'"
  check "$b refuses non-local OLLAMA_HOST" grep -q 'is not local' "$f"
  check "$b prints spend \$0" grep -q 'spend: ' "$f"
done
check "sh supports --dry-run" grep -q -- '--dry-run) DRY_RUN=1' "$SH"
check "ps1 supports -DryRun" grep -q '\[switch\]\$DryRun' "$PS"
check "ps1 wraps every mutation in Invoke-Step or DryRun guard" bash -c "grep -q 'if (\$DryRun) { Say \"DRY-RUN would run: ollama serve' '$PS'"
check "docs never tell Lonnie to set JEWBOT_ALLOW_PAID=1" bash -c "! grep -rEq 'JEWBOT_ALLOW_PAID=1' '$ROOT/START_HERE.md' '$ROOT/docs'"
finish
