<#
.SYNOPSIS
  Register the CCv3 scheduled tasks from scripts/scheduled/tasks.json (the single source).

.DESCRIPTION
  Reads tasks.json and, for each task, builds one scheduled-task action:
    .bat  ->  cmd.exe /c "<installed script>"
    .ps1  ->  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "<installed script>"
  Run from the installed copy (~/.claude/scripts/scheduled), tasks.json is read from the repo found by profile-paths.ps1
  (the machine profile repoRoot, else CCV3_REPO_ROOT, else ~/continuous-claude). -TasksFile overrides it.
  The script path in tasks.json is relative to the repo root. The task runs the INSTALLED copy under
  ~/.claude (the forward sync puts it there), so the job that runs is always main's version.
  The trigger ("daily HH:MM", "weekly <Day> HH:MM" or "every Nm", N from 1 to 1439: repeat every N minutes all day, for ever)
  and execLimitMin come from the file. A bad trigger fails the dry run too.
  Optional booleans set the power behaviour and the window (a missing field is false):
    llm   true -> the task starts on battery and keeps running when the laptop goes on battery.
          false -> the Windows default: no start on battery, stopped when going on battery.
    battery  true -> the same battery behaviour as llm, for a job that is not an LLM job.
    hidden   true -> the action is conhost.exe --headless powershell.exe run-task.ps1 -TaskName <name> -Script <.bat or .ps1>,
             so Task Scheduler opens no window (-WindowStyle Hidden still flashed one). conhost.exe --headless returns 0 for
             every job, so run-task.ps1 records the real exit code for the harness doctor (card sched-tasks-headless).
             Only the tasks that set it change.
    wake  true -> the task wakes the laptop (WakeToRun). Use it with llm=true, or the wake does nothing on battery.
    catchUp  "daily HH:MM" -> a second daily trigger at a time the machine is awake (card sched-tasks-failing-1109). A daily task that the
             machine misses (Modern Standby) starts as a catch-up inside a short wake and the standby ends it (result 267014). The wrapper
             skips a trigger when the last slot of the main trigger has a completed run (slot-guard.ps1). The main trigger stays first:
             the harness doctor reads the first calendar trigger. Any other form is refused with exit 1.
  The dry run prints llm, battery and wake for each task, read from the settings object it would register.
  Wake on battery also needs the power plan setting "Allow wake timers" to be on for battery. This script does not change it.

  DRY RUN BY DEFAULT: it prints each task and changes nothing. Pass -Apply to register. -Apply refuses
  (exit 1) when an installed script is missing. Use -Only <name> to register one task.
  Existing tasks of the same name are replaced (Register-ScheduledTask -Force).

  PowerShell 5.1 compatible, ASCII only.
#>
param(
  [string]$TasksFile = '',
  [string]$ClaudeHome = '',
  [string]$Only = '',
  [switch]$Apply
)

