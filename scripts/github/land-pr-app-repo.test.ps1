# Wiring test for the repo guards and the sync line of land-pr.ps1 (lane app-pr-ready-land, PR 2).
# Run: pwsh -NoProfile -File scripts/github/land-pr-app-repo.test.ps1
#
# land-pr.ps1 runs as a child process with a stub gh.cmd, node.cmd and bash.cmd first on PATH. No real gh, merge or sync runs.
# The git remote `fork` of each fixture repo carries a url that names a repo (raw config, never rewritten); a url.<bare>.insteadOf
# entry sends the real fetch to a local bare folder, so the local steps after a merged PR can run.
#
# Failure modes (one or more checks each):
#   an app land with the default -RepoPath runs git on the CCv3 clone          -> G1 (refused before any gh call)
#   -RepoPath names another repo than -Repo, either direction                  -> G2 (app Repo, CCv3 clone), G3 (CCv3 Repo, app clone)
#   a url form is not read (https, ssh, ssh://, any case)                      -> G4 (the guard passes, so gh is called)
#   an app repo whose remote url cannot be read is let through                 -> G5 (a local path url is refused for an app repo)
#   the CCv3 land stops syncing ~/.claude, or an app land syncs it             -> S1 (app: sync skipped), S2 (CCv3: sync runs)
#   an app land hands the app remote to the none-check, which fetches it in the CCv3 clone -> B1 (--remote fork, --band-base main); a CCv3 land changes -> B2
$ErrorActionPreference = 'Stop'
$script = Join-Path $PSScriptRoot 'land-pr.ps1'
$fail = 0; $pass = 0
$lastText = ''
function Check([string]$name, [bool]$ok) {
  if ($ok) { Write-Host "PASS  $name"; $script:pass++ }
  else { Write-Host "FAIL  $name"; $script:fail++; $t = "$script:lastText"; Write-Host ('      child output: ' + $t.Substring(0, [Math]::Min(700, $t.Length))) }
}
$tmpRoot = [System.IO.Path]::GetFullPath([System.IO.Path]::GetTempPath())
$work = Join-Path $tmpRoot ('land-pr-app-test-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $work | Out-Null
# A copy of land-pr.ps1 in a temp "own root" with no review-router.config.json, so the land check of this checkout cannot apply.
$ownGithub = Join-Path $work 'own\scripts\github'
New-Item -ItemType Directory -Force -Path $ownGithub | Out-Null
Copy-Item -LiteralPath $script -Destination (Join-Path $ownGithub 'land-pr.ps1') -Force
$script = Join-Path $ownGithub 'land-pr.ps1'
$oldPath = $env:PATH
$sha = '0123456789abcdef0123456789abcdef01234567'
$gitq = @('-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=NUL')
$ccv3 = 'Rev4nchist/Continuous-Claude-v3'
$app = 'Rev4nchist/Factory-Scratch-Check'
# No case may reach a network transport. GIT_SSH_COMMAND names a stub that leaves a flag and fails, so a fetch that reaches ssh is seen (N1).
# GIT_ALLOW_PROTOCOL is not set: it would make git refuse ssh before the stub runs, and N1 could never fail.
$sshFlag = Join-Path $work 'ssh-was-called.flag'
$sshStub = Join-Path $work 'ssh-stub.cmd'
Set-Content -LiteralPath $sshStub -Encoding ascii -Value @('@echo off', "echo called> `"$sshFlag`"", 'exit /b 255')

function New-Case([string]$name, [string]$RemoteUrl, [string]$PrRepo, [string]$RemoteName = 'fork', [bool]$Unmerged = $false) {
  $dir = Join-Path $work $name; $stub = Join-Path $dir 'stub'; $repo = Join-Path $dir 'repo'; $bare = Join-Path $dir 'fork.git'
  New-Item -ItemType Directory -Force -Path $stub, $repo | Out-Null
  git init -q -b main $repo 2>&1 | Out-Null
  Set-Content -LiteralPath (Join-Path $repo 'README.md') -Value 'fixture'
  git -C $repo add -A 2>&1 | Out-Null
  git -C $repo @gitq commit -q -m init 2>&1 | Out-Null
  git init -q --bare -b main $bare 2>&1 | Out-Null
  git -C $repo remote add $RemoteName $RemoteUrl
  if ($RemoteUrl -match '^(https://github\.com/|git@github\.com:|ssh://git@github\.com/)') { git -C $repo config "url.$($bare -replace '\\', '/').insteadOf" $RemoteUrl }
  git -C $repo push -q $bare main 2>&1 | Out-Null
  $pull = (@{ merged = (-not $Unmerged); head = @{ ref = 'feat/x'; sha = $sha } } | ConvertTo-Json -Compress)
  Set-Content -LiteralPath (Join-Path $stub 'status.json') -Value (@{ ready = $true; head = $sha; mergeable_state = 'clean'; reasons = @() } | ConvertTo-Json -Compress)
  Set-Content -LiteralPath (Join-Path $stub 'pull.json') -Value $pull
  Set-Content -LiteralPath (Join-Path $stub 'gh.cmd') -Encoding ascii -Value @(
    '@echo off',
    'echo %*>> "%~dp0gh.log"',
    "if `"%~1`"==`"api`" if `"%~2`"==`"repos/$PrRepo/pulls/7`" (type `"%~dp0pull.json`" & exit /b 0)",
    'exit /b 1')
  # An unmerged case reaches the none-pick check: the stub node answers the READY and re-check steps, logs the none-check arguments and refuses (exit 1), so nothing merges.
  $nodeLines = if ($Unmerged) { @('@echo off', 'echo %~1| findstr /c:"review-status" >nul && goto rs', 'echo %~1| findstr /c:"land-none-check" >nul && goto ln', 'exit /b 0', ':rs', 'type "%~dp0status.json"', 'exit /b 0', ':ln', 'echo %*> "%~dp0none-args.txt"', 'echo REFUSED: stub none-check', 'exit /b 1') } else { @('@echo off', 'exit /b 0') }
  Set-Content -LiteralPath (Join-Path $stub 'node.cmd') -Encoding ascii -Value $nodeLines
  Set-Content -LiteralPath (Join-Path $stub 'bash.cmd') -Encoding ascii -Value @('@echo off', 'echo ran> "%~dp0sync.flag"', 'echo stub bash: sync ran', 'exit /b 0')
  [pscustomobject]@{ Stub = $stub; Repo = $repo; GhLog = (Join-Path $stub 'gh.log'); SyncFlag = (Join-Path $stub 'sync.flag'); NoneArgs = (Join-Path $stub 'none-args.txt') }
}
function Invoke-Land($case, [string[]]$landArgs) {
  $env:PATH = "$($case.Stub);$oldPath"
  $d = Join-Path $work ('state-' + [guid]::NewGuid().ToString('N').Substring(0, 6)); New-Item -ItemType Directory -Force -Path $d | Out-Null
  $env:CCV3_LAND_LOCK = Join-Path $d 'land.lock'; $env:CCV3_LAND_LOCK_LOG = Join-Path $d 'land-lock.log'; $env:CCV3_SYNC_CURSOR = Join-Path $d 'sync-cursor'
  $env:CLAUDE_CODE_GIT_BASH_PATH = Join-Path $case.Stub 'bash.cmd'
  $found = (Get-Command gh -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source
  if ($found -ne (Join-Path $case.Stub 'gh.cmd')) { throw "harness: gh resolves to '$found', not the stub; stopping before any real gh call" }
  $env:GIT_SSH_COMMAND = "`"$sshStub`""; $env:GIT_TERMINAL_PROMPT = '0'
  $out = & pwsh -NoProfile -File $script -Pr 7 @landArgs 2>&1
  $script:lastText = ($out | Out-String)
  [pscustomobject]@{ Code = $LASTEXITCODE; Text = $script:lastText }
}

try {
  # G1: an app repo with the default -RepoPath is refused before any gh call.
  $c = New-Case 'g1' "https://github.com/$app.git" $app
  $r = Invoke-Land $c @('-Repo', $app, '-NoSync')
  Check 'G1 default path: exit 1' ($r.Code -eq 1)
  Check 'G1 default path: the text says an explicit -RepoPath is needed' ($r.Text -match 'needs an explicit -RepoPath')
  Check 'G1 default path: gh was never called' (-not (Test-Path $c.GhLog))

  # G2: an app -Repo with a clone whose remote names the CCv3 repo.
  $c = New-Case 'g2' "https://github.com/$ccv3.git" $app
  $r = Invoke-Land $c @('-Repo', $app, '-RepoPath', $c.Repo, '-NoSync')
  Check 'G2 app Repo, CCv3 clone: exit 1, names the mismatch, no gh call' ($r.Code -eq 1 -and $r.Text -match 'does not name' -and -not (Test-Path $c.GhLog))

  # G3: the CCv3 -Repo with a clone whose remote names an app repo.
  $c = New-Case 'g3' "https://github.com/$app.git" $ccv3
  $r = Invoke-Land $c @('-RepoPath', $c.Repo, '-NoSync')
  Check 'G3 CCv3 Repo, app clone: exit 1, names the mismatch, no gh call' ($r.Code -eq 1 -and $r.Text -match 'does not name' -and -not (Test-Path $c.GhLog))

  # G4: every url form of the right repo passes the guard (gh is called), in any case.
  $forms = @{ g4a = "https://github.com/rev4nchist/factory-scratch-check.git"; g4b = "git@github.com:$app.git"; g4c = "ssh://git@github.com/$app"; g4d = "https://github.com/REV4NCHIST/FACTORY-SCRATCH-CHECK" }
  foreach ($k in ($forms.Keys | Sort-Object)) {
    $c = New-Case $k $forms[$k] $app
    $r = Invoke-Land $c @('-Repo', $app, '-RepoPath', $c.Repo, '-NoSync')
    Check "G4 $k url form passes the guard" ((Test-Path $c.GhLog) -and $r.Text -notmatch 'does not name' -and $r.Text -notmatch 'needs an explicit')
  }

  # G5: an app repo whose remote url cannot be read as owner/name is refused (fail closed).
  $c = New-Case 'g5' (Join-Path $work 'g5\somewhere.git') $app
  $r = Invoke-Land $c @('-Repo', $app, '-RepoPath', $c.Repo, '-NoSync')
  Check 'G5 unreadable url for an app repo: exit 1, no gh call' ($r.Code -eq 1 -and -not (Test-Path $c.GhLog))

  # S1: an already merged app PR, no -NoSync: the local steps run, the sync of ~/.claude does not.
  $c = New-Case 's1' "https://github.com/$app.git" $app
  $r = Invoke-Land $c @('-Repo', $app, '-RepoPath', $c.Repo)
  Check 'S1 app land: exit 0 and a LANDED line' ($r.Code -eq 0 -and $r.Text -match 'LANDED #7')
  Check 'S1 app land: the sync was skipped and the sync script never ran' ($r.Text -match 'sync skipped: not the CCv3 repo' -and -not (Test-Path $c.SyncFlag))

  # S2: the CCv3 land with the same fixture shape still runs the sync step (the old behaviour, unchanged).
  $c = New-Case 's2' "https://github.com/$ccv3.git" $ccv3
  $r = Invoke-Land $c @('-RepoPath', $c.Repo)
  Check 'S2 CCv3 land: the sync step ran' ((Test-Path $c.SyncFlag) -and $r.Text -match 'sync ~/.claude through a temp worktree' -and $r.Text -notmatch 'sync skipped')

  # B1: an app land (-Remote origin, the remote of the app clone) gives the none-check the CCv3 remote fork and the CCv3 base main.
  # The check reads the band code of the CCv3 checkout, which has only fork: the app remote must never reach it (R5 of PR 1, card app-land-none-check-remote).
  $c = New-Case 'b1' "https://github.com/$app.git" $app 'origin' $true
  $r = Invoke-Land $c @('-Repo', $app, '-RepoPath', $c.Repo, '-Remote', 'origin', '-NoSync')
  $noneArgs = if (Test-Path $c.NoneArgs) { Get-Content -LiteralPath $c.NoneArgs -Raw } else { '' }
  Check 'B1 app land: the none-check was reached and refused, nothing merged' ((Test-Path $c.NoneArgs) -and $r.Code -ne 0 -and $r.Text -match 'Nothing was merged')
  Check 'B1 app land: the none-check got --remote fork and --band-base main' ($noneArgs -match '--remote fork\b' -and $noneArgs -match '--band-base main\b')
  Check 'B1 app land: the none-check never got the app remote origin' ($noneArgs -notmatch '--remote origin')
  Check 'B1 app land: the none-check still got the app repo and the head' ($noneArgs -match "--repo $app" -and $noneArgs -match "--head $sha")

  # B2: a CCv3 land keeps its own remote and no --band-base (the CCv3 base is the PR base, as before).
  $c = New-Case 'b2' "https://github.com/$ccv3.git" $ccv3 'fork' $true
  $r = Invoke-Land $c @('-RepoPath', $c.Repo, '-NoSync')
  $noneArgs = if (Test-Path $c.NoneArgs) { Get-Content -LiteralPath $c.NoneArgs -Raw } else { '' }
  Check 'B2 CCv3 land: the none-check was reached' (Test-Path $c.NoneArgs)
  Check 'B2 CCv3 land: the none-check got --remote fork and no --band-base' ($noneArgs -match '--remote fork\b' -and $noneArgs -notmatch '--band-base')

  # N1: no case above reached a network transport (follow-up (a) of PR 898: the ssh url forms G4b and G4c used to reach a real fetch).
  Check 'N1 no network: the ssh stub was never called by any case' (-not (Test-Path $sshFlag))
}
finally {
  $env:PATH = $oldPath
  foreach ($v in 'CCV3_LAND_LOCK', 'CCV3_LAND_LOCK_LOG', 'CCV3_SYNC_CURSOR', 'CLAUDE_CODE_GIT_BASH_PATH', 'GIT_SSH_COMMAND', 'GIT_TERMINAL_PROMPT') { Remove-Item "Env:\$v" -ErrorAction SilentlyContinue }
  Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}
Write-Host ''
Write-Host "$pass passed, $fail failed"
exit ([int]($fail -gt 0))
