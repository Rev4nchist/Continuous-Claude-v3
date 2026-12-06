# Weekly escape miner (Task Scheduler: CCv3-Escape-Miner, Monday 06:45, conhost.exe --headless powershell.exe -File <this file>).
# The task is hidden:true in tasks.json: it runs through conhost --headless so Task Scheduler opens no window.
# Runs under Windows PowerShell 5.1: no PS7-only syntax here. ASCII only. (card escape-miner-weekly)
#
# It runs two commands, one after the other, each with a time limit:
#   1. node scripts\eval\review-eval\fix-chains.mjs --since <now - 14 days> --until <now> --write
#      The writer of ~/.claude/state/review-engine/escapes.jsonl. A rerun of an overlapping window replaces rows per merge sha,
#      so the 14 days overlap the last run and add no duplicates. It never gets --baseline (that needs --window-to-sha).
#   2. node scripts\eval\review-eval\escape-causes.mjs --since <now - 28 days>
#      The read-only report: escapes per 4 weeks, by cause class. Its output goes to the log.
# Both dates come from the clock here (Get-Date), never from a typed date. The log has one "window:" line that names them.
# It calls no model (llm=false in tasks.json) and uploads nothing. fix-chains calls gh (read-only api calls).
#
# Overlap: the named mutex Local\CCv3-Escape-Miner is taken first. A second copy logs "already running, exiting" and exits 0.
# Temp files: the child output is redirected into <log folder>\escape-miner.<pid>.<step>.out.tmp and .err.tmp, never into %TEMP%.
# They are copied into the log and deleted.
# Time limit: CCV3_ESCAPE_MINER_TIMEOUT_SEC for fix-chains (default 1500), 120 seconds for the report. Together they stay under the
# 30 minute task limit. A Task Scheduler limit kill does not reap the child tree on this machine, so the limit lives here. On a
# timeout the wrapper dot-sources scripts\lib\Stop-ProcessTree.ps1 from the repo and kills the whole tree (node, then the gh
# children). With no helper it kills the one pid. Never taskkill /T.
#
# Exit code: 0 = ledger written and report printed. 10 = fix-chains failed, or it exited 0 but printed "git failures: N" with N above 0
# (tasks.json warnExit [10] shows it as a doctor WARN). The old ledger is kept: this file never writes it. On a failed write the
# report does not run. 1 = the report failed, node could not start, or any other error in this file (an ERROR line is in the log).
# 3 = a script is missing (nothing runs, so rows are never written without a report). 124 = killed at the time limit.
#
# This file lives in the repo at .claude/scripts/scheduled/ and the forward sync installs it at ~/.claude/scripts/scheduled/
# (with profile-paths.ps1 beside it). The two scripts live in the repo (scripts\eval\review-eval\) and are not synced, so this file
# finds the repo root first: CCV3_ESCAPE_MINER_REPO_ROOT (override) > machine profile repoRoot (profile-paths.ps1) > the default checkout.
#
# Environment overrides, for a test that must not touch the real ~/.claude, gh or the primary checkout:
#   CCV3_ESCAPE_MINER_REPO_ROOT    repo that holds scripts\eval\review-eval\
#   CCV3_ESCAPE_MINER_FIX_CHAINS   path of the fix-chains script (default <repo>\scripts\eval\review-eval\fix-chains.mjs)
#   CCV3_ESCAPE_MINER_CAUSES       path of the escape-causes script (default <repo>\scripts\eval\review-eval\escape-causes.mjs)
#   CCV3_ESCAPE_MINER_STATE_DIR    when set, passed to both scripts as --state-dir <dir>; when unset, neither gets --state-dir
#   CCV3_ESCAPE_MINER_LOG          log file path (default ~/.claude/logs/escape-miner/<yyyy-MM-dd>.log)
#   CCV3_ESCAPE_MINER_TIMEOUT_SEC  time limit of fix-chains in seconds (default 1500)
#   CCV3_ESCAPE_MINER_NODE         node executable (default: node from PATH, else C:\Program Files\nodejs\node.exe)
#   CCV3_ESCAPE_MINER_MUTEX        mutex name (default Local\CCv3-Escape-Miner). Tests set a unique name so a live run cannot block them.

