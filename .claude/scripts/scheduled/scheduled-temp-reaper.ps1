# Temp report (Task Scheduler: CCv3-Temp-Reaper, every 240 minutes, conhost.exe --headless powershell.exe -File <this file>; card temp-run-owned).
# REPORT ONLY. Removal is on HOLD (Astra review and a new word from Dave). This wrapper removes nothing, adds no --apply and reads no MODE file.
# The task is hidden:true in tasks.json: it runs through conhost --headless so Task Scheduler opens no window.
# Runs under Windows PowerShell 5.1: no PS7-only syntax here. ASCII only.
#
# It runs one command with a time limit: `node scripts\hygiene\reap-temp.mjs`. That script counts the top level of %TEMP% by reason and writes
# ~/.claude/state/temp-reaper/last-run.json (the harness doctor row sync:temp-entries reads it) and one row in ~/.claude/logs/temp-reaper/<date>.jsonl.
# It calls no model (llm=false in tasks.json) and uploads nothing. It starts at BelowNormal priority so it never competes with a gate run.
#
# Overlap: the named mutex Local\CCv3-Temp-Reaper is taken first. A second copy logs "already running, exiting" and exits 0.
# Time limit: CCV3_TEMP_REAPER_TIMEOUT_SEC (default 540, under the 10 minute task limit). On a timeout the wrapper dot-sources
# scripts\lib\Stop-ProcessTree.ps1 from the repo and kills the whole tree (or the one pid with no helper). Never taskkill /T.
#
# Exit code: the exit code of reap-temp.mjs. 0 = done (a time cap included: last-run.json says partial). 10 = skipped, free memory under 3 GiB
# (tasks.json warnExit [10] shows it as a doctor WARN). 1 = the report or node failed, or any other error in this file (an ERROR line is in the log).
# 2 = the extra arguments hold --apply (nothing runs). 3 = reap-temp.mjs not found (nothing runs). 124 = killed at the time limit.
#
# This file lives in the repo at .claude/scripts/scheduled/ and the forward sync installs it at ~/.claude/scripts/scheduled/
# (with profile-paths.ps1 beside it). reap-temp.mjs lives in the repo (scripts\hygiene\) and is not synced, so this file finds the
# repo root first: CCV3_TEMP_REAPER_REPO_ROOT (override) > machine profile repoRoot (profile-paths.ps1) > the default checkout.
#
# Environment overrides, for a test that must not touch the real ~/.claude or the primary checkout:
#   CCV3_TEMP_REAPER_REPO_ROOT    repo that holds scripts\hygiene\reap-temp.mjs
#   CCV3_TEMP_REAPER_LOG          log file path (default ~/.claude/logs/temp-reaper/<yyyy-MM-dd>.log)
#   CCV3_TEMP_REAPER_TIMEOUT_SEC  time limit in seconds (default 540)
#   CCV3_TEMP_REAPER_EXTRA_ARGS   extra arguments, e.g. --root <folder> --home <folder> --max-ms 60000
#   CCV3_TEMP_REAPER_NODE         node executable (default: node from PATH, else C:\Program Files\nodejs\node.exe)
#   CCV3_TEMP_REAPER_MUTEX        mutex name (default Local\CCv3-Temp-Reaper). Tests set a unique name.

