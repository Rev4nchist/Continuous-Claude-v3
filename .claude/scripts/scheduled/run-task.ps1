<#
.SYNOPSIS
  Run one scheduled job and write its exit code to a state file.

.DESCRIPTION
  A scheduled task starts this through conhost.exe --headless, so no window opens. conhost.exe --headless returns 0
  whatever its child exits with, so Task Scheduler cannot see a failed job. This writes
  <ClaudeHome>\state\scheduled-exit\<TaskName>.json: { task, startedAt, endedAt, exit }. The harness doctor reads it.
  The record is written before the job starts (endedAt and exit null), so a killed job leaves a start with no end.
  A record that cannot be written never stops the job: the doctor then reports a missing or old record.
  .bat runs through cmd.exe /c, .ps1 through powershell.exe -NoProfile -ExecutionPolicy Bypass -File.
  -StateDir overrides the folder (tests).

  PowerShell 5.1 compatible, ASCII only.
#>
param(
  [Parameter(Mandatory = $true)][string]$TaskName,
  [Parameter(Mandatory = $true)][string]$Script,
  [string]$StateDir = ''
)

$ErrorActionPreference = 'Stop'
# The installed copy is <ClaudeHome>\scripts\scheduled\run-task.ps1.
if (-not $StateDir) { $StateDir = Join-Path (Split-Path (Split-Path $PSScriptRoot -Parent) -Parent) 'state\scheduled-exit' }
$recordFile = Join-Path $StateDir ($TaskName + '.json')
$startedAt = (Get-Date).ToUniversalTime().ToString('o')

function Write-ExitRecord($endedAt, $exitCode) {
  try {
    New-Item -ItemType Directory -Force -Path $StateDir | Out-Null
    $json = [pscustomobject]@{ task = $TaskName; startedAt = $startedAt; endedAt = $endedAt; exit = $exitCode } | ConvertTo-Json -Compress
    $temp = $recordFile + '.' + $PID + '.tmp'
    # No byte order mark: Windows PowerShell 5.1 "Set-Content -Encoding UTF8" writes one, and JSON readers refuse it.
    [System.IO.File]::WriteAllText($temp, $json)
    Move-Item -LiteralPath $temp -Destination $recordFile -Force
  } catch {
    Write-Warning "run-task: cannot write $recordFile : $($_.Exception.Message)"
  }
}

Write-ExitRecord $null $null
$code = 1
try {
  if (-not (Test-Path -LiteralPath $Script -PathType Leaf)) { throw "job script not found: $Script" }
  $global:LASTEXITCODE = $null
  # Continue: a job that writes to stderr must not end the launcher before it records the code.
  $ErrorActionPreference = 'Continue'
  if ($Script.EndsWith('.ps1')) { & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $Script } else { & cmd.exe /c $Script }
  if ($null -ne $LASTEXITCODE) { $code = $LASTEXITCODE }
} catch {
  Write-Warning "run-task: $($_.Exception.Message)"
}
Write-ExitRecord ((Get-Date).ToUniversalTime().ToString('o')) $code
exit $code