$logPath = if ($env:CCV3_ESCAPE_MINER_LOG) { $env:CCV3_ESCAPE_MINER_LOG } else { Join-Path $env:USERPROFILE ('.claude\logs\escape-miner\' + (Get-Date -Format 'yyyy-MM-dd') + '.log') }
$logDir = Split-Path -Parent $logPath
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
function Write-Log([string]$m) { Add-Content -Path $logPath -Value "[$(Get-Date -Format s)] $m" }

# Overlap guard, before anything else. An abandoned mutex (the owner was killed) counts as acquired.
$mutexName = if ($env:CCV3_ESCAPE_MINER_MUTEX) { $env:CCV3_ESCAPE_MINER_MUTEX } else { 'Local\CCv3-Escape-Miner' }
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
if ($env:CCV3_ESCAPE_MINER_NODE) { $node = $env:CCV3_ESCAPE_MINER_NODE }

# Repo root: the override wins. Else the machine profile. If that checkout has no script, the default checkout.
$evalRel = 'scripts\eval\review-eval'
$R = $env:CCV3_ESCAPE_MINER_REPO_ROOT
if (-not $R) {
  try {
    . (Join-Path $PSScriptRoot 'profile-paths.ps1')
    $R = (Get-Ccv3Paths 3>$null).RepoRoot
  } catch { $R = $null }
  if (-not ($R -and (Test-Path -LiteralPath (Join-Path $R "$evalRel\fix-chains.mjs")))) { $R = Join-Path $env:USERPROFILE 'continuous-claude' }
}
$fixChains = if ($env:CCV3_ESCAPE_MINER_FIX_CHAINS) { $env:CCV3_ESCAPE_MINER_FIX_CHAINS } else { Join-Path $R "$evalRel\fix-chains.mjs" }
$causes = if ($env:CCV3_ESCAPE_MINER_CAUSES) { $env:CCV3_ESCAPE_MINER_CAUSES } else { Join-Path $R "$evalRel\escape-causes.mjs" }

$branch = 'unknown'
try { $b = (& git -C $R rev-parse --abbrev-ref HEAD 2>$null); if ($LASTEXITCODE -eq 0 -and $b) { $branch = "$b".Trim() } } catch { }

# Subscription auth: the miner starts no model, but an API key in the environment must not reach any child.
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

# Starts node in the repo folder: fix-chains reads git from its working directory, and Task Scheduler starts a task in another folder.
# Starts node. A start failure (node not found) is logged and returns $null. $p.Handle is read first: without it .ExitCode can come back empty.
function Start-Child([string]$argText, [string]$outFile, [string]$errFile) {
  try {
    $p = Start-Process -FilePath $node -ArgumentList $argText -WorkingDirectory $R -NoNewWindow -PassThru -RedirectStandardOutput $outFile -RedirectStandardError $errFile -ErrorAction Stop
    $null = $p.Handle
    return $p
  } catch {
    Write-Log "ERROR: could not start node ($node): $($_.Exception.Message)"
    return $null
  }
}

# Bounded run. Logs every output line, then "<label> finished, exit N". Leaves the rc in $script:boundedRc, the stdout text in
# $script:boundedOut, and $true in $script:startFailed when node did not start.
function Invoke-Bounded([string]$label, [string]$script, [string]$extra, [int]$limit) {
  $argText = '"' + $script + '"'
  if ($extra) { $argText = $argText + ' ' + $extra }
  $outFile = Join-Path $logDir ('escape-miner.' + $PID + '.' + $label + '.out.tmp')
  $errFile = Join-Path $logDir ('escape-miner.' + $PID + '.' + $label + '.err.tmp')
  $p = Start-Child $argText $outFile $errFile
  $rc = 1
  $script:startFailed = $false
  if (-not $p) {
    $script:startFailed = $true
  } elseif ($p.WaitForExit($limit * 1000)) {
    $rc = $p.ExitCode
  } else {
    Stop-Child $p.Id
    Write-Log "TIMEOUT: $label killed"
    $rc = 124
  }
  $script:boundedOut = ''
  foreach ($f in @($outFile, $errFile)) {
    try {
      $lines = @(Get-Content -LiteralPath $f -ErrorAction Stop)
      if ($f -eq $outFile) { $script:boundedOut = ($lines -join "`n") }
      $lines | ForEach-Object { Write-Log "$_" }
    } catch { }
    Remove-Item -LiteralPath $f -Force -ErrorAction SilentlyContinue
  }
  Write-Log "$label finished, exit $rc"
  $script:boundedRc = $rc
}

$exitCode = 0
$script:boundedRc = 1
$script:boundedOut = ''
$script:startFailed = $false
try {
  Write-Log "escape-miner starting, repo $R, branch $branch"
  $missing = @($fixChains, $causes) | Where-Object { -not (Test-Path -LiteralPath $_) } | Select-Object -First 1
  if ($missing) {
    Write-Log ("ERROR: " + (Split-Path -Leaf $missing) + " not found at $missing")
    $exitCode = 3
  } else {
    # Both dates come from the clock. Invariant culture and an explicit offset: the scripts read them with Date.parse.
    $inv = [System.Globalization.CultureInfo]::InvariantCulture
    $fmt = "yyyy-MM-dd'T'HH:mm:sszzz"
    $now = Get-Date
    $sinceFix = $now.AddDays(-14).ToString($fmt, $inv)
    $untilFix = $now.ToString($fmt, $inv)
    $sinceReport = $now.AddDays(-28).ToString($fmt, $inv)
    Write-Log "window: fix-chains since $sinceFix until $untilFix; report since $sinceReport"
    $stateArg = ''
    if ($env:CCV3_ESCAPE_MINER_STATE_DIR) { $stateArg = ' --state-dir "' + $env:CCV3_ESCAPE_MINER_STATE_DIR + '"' }
    $secs = 1500
    if ($env:CCV3_ESCAPE_MINER_TIMEOUT_SEC) { $secs = [int]$env:CCV3_ESCAPE_MINER_TIMEOUT_SEC }

    Invoke-Bounded 'fix-chains' $fixChains ("--since $sinceFix --until $untilFix --write" + $stateArg) $secs
    $partial = $false
    if ($script:startFailed) {
      $exitCode = 1
    } elseif ($script:boundedRc -eq 124) {
      $exitCode = 124
    } elseif ($script:boundedRc -ne 0) {
      # The writer replaces the ledger through a temp file and a rename at the end, so a failed run left the old ledger. Nothing is moved here.
      Write-Log "WARN: fix-chains failed (exit $($script:boundedRc)); the old ledger is kept and the report does not run"
      $exitCode = 10
    } else {
      if ($script:boundedOut -match '(?m)^git failures: ([1-9]\d*)\s*$') {
        Write-Log "WARN: fix-chains reported git failures: $($Matches[1]); the ledger may miss rows"
        $partial = $true
      }
      Invoke-Bounded 'escape-causes' $causes ("--since $sinceReport" + $stateArg) 120
      if ($script:startFailed) { $exitCode = 1 }
      elseif ($script:boundedRc -eq 124) { $exitCode = 124 }
      elseif ($script:boundedRc -ne 0) { Write-Log "ERROR: escape-causes failed (exit $($script:boundedRc))"; $exitCode = 1 }
      elseif ($partial) { $exitCode = 10 }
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
