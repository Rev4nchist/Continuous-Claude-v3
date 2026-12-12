# Worktree reaper (Task Scheduler: CCv3-Worktree-Reaper, every 60 minutes, conhost.exe --headless powershell.exe -File <this file>; card worktree-reaper).
# The task is hidden:true in tasks.json: it runs through conhost --headless so Task Scheduler opens no window.
# Runs under Windows PowerShell 5.1: no PS7-only syntax here. ASCII only.
#
# It runs one command with a time limit: `node scripts\worktree\reap-worktrees.mjs` (plan .claudedocs/coordination/cleanup/2026-12-09-auto-cleanup-proposal.md).
# DRY RUN BY DEFAULT. The wrapper adds --apply only when the MODE file says "apply": ~/.claude/state/reaper/MODE (override CCV3_WORKTREE_REAPER_MODE_FILE).
# A missing file, an empty file or any other text means a dry run. Only the seat writes MODE, after its own dry-run check and Dave's standing yes.
# The script removes a folder only when every safety proof passes, with plain `git worktree remove`: never --force, never a recursive delete.
# It calls no model (llm=false in tasks.json) and uploads nothing.
#
# Overlap: the named mutex Local\CCv3-Worktree-Reaper is taken first. A second copy logs "already running, exiting" and exits 0.
# Time limit: CCV3_WORKTREE_REAPER_TIMEOUT_SEC (default 540, under the 10 minute task limit). On a timeout the wrapper dot-sources
# scripts\lib\Stop-ProcessTree.ps1 from the repo and kills the whole tree (or the one pid with no helper). Never taskkill /T.
#
# Exit code: the exit code of reap-worktrees.mjs. 0 = done (a dry run included). 10 = an error row, or a folder held for over 48 h
# (tasks.json warnExit [10] shows it as a doctor WARN). 1 = node could not start, or any other error in this file (an ERROR line is in the log).
# 2 = the extra arguments hold --apply (nothing runs). 3 = reap-worktrees.mjs not found (nothing runs). 124 = killed at the time limit.
#
# This file lives in the repo at .claude/scripts/scheduled/ and the forward sync installs it at ~/.claude/scripts/scheduled/
# (with profile-paths.ps1 beside it). reap-worktrees.mjs lives in the repo (scripts\worktree\) and is not synced, so this file finds the
# repo root first: CCV3_WORKTREE_REAPER_REPO_ROOT (override) > machine profile repoRoot (profile-paths.ps1) > the default checkout.
# The script itself refuses --apply unless its own checkout is on main with no change to its files.
#
# Environment overrides, for a test that must not touch the real ~/.claude or the primary checkout:
#   CCV3_WORKTREE_REAPER_REPO_ROOT    repo that holds scripts\worktree\reap-worktrees.mjs
#   CCV3_WORKTREE_REAPER_LOG          log file path (default ~/.claude/logs/worktree-reaper/<yyyy-MM-dd>.log)
#   CCV3_WORKTREE_REAPER_TIMEOUT_SEC  time limit in seconds (default 540)
#   CCV3_WORKTREE_REAPER_EXTRA_ARGS   extra arguments, e.g. --root <folder> --home <folder> --lanes-file <file>
#   CCV3_WORKTREE_REAPER_MODE_FILE    the MODE file (default ~/.claude/state/reaper/MODE)
#   CCV3_WORKTREE_REAPER_NODE         node executable (default: node from PATH, else C:\Program Files\nodejs\node.exe)
#   CCV3_WORKTREE_REAPER_MUTEX        mutex name (default Local\CCv3-Worktree-Reaper). Tests set a unique name.