$ErrorActionPreference = 'Stop'
if (-not $ClaudeHome) { $ClaudeHome = Join-Path $env:USERPROFILE '.claude' }
if (-not $TasksFile) {
  # In the repo this script is three folders below the root. The installed copy under ~/.claude is not: scripts\scheduled\tasks.json
  # lives in the repo and does not sync. Then ask profile-paths.ps1: the machine profile repoRoot, else CCV3_REPO_ROOT, else ~/continuous-claude.
  # The installed copy never uses the relative path: a stale file at ~\scripts\scheduled\tasks.json must not beat the configured repo.
  $near = Join-Path (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path 'scripts\scheduled\tasks.json'
  $installed = $PSScriptRoot.TrimEnd('\').StartsWith($ClaudeHome.TrimEnd('\') + '\', [System.StringComparison]::OrdinalIgnoreCase)
  if (-not $installed -and (Test-Path -LiteralPath $near -PathType Leaf)) {
    $TasksFile = $near
  } else {
    . (Join-Path $PSScriptRoot 'profile-paths.ps1')
    $TasksFile = Join-Path (Get-Ccv3Paths 3>$null).RepoRoot 'scripts\scheduled\tasks.json'
  }
}
if (-not (Test-Path -LiteralPath $TasksFile -PathType Leaf)) {
  Write-Host "[REFUSED] tasks.json not found at $TasksFile. Pass -TasksFile, or set CCV3_REPO_ROOT to the repo (a machine profile repoRoot wins over it)."
  exit 1
}

function Get-Trigger([string]$text) {
  if ($text -match '^daily (\d{2}:\d{2})$') { return New-ScheduledTaskTrigger -Daily -At $Matches[1] }
  if ($text -match '^weekly (\w+) (\d{2}:\d{2})$') { return New-ScheduledTaskTrigger -Weekly -DaysOfWeek $Matches[1] -At $Matches[2] }
  if ($text -match '^every (\d+)m$') {
    $n = [int]$Matches[1]
    if ($n -lt 1 -or $n -gt 1439) { throw "unsupported trigger '$text': every Nm needs N from 1 to 1439" }
    # Repeat all day, for ever: a Once trigger from midnight today with an interval and NO -RepetitionDuration (an empty
    # duration repeats for ever on Windows 10 and later). Do not pass [TimeSpan]::MaxValue: its duration P99999999DT23H59M59S
    # is refused by Register-ScheduledTask as "incorrectly formatted or out of range".
    return New-ScheduledTaskTrigger -Once -At (Get-Date).Date -RepetitionInterval (New-TimeSpan -Minutes $n)
  }
  throw "unsupported trigger '$text'"
}

$launcher = Join-Path $ClaudeHome 'scripts\scheduled\run-task.ps1'

function Get-ActionParts([string]$installed, [string]$name, [bool]$hidden = $false) {
  if ($hidden) {
    # conhost --headless opens no window (-WindowStyle Hidden still flashed one), but it returns 0 whatever the job exits
    # with. run-task.ps1 runs the .bat or .ps1 and writes the exit code to a state file that the harness doctor reads.
    $conhost = Join-Path $env:SystemRoot 'System32\conhost.exe'
    return @($conhost, ('--headless powershell.exe -NoProfile -ExecutionPolicy Bypass -File "' + $launcher + '" -TaskName "' + $name + '" -Script "' + $installed + '"'))
  }
  if ($installed.EndsWith('.ps1')) { return @('powershell.exe', ('-NoProfile -ExecutionPolicy Bypass -File "' + $installed + '"')) }
  return @('cmd.exe', ('/c "' + $installed + '"'))
}

$tasks = @((Get-Content -LiteralPath $TasksFile -Raw | ConvertFrom-Json).tasks)
if ($Only) { $tasks = @($tasks | Where-Object { $_.name -eq $Only }) }
if ($tasks.Count -eq 0) { Write-Host '[REFUSED] no task matches'; exit 1 }

# catchUp must be a daily HH:MM, and every clock value of trigger and catchUp must be a real time (00:00 to 23:59). Checked for
# every task before anything is printed or registered, so a bad value in a later task cannot leave earlier tasks registered.
$clockOk = '(?:[01]\d|2[0-3]):[0-5]\d'
foreach ($t in $tasks) {
  if ($t.catchUp -and ([string]$t.catchUp) -notmatch '^daily \d{2}:\d{2}$') {
    Write-Host "[REFUSED] $($t.name): catchUp must be 'daily HH:MM', got '$($t.catchUp)'. Nothing registered."
    exit 1
  }
  foreach ($field in 'trigger', 'catchUp') {
    $text = [string]$t.$field
    if ($text -match '^(?:daily|weekly \w+) (\d{2}:\d{2})$' -and $Matches[1] -notmatch "^$clockOk$") {
      Write-Host "[REFUSED] $($t.name): $field '$text' is not a real clock time (00:00 to 23:59). Nothing registered."
      exit 1
    }
  }
}

function Get-Installed($t) {
  $rel = ([string]$t.script) -replace '^\.claude[\\/]', ''
  Join-Path $ClaudeHome ($rel -replace '/', '\')
}

# The files a task needs: its script, and the launcher when it is hidden.
function Get-MissingFiles($t) {
  $need = @(Get-Installed $t)
  if ($t.hidden -eq $true) { $need += $launcher }
  @($need | Where-Object { -not (Test-Path -LiteralPath $_ -PathType Leaf) })
}

# Check every installed file first, so -Apply never registers some tasks and then refuses.
$absent = @($tasks | ForEach-Object { Get-MissingFiles $_ } | Select-Object -Unique)
$missing = $absent.Count
if ($Apply -and $missing -gt 0) {
  foreach ($p in $absent) { Write-Host "[MISSING] $p" }
  Write-Host "[REFUSED] $missing installed script(s) missing. Run the forward sync first. Nothing registered."
  exit 1
}

# Power settings come from the llm and wake fields (a missing field is false). Windows defaults are no start on
# battery, stop when going on battery, no wake. An llm job must run on battery. Only wake=true wakes the laptop.
# New-ScheduledTaskSettingsSet builds an object in memory: it changes nothing, so a dry run can print what it holds.
function Get-TaskSettings($t) {
  $set = @{ ExecutionTimeLimit = (New-TimeSpan -Minutes ([int]$t.execLimitMin)); StartWhenAvailable = $true }
  if ($t.llm -eq $true -or $t.battery -eq $true) { $set.AllowStartIfOnBatteries = $true; $set.DontStopIfGoingOnBatteries = $true }
  if ($t.wake -eq $true) { $set.WakeToRun = $true }
  New-ScheduledTaskSettingsSet @set
}

foreach ($t in $tasks) {
  $installed = Get-Installed $t
  $parts = Get-ActionParts $installed $t.name ($t.hidden -eq $true)
  $trig = Get-Trigger $t.trigger   # a bad trigger fails the dry run too, not only -Apply
  $settings = Get-TaskSettings $t
  $llm = if ($t.llm -eq $true) { 'true' } else { 'false' }
  $battery = if ($settings.DisallowStartIfOnBatteries -or $settings.StopIfGoingOnBatteries) { 'block' } else { 'allow' }
  $wake = if ($settings.WakeToRun) { 'yes' } else { 'no' }
  Write-Host ("{0}: {1} {2}  [{3}, limit {4} min, llm={5} battery={6} wake={7}]" -f $t.name, $parts[0], $parts[1], $t.trigger, $t.execLimitMin, $llm, $battery, $wake)
  if ($trig.Repetition -and $trig.Repetition.Interval) { Write-Host ("  repeat: every {0}, duration '{1}'" -f $trig.Repetition.Interval, $trig.Repetition.Duration) }
  $catchTrig = $null
  if ($t.catchUp) { $catchTrig = Get-Trigger ([string]$t.catchUp); Write-Host ("  catch-up: {0}" -f $t.catchUp) }
  if ($t.wake -eq $true -and $t.llm -ne $true -and $t.battery -ne $true) { Write-Host "[WARN] $($t.name): wake=true needs llm=true or battery=true. A task that is blocked on battery is stopped at once, so the wake does nothing there." }
  $gone = Get-MissingFiles $t
  if ($gone.Count -gt 0) { foreach ($p in $gone) { Write-Host "  [MISSING] $p" }; continue }
  if (-not $Apply) { continue }
  $action = New-ScheduledTaskAction -Execute $parts[0] -Argument $parts[1] -WorkingDirectory $ClaudeHome
  # The main trigger first, the catch-up second: the harness doctor reads the first calendar trigger.
  $triggers = @(Get-Trigger $t.trigger)
  if ($catchTrig) { $triggers = @($triggers[0], $catchTrig) }
  Register-ScheduledTask -TaskName $t.name -Action $action -Trigger $triggers -Settings $settings -Force | Out-Null
  Write-Host '  registered'
}

if (-not $Apply) { Write-Host 'DRY RUN: nothing changed. Pass -Apply to register.' }
exit 0
