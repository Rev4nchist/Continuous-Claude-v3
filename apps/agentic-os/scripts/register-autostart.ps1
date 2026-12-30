<#
.SYNOPSIS
  Registers (or removes) the logon task that starts the desktop Agentic OS. Card agentic-os-run-desktop.

.DESCRIPTION
  One task, named AgenticOS (the name the health strip reads, src/server/sources/auto-start.ts). It runs at the logon of the
  current user, with no admin rights, and runs `node scripts/start-desktop.mjs` of the app folder this script sits in.
  It restarts the app up to 3 times, 1 minute apart, if the server ends. It has no time limit and runs on battery.
  It has priority 4: normal for the processor, for files and for memory (5 and 6 are lower for memory). With none Windows takes 7, which is low for all three.
  Node can lift only the first. On a full computer the first answer after a rest took 52.7 s with the values of 7, and 2.8 to 5.1 s with those of 4 (2026-12-30).
  Dave's yes: AskUserQuestion tap 2026-12-03, "Scheduled task AgenticOS". Run it from the PRIMARY checkout, never from a worktree:
  a worktree is removed after its card lands and the task would point at nothing.

  pwsh -File apps\agentic-os\scripts\register-autostart.ps1            registers (replaces a task of the same name)
  pwsh -File apps\agentic-os\scripts\register-autostart.ps1 -Remove    removes it
  pwsh -File apps\agentic-os\scripts\register-autostart.ps1 -WhatIf    prints what it would register
#>
[CmdletBinding(SupportsShouldProcess)]
param([switch]$Remove)

$ErrorActionPreference = 'Stop'
$TaskName = 'AgenticOS'
$AppDir = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path

if ($Remove) {
  if ($PSCmdlet.ShouldProcess($TaskName, 'Unregister-ScheduledTask')) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    "removed: $TaskName"
  }
  return
}

if ($AppDir -match '[\\/]\.claude[\\/]worktrees[\\/]') {
  throw "Run this from the primary checkout. $AppDir is a worktree: it is removed after its card lands."
}
$node = (Get-Command node -ErrorAction Stop).Source
$script = Join-Path $AppDir 'scripts\start-desktop.mjs'
if (-not (Test-Path -LiteralPath $script)) { throw "Missing $script" }

$user = "$env:USERDOMAIN\$env:USERNAME"
# conhost.exe --headless: node is a console program, and a plain run at logon opens a visible Windows Terminal window
# (measured 2026-12-03: plain = 1 new window, headless = 0; .claudedocs/e2e-agentic-os-run-desktop/window-check.txt).
$action = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument "--headless `"$node`" `"$script`"" -WorkingDirectory $AppDir
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew -Priority 4

if ($PSCmdlet.ShouldProcess($TaskName, "Register-ScheduledTask: conhost.exe --headless $node `"$script`" at logon of $user, task priority $($settings.Priority)")) {
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings `
    -Description 'Starts the desktop Agentic OS on 127.0.0.1:3010 at logon (card agentic-os-run-desktop).' -Force | Out-Null
  "registered: $TaskName -> $node `"$script`""
}