$logPath = if ($env:CCV3_WORKTREE_REAPER_LOG) { $env:CCV3_WORKTREE_REAPER_LOG } else { Join-Path $env:USERPROFILE ('.claude\logs\worktree-reaper\' + (Get-Date -Format 'yyyy-MM-dd') + '.log') }
$logDir = Split-Path -Parent $logPath
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
function Write-Log([string]$m) { Add-Content -Path $logPath -Value "[$(Get-Date -Format s)] $m" }

# Overlap guard, before anything else. An abandoned mutex (the owner was killed) counts as acquired.
$mutexName = if ($env:CCV3_WORKTREE_REAPER_MUTEX) { $env:CCV3_WORKTREE_REAPER_MUTEX } else { 'Local\CCv3-Worktree-Reaper' }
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
if ($env:CCV3_WORKTREE_REAPER_NODE) { $node = $env:CCV3_WORKTREE_REAPER_NODE }

# Repo root: the override wins. Else the machine profile. If that checkout has no script, the default checkout.
$scriptRel = 'scripts\worktree\reap-worktrees.mjs'
$R = $env:CCV3_WORKTREE_REAPER_REPO_ROOT
if (-not $R) {
  try {
    . (Join-Path $PSScriptRoot 'profile-paths.ps1')
    $R = (Get-Ccv3Paths 3>$null).RepoRoot
  } catch { $R = $null }
  if (-not ($R -and (Test-Path -LiteralPath (Join-Path $R $scriptRel)))) { $R = Join-Path $env:USERPROFILE 'continuous-claude' }
}

$branch = 'unknown'
try { $b = (& git -C $R rev-parse --abbrev-ref HEAD 2>$null); if ($LASTEXITCODE -eq 0 -and $b) { $branch = "$b".Trim() } } catch { }

# Subscription auth: the reaper starts no model, but an API key in the environment must not reach any child.
Remove-Item Env:ANTHROPIC_API_KEY -ErrorAction SilentlyContinue
Remove-Item Env:ANTHROPIC_AUTH_TOKEN -ErrorAction SilentlyContinue

# Kills the child tree: the repo helper when it exists, else the one pid. The one-pid kill also runs after the helper, as a backstop.
function Stop-Child([int]$childId) {
  $helper = Join-Path $R 'scripts\lib\Stop-ProcessTree.ps1'
  if (Test-Path -LiteralPath $helper) {
    try { . $helper; $null = Stop-ProcessTree -RootId $childId } catch { Write-Log "tree kill failed: $($_.Exception.Message)" }
  }
  Stop-Process -Id $childId -Force -ErrorAction SilentlyContinue
}

# Bounded run. $p.Handle is read first because without it .ExitCode can come back empty, which would swallow the exit code.
# Logs every output line, then "<label> finished, exit N". The rc is left in $script:boundedRc.
function Invoke-Bounded([string]$label, [string]$script, [string]$extra, [int]$limit) {
  $argText = '"' + $script + '"'
  if ($extra) { $argText = $argText + ' ' + $extra }
  $outFile = Join-Path $logDir ('worktree-reaper.' + $PID + '.out.tmp')
  $errFile = Join-Path $logDir ('worktree-reaper.' + $PID + '.err.tmp')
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

# Starts node. A start failure (node not found) is logged and returns $null. $p.Handle is read first (see above).
function Start-Child([string]$argText, [string]$outFile, [string]$errFile) {
  try {
    $p = Start-Process -FilePath $node -ArgumentList $argText -NoNewWindow -PassThru -RedirectStandardOutput $outFile -RedirectStandardError $errFile -ErrorAction Stop
    $null = $p.Handle
    return $p
  } catch {
    Write-Log "ERROR: could not start node ($node): $($_.Exception.Message)"
    return $null
  }
}

# Copies the child output files into the log, then deletes them.
function Copy-ChildLog([string[]]$files) {
  foreach ($f in $files) {
    try { Get-Content -LiteralPath $f -ErrorAction Stop | ForEach-Object { Write-Log "$_" } } catch { }
    Remove-Item -LiteralPath $f -Force -ErrorAction SilentlyContinue
  }
}

$exitCode = 0
$script:boundedRc = 1
$script_ = Join-Path $R $scriptRel
try {
  Write-Log "worktree-reaper starting, repo $R, branch $branch"
  if (-not (Test-Path -LiteralPath $script_)) {
    Write-Log "ERROR: reap-worktrees.mjs not found at $script_"
    $exitCode = 3
  } else {
    $secs = 540
    if ($env:CCV3_WORKTREE_REAPER_TIMEOUT_SEC) { $secs = [int]$env:CCV3_WORKTREE_REAPER_TIMEOUT_SEC }
    $modeFile = if ($env:CCV3_WORKTREE_REAPER_MODE_FILE) { $env:CCV3_WORKTREE_REAPER_MODE_FILE } else { Join-Path $env:USERPROFILE '.claude\state\reaper\MODE' }
    $mode = 'dry-run'
    try { if ((Test-Path -LiteralPath $modeFile) -and ((Get-Content -LiteralPath $modeFile -Raw -ErrorAction Stop).Trim().ToLower() -eq 'apply')) { $mode = 'apply' } } catch { $mode = 'dry-run' }
    $extra = $env:CCV3_WORKTREE_REAPER_EXTRA_ARGS
    # Only the MODE file adds --apply. Quotes are removed first: node gets the argument without them.
    if (("$extra" -replace '"', '') -match '--apply') {
      Write-Log 'ERROR: CCV3_WORKTREE_REAPER_EXTRA_ARGS holds --apply; only the MODE file adds it; nothing runs'
      $exitCode = 2
    } else {
      if ($mode -eq 'apply') { $extra = ('--apply ' + $extra).Trim() }
      Write-Log "mode: $mode"
      Invoke-Bounded 'worktree-reaper' $script_ $extra $secs
      $exitCode = $script:boundedRc
    }
  }
  # Keep 14 days of dated logs. Only files named yyyy-MM-dd.log are touched.
  Get-ChildItem -LiteralPath $logDir -Filter '*.log' -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -match '^\d{4}-\d{2}-\d{2}\.log$' -and $_.LastWriteTime -lt (Get-Date).AddDays(-14) } |
    Remove-Item -Force -ErrorAction SilentlyContinue
} catch {
  Write-Log "ERROR: $($_.Exception.Message)"
  $exitCode = 1
} finally {
  try { $mutex.ReleaseMutex() } catch { }
  $mutex.Dispose()
}
exit $exitCode
