# Jewbot one-click setup — Windows (the Dell).
# $0. Idempotent. Never deletes anything, never needs Admin, never sets JEWBOT_ALLOW_PAID.
# Usage: powershell -ExecutionPolicy Bypass -File .\scripts\setup-jewbot.ps1 [-DryRun] [-Model NAME] [-NoPull] [-WithEcho] [-Start] [-Help]
[CmdletBinding()]
param(
  [switch]$DryRun,
  [string]$Model = "qwen2.5-coder:7b",
  [switch]$NoPull,
  [switch]$WithEcho,
  [switch]$Start,
  [switch]$Help
)

function Say($m)  { Write-Host "[jewbot] $m" }
function Warn($m) { Write-Warning "[jewbot] $m" }
function Stop-Setup($m, $code) { Write-Host "[jewbot] STOP: $m" -ForegroundColor Red; exit $code }
function Invoke-Step([string]$Exe, [string[]]$StepArgs) {
  if ($DryRun) { Say "DRY-RUN would run: $Exe $($StepArgs -join ' ')"; return $true }
  Say "running: $Exe $($StepArgs -join ' ')"
  & $Exe @StepArgs
  return ($LASTEXITCODE -eq 0)
}

if ($Help) {
  Say "-DryRun  show every step, change nothing"
  Say "-Model   local Ollama model (default qwen2.5-coder:7b)"
  Say "-NoPull  skip ollama pull | -WithEcho also pull tinyllama | -Start run npm start"
  exit 0
}
if ($DryRun) { Say "DRY-RUN mode: nothing gets installed, pulled, started, or written." }

# 1) Zero-cost guard (clears the paid switch for this process only)
if ($env:JEWBOT_ALLOW_PAID -and $env:JEWBOT_ALLOW_PAID -ne "0") {
  Warn "JEWBOT_ALLOW_PAID is set. That's the 'spend money' switch. Clearing it for this run."
  $env:JEWBOT_ALLOW_PAID = $null
}
Say "spend: `$0 (paid hosts stay refused)"
$OllamaUrl = if ($env:OLLAMA_HOST) { $env:OLLAMA_HOST } else { "http://127.0.0.1:11434" }
if ($OllamaUrl -notmatch '^(http://)?(127\.0\.0\.1|localhost|\[::1\]):\d+/?$') {
  Stop-Setup "OLLAMA_HOST=$OllamaUrl is not local. Unset it and rerun." 3
}
if ($OllamaUrl -notmatch '^http') { $OllamaUrl = "http://$OllamaUrl" }

# 2) Dependencies
$missing = $false
$node = Get-Command node -ErrorAction SilentlyContinue
if ($node) {
  $nv = (& node -v) -replace '^v',''
  if ([int]($nv.Split('.')[0]) -ge 20) { Say "node v$nv ok" } else { Warn "node v$nv too old, need 20+ (https://nodejs.org)"; $missing = $true }
} else { Warn "node not found. Get Node 20+ LTS from https://nodejs.org"; $missing = $true }
if (Get-Command npm -ErrorAction SilentlyContinue) { Say "npm ok" } else { Warn "npm not found (comes with Node)"; $missing = $true }
if (Get-Command git -ErrorAction SilentlyContinue) { Say "git ok" } else { Warn "git not found (https://git-scm.com)"; $missing = $true }
$haveOllama = [bool](Get-Command ollama -ErrorAction SilentlyContinue)
if ($haveOllama) { Say "ollama ok" } else { Warn "ollama not found. Free installer: https://ollama.com/download"; $missing = $true }
if ($missing -and -not $DryRun) { Stop-Setup "install the missing pieces above, then rerun. Nothing was changed." 4 }

# 3) Repo
$RepoDir = Split-Path -Parent $PSScriptRoot
$pkg = Join-Path $RepoDir "package.json"
if (-not (Test-Path $pkg) -or -not (Select-String -Path $pkg -Pattern '"name": "jewbot"' -Quiet)) {
  Stop-Setup "run this from inside the jewbot repo (git clone https://github.com/lonniebeal-droid/jewbot.git)" 5
}
Say "repo: $RepoDir"

# 4) npm install (skip if present)
Push-Location $RepoDir
try {
  if (Test-Path (Join-Path $RepoDir "node_modules\.package-lock.json")) { Say "node_modules already installed - skipping npm install" }
  elseif (-not (Invoke-Step "npm" @("install"))) { Stop-Setup "npm install failed - scroll up for the error" 6 }
} finally { Pop-Location }

# 5) Ollama up?
function Test-Ollama { try { Invoke-RestMethod -Uri "$OllamaUrl/api/tags" -TimeoutSec 3 | Out-Null; $true } catch { $false } }
if (Test-Ollama) { Say "Ollama answering at $OllamaUrl" }
elseif ($haveOllama) {
  Say "Ollama not answering. Jewbot autostarts it on boot, but we'll start it now to pull the model."
  if ($DryRun) { Say "DRY-RUN would run: ollama serve (hidden window)" }
  else {
    Start-Process -FilePath "ollama" -ArgumentList "serve" -WindowStyle Hidden
    for ($i = 0; $i -lt 15; $i++) { if (Test-Ollama) { break }; Start-Sleep -Seconds 2 }
    if (Test-Ollama) { Say "Ollama is up" } else { Warn "Ollama still not answering. Run 'ollama serve' yourself, then rerun." }
  }
}

# 6) Models
function Test-Model($m) { if (-not $haveOllama) { return $false }; $list = & ollama list 2>$null; return [bool]($list | Select-String -SimpleMatch "$m ") }
function Get-Model($m) { if (Test-Model $m) { Say "model $m already pulled" } elseif (-not (Invoke-Step "ollama" @("pull", $m))) { Warn "pull failed for $m" } }
if (-not $NoPull) { Get-Model $Model; if ($WithEcho) { Get-Model "tinyllama" } } else { Say "-NoPull: skipping model pulls" }

Say "setup done. Next:"
Say "  `$env:JEWBOT_MODEL='$Model'; npm start"
Say "  then read START_HERE.md and docs\FIRST_RUN.md"
if ($Start) {
  $env:JEWBOT_MODEL = $Model
  Push-Location $RepoDir; try { Invoke-Step "npm" @("start") | Out-Null } finally { Pop-Location }
}
exit 0
