# Weekly memory index audit (Task Scheduler: CCv3-Memory-Audit, conhost.exe --headless powershell.exe -File <this file>). Card memory-index-upkeep.
# Runs under Windows PowerShell 5.1: no PS7-only syntax here. ASCII only.
#
# It runs ONE command: `node scripts\memory\memory-index-audit.mjs --repo <repo root> --report-dir <repo root>\.claudedocs\memory-audit`.
# The command reads the project memory folder and writes <yyyy-MM-dd>.md with file names and check codes only. It calls no model, writes
# nothing in the memory folder and uploads nothing. This wrapper logs the output lines of the command and deletes no file but its own two temp files.
#
# Exit code: the command exit code (0 no FAIL row; 1 a FAIL row, a blocker for the seat; 2 wrong use or the audit broke),
# 124 when the command ran past its limit, 3 when the script is not found (nothing runs).
#
# This file lives in the repo at .claude/scripts/scheduled/ and the forward sync installs it at ~/.claude/scripts/scheduled/ (with
# profile-paths.ps1 beside it). The script lives in the repo and is not synced, so this file finds the repo root first:
#   CCV3_MEMORY_AUDIT_REPO_ROOT (override) > machine profile repoRoot (profile-paths.ps1) > the default checkout.
# The root must be the primary checkout: Claude Code names the memory folder after that path.
#
# Environment overrides, for a test that must not touch the real ~/.claude or the primary checkout:
#   CCV3_MEMORY_AUDIT_REPO_ROOT    repo that holds scripts\memory\memory-index-audit.mjs
#   CCV3_MEMORY_AUDIT_LOG          log file path (default ~/.claude/logs/memory-audit/<yyyy-MM-dd>.log)
#   CCV3_MEMORY_AUDIT_TIMEOUT_SEC  command time limit in seconds (default 180: two looks of the audit can wait 60 s each for the lane board)
#   CCV3_MEMORY_AUDIT_EXTRA_ARGS   extra arguments, e.g. --memory <dir> --board <file>

$logPath = if ($env:CCV3_MEMORY_AUDIT_LOG) { $env:CCV3_MEMORY_AUDIT_LOG } else { Join-Path $env:USERPROFILE ('.claude\logs\memory-audit\' + (Get-Date -Format 'yyyy-MM-dd') + '.log') }
$logDir = Split-Path -Parent $logPath
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
function Write-Log([string]$m) { Add-Content -Path $logPath -Value "[$(Get-Date -Format s)] $m" }

# node: PATH first, then the default install (Task Scheduler's PATH is not the user's PATH).
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
$node = if ($nodeCmd) { $nodeCmd.Source } else { 'C:\Program Files\nodejs\node.exe' }

# Repo root: the override wins. Else the machine profile. If that checkout has no audit script, the default checkout.
$scriptRel = 'scripts\memory\memory-index-audit.mjs'
$R = $env:CCV3_MEMORY_AUDIT_REPO_ROOT
if (-not $R) {
  try {
    . (Join-Path $PSScriptRoot 'profile-paths.ps1')
    $R = (Get-Ccv3Paths 3>$null).RepoRoot
  } catch { $R = $null }
  if (-not ($R -and (Test-Path -LiteralPath (Join-Path $R $scriptRel)))) { $R = Join-Path $env:USERPROFILE 'continuous-claude' }
}

$script = Join-Path $R $scriptRel
Write-Log "memory audit starting, repo $R"
if (-not (Test-Path -LiteralPath $script)) {
  Write-Log "ERROR: memory-index-audit.mjs not found at $script"
  exit 3
}

# The command starts no model, but an API key in the environment must not reach any child.
Remove-Item Env:ANTHROPIC_API_KEY -ErrorAction SilentlyContinue
Remove-Item Env:ANTHROPIC_AUTH_TOKEN -ErrorAction SilentlyContinue

# Bounded run: wait, then kill the one child pid. Never taskkill /T. $p.Handle is read first because without it .ExitCode can come back empty.
$secs = 180
if ($env:CCV3_MEMORY_AUDIT_TIMEOUT_SEC) { $secs = [int]$env:CCV3_MEMORY_AUDIT_TIMEOUT_SEC }
$argText = '"' + $script + '" --repo "' + $R + '" --report-dir "' + (Join-Path $R '.claudedocs\memory-audit') + '"'
if ($env:CCV3_MEMORY_AUDIT_EXTRA_ARGS) { $argText = $argText + ' ' + $env:CCV3_MEMORY_AUDIT_EXTRA_ARGS }
$outFile = [System.IO.Path]::GetTempFileName()
$errFile = [System.IO.Path]::GetTempFileName()
# $rc starts at 1: a command that never starts must not leave it unset (exit $null is 0).
$rc = 1
try {
  $p = Start-Process -FilePath $node -ArgumentList $argText -NoNewWindow -PassThru -RedirectStandardOutput $outFile -RedirectStandardError $errFile -ErrorAction Stop
  $null = $p.Handle
  if ($p.WaitForExit($secs * 1000)) {
    $rc = $p.ExitCode
  } else {
    Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
    Write-Log 'TIMEOUT: memory audit killed'
    $rc = 124
  }
} catch {
  Write-Log "LAUNCH FAILED: $($_.Exception.Message)"
  $rc = 1
}
foreach ($f in @($outFile, $errFile)) {
  try { Get-Content -LiteralPath $f -ErrorAction Stop | ForEach-Object { Write-Log "$_" } } catch { Write-Log "OUTPUT NOT READ: $($_.Exception.GetType().Name)" }
  Remove-Item -LiteralPath $f -Force -ErrorAction SilentlyContinue
}
Write-Log "memory audit finished, exit $rc"
exit $rc