$logPath = if ($env:CCV3_TEMP_REAPER_LOG) { $env:CCV3_TEMP_REAPER_LOG } else { Join-Path $env:USERPROFILE ('.claude\logs\temp-reaper\' + (Get-Date -Format 'yyyy-MM-dd') + '.log') }
$logDir = Split-Path -Parent $logPath
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
function Write-Log([string]$m) { Add-Content -Path $logPath -Value "[$(Get-Date -Format s)] $m" }

# Overlap guard, before anything else. An abandoned mutex (the owner was killed) counts as acquired.
$mutexName = if ($env:CCV3_TEMP_REAPER_MUTEX) { $env:CCV3_TEMP_REAPER_MUTEX } else { 'Local\CCv3-Temp-Reaper' }
$mutex = New-Object System.Threading.Mutex($false, $mutexName)
$acquired = $false
try { $acquired = $mutex.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $acquired = $true }
if (-not $acquired) {
  Write-Log 'already running, exiting'
  exit 0
}

# node: PATH first, then the default install (Task Scheduler's PATH is not the user's PATH).
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
$node = if ($nodeCmd) { $nodeCmd.Source } else { 'C:\Program Files\nodejs\node.exe' }
if ($env:CCV3_TEMP_REAPER_NODE) { $node = $env:CCV3_TEMP_REAPER_NODE }

# Repo root: the override wins. Else the machine profile. If that checkout has no script, the default checkout.
$scriptRel = 'scripts\hygiene\reap-temp.mjs'
$R = $env:CCV3_TEMP_REAPER_REPO_ROOT
if (-not $R) {
  try {
    . (Join-Path $PSScriptRoot 'profile-paths.ps1')
    $R = (Get-Ccv3Paths 3>$null).RepoRoot
  } catch { $R = $null }
  if (-not ($R -and (Test-Path -LiteralPath (Join-Path $R $scriptRel)))) { $R = Join-Path $env:USERPROFILE 'continuous-claude' }
}

$branch = 'unknown'
try { $b = (& git -C $R rev-parse --abbrev-ref HEAD 2>$null); if ($LASTEXITCODE -eq 0 -and $b) { $branch = "$b".Trim() } } catch { }

# Kills the child tree: the repo helper when it exists, else the one pid. The one-pid kill also runs after the helper, as a backstop.
function Stop-Child([int]$childId) {
  $helper = Join-Path $R 'scripts\lib\Stop-ProcessTree.ps1'
  if (Test-Path -LiteralPath $helper) {
    try { . $helper; $null = Stop-ProcessTree -RootId $childId } catch { Write-Log "tree kill failed: $($_.Exception.Message)" }
  }
  Stop-Process -Id $childId -Force -ErrorAction SilentlyContinue
}

# Starts node at BelowNormal priority. A start failure (node not found) is logged and returns $null.
# $p.Handle is read first because without it .ExitCode can come back empty, which would swallow the exit code.
function Start-Child([string]$argText, [string]$outFile, [string]$errFile) {
  try {
    $p = Start-Process -FilePath $node -ArgumentList $argText -NoNewWindow -PassThru -RedirectStandardOutput $outFile -RedirectStandardError $errFile -ErrorAction Stop
    $null = $p.Handle
    try { $p.PriorityClass = [System.Diagnostics.ProcessPriorityClass]::BelowNormal } catch { Write-Log "could not lower the priority: $($_.Exception.Message)" }
    return $p
  } catch {
    Write-Log "ERROR: could not start node ($node): $($_.Exception.Message)"
    return $null
  }
}

# Copies the child output files into the log. The two files have fixed names and the next run writes over them: nothing is deleted here.
function Copy-ChildLog([string[]]$files) {
  foreach ($f in $files) {
    try { Get-Content -LiteralPath $f -ErrorAction Stop | ForEach-Object { Write-Log "$_" } } catch { }
  }
}

# Bounded run. Logs every output line, then "<label> finished, exit N". The rc is left in $script:boundedRc.
function Invoke-Bounded([string]$label, [string]$script, [string]$extra, [int]$limit) {
  $argText = '"' + $script + '"'
  if ($extra) { $argText = $argText + ' ' + $extra }
  $outFile = Join-Path $logDir 'temp-reaper.out.tmp'
  $errFile = Join-Path $logDir 'temp-reaper.err.tmp'
  $p = Start-Child $argText $outFile $errFile
  $rc = 1
  if ($p) {
    if ($p.WaitForExit($limit * 1000)) {
      $rc = $p.ExitCode
    } else {
      Stop-Child $p.Id
      Write-Log "TIMEOUT: $label killed"
      $rc = 124
    }
  }
  Copy-ChildLog @($outFile, $errFile)
  Write-Log "$label finished, exit $rc"
  $script:boundedRc = $rc
}

$exitCode = 0
$script:boundedRc = 1
$script_ = Join-Path $R $scriptRel
try {
  Write-Log "temp-reaper starting (report only), repo $R, branch $branch"
  if (-not (Test-Path -LiteralPath $script_)) {
    Write-Log "ERROR: reap-temp.mjs not found at $script_"
    $exitCode = 3
  } else {
    $secs = 540
    if ($env:CCV3_TEMP_REAPER_TIMEOUT_SEC) { $secs = [int]$env:CCV3_TEMP_REAPER_TIMEOUT_SEC }
    $extra = $env:CCV3_TEMP_REAPER_EXTRA_ARGS
    # Removal is on HOLD: --apply never reaches the script. Quotes are removed first: node gets the argument without them.
    if (("$extra" -replace '"', '') -match '--apply') {
      Write-Log 'ERROR: CCV3_TEMP_REAPER_EXTRA_ARGS holds --apply; removal is on HOLD; nothing runs'
      $exitCode = 2
    } else {
      Invoke-Bounded 'temp-reaper' $script_ $extra $secs
      $exitCode = $script:boundedRc
    }
  }
} catch {
  Write-Log "ERROR: $($_.Exception.Message)"
  $exitCode = 1
} finally {
  try { $mutex.ReleaseMutex() } catch { }
  $mutex.Dispose()
}
exit $exitCode
