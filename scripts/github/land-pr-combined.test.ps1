# Wiring test for the combined check and the main CI gate in land-pr.ps1 (card land-combined-check).
# Run: pwsh -NoProfile -File scripts/github/land-pr-combined.test.ps1
#
# land-pr.ps1 runs as a child process with stub gh.cmd, node.cmd and bash.cmd first on PATH (same harness as land-pr-lock.test.ps1).
# No real gh, review, merge or sync runs. The helpers (land-combined-check.mjs, land-main-ci.mjs) have their own node tests; here the
# stub node answers for them with an exit code from a file and records its arguments, so the test reads what the land step PASSED.
#
# Failure modes (one or more checks each):
#   a PR whose merged tree fails the check is merged anyway in enforce mode                -> W1 (exit 1, no merge call, no lock left)
#   the helper is not given the PR head, the remote or the mode                            -> W1, W2
#   no key in any root is a quiet warn, so a lost key switches the gate off                -> W2 (no config, and a config with no key: enforce)
#   a helper that does not run (a crash) stops the land in warn mode                       -> W4
#   config land.combined_check = off does not switch the check off                         -> W3
#   a typo in the config value switches the gate off instead of on                         -> W5
#   red main CI still syncs ~/.claude in enforce mode, or the land exits 0                 -> W6 (SYNC HELD, exit 1, sync not run)
#   a green main CI blocks the sync, or the CI helper is not given the repo and the sha     -> W7
#   warn mode holds the sync on a red CI                                                    -> W8
#   -NoSync still waits for CI                                                              -> W9
#   a mode written in capitals reaches the helper as written and the helper rejects it        -> W10 (the helper must get the lower-case word)
#   an unreadable config is dropped with no word, so a broken gate looks like a quiet default -> W11 (a WARNING names the file)
#   an app repo (not the CCv3 repo) runs the CCv3 combined check on a tree that is not its own -> W12 (the guard is in the source)
#   the helper gets the 600 s default, which a slow test file has passed, so enforce refuses a good PR -> W1 (--timeout-sec 1800)
#   a helper that exits 0 and prints nothing (its isMain test is false through a junction) counts as a pass -> W19, W21
#   a skipped answer is refused as if it were silent                                         -> W20
#   a main CI helper that exits 0 without its green line lets the sync run                    -> W22, W23
$ErrorActionPreference = 'Stop'
$script = Join-Path $PSScriptRoot 'land-pr.ps1'
$fail = 0; $pass = 0
function Check([string]$name, [bool]$ok) {
  if ($ok) { Write-Host "PASS  $name"; $script:pass++ } else { Write-Host "FAIL  $name"; $script:fail++ }
}

$tmpRoot = [System.IO.Path]::GetFullPath([System.IO.Path]::GetTempPath())
$work = Join-Path $tmpRoot ('land-pr-combined-test-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $work | Out-Null
# A copy of land-pr.ps1 in a temp "own root" with no review-router.config.json: the script reads config from its own checkout too.
$ownGithub = Join-Path $work 'own\scripts\github'
New-Item -ItemType Directory -Force -Path $ownGithub | Out-Null
Copy-Item -LiteralPath $script -Destination (Join-Path $ownGithub 'land-pr.ps1') -Force
$script = Join-Path $ownGithub 'land-pr.ps1'
$oldPath = $env:PATH
$sha = '0123456789abcdef0123456789abcdef01234567'
$branch = 'fix/combined-wiring'
$prUrl = 'repos/Rev4nchist/Continuous-Claude-v3/pulls/7'
$gitq = @('-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=NUL')

function New-Case([string]$name, [int]$CombinedExit = 0, [int]$CiExit = 0, [string]$Config = '', [int]$RunsExit = 0, $RunsText = $null, [string]$MergeRewrite = '', $CombinedText = $null, $CiText = $null) {
  $dir = Join-Path $work $name; $stub = Join-Path $dir 'stub'; $repo = Join-Path $dir 'repo'; $remote = Join-Path $dir 'fork.git'
  New-Item -ItemType Directory -Force -Path $stub, $repo | Out-Null
  git init -q -b main $repo 2>&1 | Out-Null
  Set-Content -LiteralPath (Join-Path $repo 'README.md') -Value 'fixture'
  git -C $repo add -A 2>&1 | Out-Null
  git -C $repo @gitq commit -q -m init 2>&1 | Out-Null
  git init -q --bare -b main $remote 2>&1 | Out-Null
  git -C $repo remote add fork $remote
  git -C $repo push -q fork main 2>&1 | Out-Null
  if ($Config) { Set-Content -LiteralPath (Join-Path $repo 'review-router.config.json') -Value $Config }
  $pull = { param($merged) (@{ merged = $merged; head = @{ ref = $branch; sha = $sha } } | ConvertTo-Json -Compress) }
  Set-Content -LiteralPath (Join-Path $stub 'pull.json') -Value (& $pull $false)
  Set-Content -LiteralPath (Join-Path $stub 'merged.json') -Value (& $pull $true)
  Set-Content -LiteralPath (Join-Path $stub 'status.json') -Value (@{ ready = $true; head = $sha; mergeable_state = 'clean'; reasons = @() } | ConvertTo-Json -Compress)
  Set-Content -LiteralPath (Join-Path $stub 'combined-exit.txt') -Value $CombinedExit
  Set-Content -LiteralPath (Join-Path $stub 'ci-exit.txt') -Value $CiExit
  Set-Content -LiteralPath (Join-Path $stub 'runs-exit.txt') -Value $RunsExit
  # The last lines the real helpers print: only PASS or skipped, and only green, go with exit 0.
  if ($null -eq $CombinedText) { $CombinedText = if ($CombinedExit) { 'combined check: refused: stub answer' } else { 'combined check: PASS (1 check(s) on the merged tree of fork/main 1234567 and 0123456)' } }
  if ($null -eq $CiText) { $CiText = if ($CiExit) { 'main CI: stub answer' } else { 'main CI: green on 0123456 (stub answer)' } }
  Set-Content -LiteralPath (Join-Path $stub 'combined-out.txt') -Value $CombinedText
  Set-Content -LiteralPath (Join-Path $stub 'ci-out.txt') -Value $CiText
  if ($null -eq $RunsText) { $RunsText = switch ($RunsExit) { 0 { 'no open run' } 1 { 'open runs: stub answer' } default { '' } } }
  Set-Content -LiteralPath (Join-Path $stub 'runs-out.txt') -Value $RunsText
  # MergeRewrite: the stub merge call rewrites the config of the repo, as the fast-forward after a real merge brings in the PR's own config.
  $mergeRewriteLine = if ($MergeRewrite) { 'echo ' + $MergeRewrite + '> "' + (Join-Path $repo 'review-router.config.json') + '"' } else { 'rem no rewrite' }
  Set-Content -LiteralPath (Join-Path $stub 'gh.cmd') -Encoding ascii -Value @(
    '@echo off',
    "if `"%~1`"==`"api`" if `"%~2`"==`"$prUrl/merge`" goto merge",
    "if `"%~1`"==`"api`" if `"%~2`"==`"$prUrl`" goto pull",
    'echo stub gh: unexpected arguments: %* 1>&2',
    'exit /b 1',
    ':merge',
    'echo merged> "%~dp0merge.flag"',
    $mergeRewriteLine,
    'echo {}',
    'exit /b 0',
    ':pull',
    'if exist "%~dp0merge.flag" goto post',
    'type "%~dp0pull.json"',
    'exit /b 0',
    ':post',
    'type "%~dp0merged.json"',
    'exit /b 0')
  Set-Content -LiteralPath (Join-Path $stub 'node.cmd') -Encoding ascii -Value @(
    '@echo off',
    'echo %~1| findstr /c:"review-status" >nul && goto rs',
    'echo %~1| findstr /c:"land-recheck" >nul && goto ok',
    'echo %~1| findstr /c:"land-none-check" >nul && goto ok',
    'echo %~1| findstr /c:"migration-gate" >nul && goto ok',
    'echo %~1| findstr /c:"land-combined-check" >nul && goto cc',
    'echo %~1| findstr /c:"land-main-ci" >nul && goto ci',
    'echo %~1| findstr /c:"land-wrap" >nul && goto runs',
    'echo stub node: unexpected arguments: %* 1>&2',
    'exit /b 9',
    ':rs',
    'type "%~dp0status.json"',
    'exit /b 0',
    ':ok',
    'exit /b 0',
    ':cc',
    'echo %*>> "%~dp0combined-args.txt"',
    'type "%~dp0combined-out.txt"',
    'set /p code=<"%~dp0combined-exit.txt"',
    'exit /b %code%',
    ':ci',
    'echo ci>> "%~dp0order.txt"',
    'echo %*>> "%~dp0ci-args.txt"',
    'type "%~dp0ci-out.txt"',
    'set /p code=<"%~dp0ci-exit.txt"',
    'exit /b %code%',
    ':runs',
    'echo runs>> "%~dp0order.txt"',
    'echo %*>> "%~dp0runs-args.txt"',
    'type "%~dp0runs-out.txt"',
    'set /p code=<"%~dp0runs-exit.txt"',
    'exit /b %code%')
  # The sync stub writes the cursor the way the real sync does, so a confirmed sync exits 0.
  Set-Content -LiteralPath (Join-Path $stub 'bash.cmd') -Encoding ascii -Value @(
    '@echo off',
    'echo ran> "%~dp0bash-ran.flag"',
    'git rev-parse main> "%CCV3_SYNC_CURSOR%"',
    'exit /b 0')
  [pscustomobject]@{ Name = $name; Stub = $stub; Repo = $repo; Merge = (Join-Path $stub 'merge.flag'); CombinedArgs = (Join-Path $stub 'combined-args.txt'); CiArgs = (Join-Path $stub 'ci-args.txt'); RunsArgs = (Join-Path $stub 'runs-args.txt'); Order = (Join-Path $stub 'order.txt'); BashRan = (Join-Path $stub 'bash-ran.flag') }
}
function New-Paths([string]$name) {
  $d = Join-Path $work "$name-state"; New-Item -ItemType Directory -Force -Path $d | Out-Null
  [pscustomobject]@{ Lock = (Join-Path $d 'land.lock'); Log = (Join-Path $d 'land-lock.log'); Cursor = (Join-Path $d 'sync-cursor') }
}
function Invoke-Land($case, $paths, [string[]]$extra = @('-NoSync')) {
  $env:PATH = "$($case.Stub);$oldPath"
  $env:CCV3_LAND_LOCK = $paths.Lock; $env:CCV3_LAND_LOCK_LOG = $paths.Log; $env:CCV3_SYNC_CURSOR = $paths.Cursor
  $env:CLAUDE_CODE_GIT_BASH_PATH = Join-Path $case.Stub 'bash.cmd'
  $found = (Get-Command gh -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source
  if ($found -ne (Join-Path $case.Stub 'gh.cmd')) { throw "harness: gh resolves to '$found', not the stub; stopping before any real gh call" }
  $out = & pwsh -NoProfile -File $script -Pr 7 -RepoPath $case.Repo @extra 2>&1
  [pscustomobject]@{ Code = $LASTEXITCODE; Text = ($out | Out-String) }
}
function Read-Text([string]$path) { if (Test-Path -LiteralPath $path) { Get-Content -LiteralPath $path -Raw } else { '' } }
$enforce = '{"land":{"combined_check":"enforce"}}'
$warn = '{"land":{"combined_check":"warn"}}'

try {
  # W1: enforce, the combined check refuses: no merge call, exit 1, the lock is released, the helper got head, remote and mode.
  $c = New-Case 'w1' -CombinedExit 1 -Config $enforce; $p = New-Paths 'w1'
  $r = Invoke-Land $c $p
  Check 'W1 enforce refusal: exit 1' ($r.Code -eq 1)
  Check 'W1 enforce refusal: STOPPED text names the check and says nothing was merged' ($r.Text -match 'combined check stopped #7 \(exit 1\)\. Nothing was merged')
  Check 'W1 enforce refusal: the text says a return to warn needs Dave''s tap, not that setting warn is a fix' ($r.Text -match 'needs Dave''s tap' -and $r.Text -notmatch 'turns the stop into a warning')
  Check 'W1 enforce refusal: no merge call' (-not (Test-Path $c.Merge))
  Check 'W1 enforce refusal: no lock file is left' (-not (Test-Path $p.Lock))
  $args1 = Read-Text $c.CombinedArgs
  Check 'W1 enforce refusal: the helper got the PR head, the remote and the mode' ($args1 -match "--head $sha" -and $args1 -match '--remote fork' -and $args1 -match '--mode enforce' -and $args1 -match '--repo-path')
  Check 'W1 enforce refusal: the helper got a limit of 1800 s for each check' ($args1 -match '--timeout-sec 1800(\s|$)')

  # W2: no key in any root: the default is enforce (a lost key must not switch the gate off); a clean check lets the land go on and the LANDED line names it.
  $c = New-Case 'w2'; $p = New-Paths 'w2'
  $r = Invoke-Land $c $p
  Check 'W2 default: the land succeeds' ($r.Code -eq 0 -and (Test-Path $c.Merge))
  Check 'W2 default: the helper ran in enforce mode' ((Read-Text $c.CombinedArgs) -match '--mode enforce')
  Check 'W2 default: the LANDED line names the check' ($r.Text -match 'LANDED #7: .*combined check \(enforce\)')
  $c = New-Case 'w2b' -CombinedExit 1 -Config '{"land":{}}'; $p = New-Paths 'w2b'
  $r = Invoke-Land $c $p
  Check 'W2 a config with no key: a failed check refuses, no merge' ($r.Code -eq 1 -and -not (Test-Path $c.Merge))

  # W3: config off: the helper never runs.
  $c = New-Case 'w3' -CombinedExit 1 -Config '{"land":{"combined_check":"off"}}'; $p = New-Paths 'w3'
  $r = Invoke-Land $c $p
  Check 'W3 off: the land succeeds' ($r.Code -eq 0 -and (Test-Path $c.Merge))
  Check 'W3 off: the helper never ran' (-not (Test-Path $c.CombinedArgs))

  # W4: warn mode and a helper that did not run cleanly (exit 1 from a crash): a warning, the land goes on.
  $c = New-Case 'w4' -CombinedExit 1 -Config $warn; $p = New-Paths 'w4'
  $r = Invoke-Land $c $p
  Check 'W4 warn + helper failure: the land succeeds' ($r.Code -eq 0 -and (Test-Path $c.Merge))
  Check 'W4 warn + helper failure: a WARNING line says so' ($r.Text -match 'WARNING \(warn mode\): the combined check did not run cleanly \(exit 1\)')

  # W5: a typo in the value counts as enforce.
  $c = New-Case 'w5' -CombinedExit 1 -Config '{"land":{"combined_check":"enforc"}}'; $p = New-Paths 'w5'
  $r = Invoke-Land $c $p
  Check 'W5 typo: treated as enforce (refused, no merge)' ($r.Code -eq 1 -and -not (Test-Path $c.Merge) -and (Read-Text $c.CombinedArgs) -match '--mode enforce')

  # W6: enforce, main CI red: the land is merged, the sync is HELD (not run), exit 1, the cursor is not written.
  $c = New-Case 'w6' -CiExit 1 -Config $enforce; $p = New-Paths 'w6'
  $r = Invoke-Land $c $p @()
  Check 'W6 red CI: the merge happened (LANDED line)' ($r.Text -match 'LANDED #7' -and (Test-Path $c.Merge))
  Check 'W6 red CI: SYNC HELD is printed with the CI line' ($r.Text -match 'SYNC HELD: main CI: stub answer')
  Check 'W6 red CI: the sync did not run and the cursor was not written' (-not (Test-Path $c.BashRan) -and -not (Test-Path $p.Cursor))
  Check 'W6 red CI: exit 1' ($r.Code -eq 1)

  # W7: enforce, main CI green: the sync runs and the land exits 0; the CI helper got the repo and a sha.
  $c = New-Case 'w7' -Config $enforce; $p = New-Paths 'w7'
  $r = Invoke-Land $c $p @()
  Check 'W7 green CI: the sync ran, the cursor is confirmed, exit 0' ((Test-Path $c.BashRan) -and $r.Text -match 'SYNC CONFIRMED' -and $r.Code -eq 0)
  $ci7 = Read-Text $c.CiArgs
  Check 'W7 green CI: the CI helper got the repo and a 40-character sha' ($ci7 -match '--repo Rev4nchist/Continuous-Claude-v3' -and $ci7 -match '--sha [0-9a-f]{40}')

  # W8: warn mode, main CI red: a warning, the sync still runs.
  $c = New-Case 'w8' -CiExit 1 -Config $warn; $p = New-Paths 'w8'
  $r = Invoke-Land $c $p @()
  Check 'W8 warn + red CI: the sync ran and the land exits 0' ((Test-Path $c.BashRan) -and $r.Code -eq 0)
  Check 'W8 warn + red CI: a WARNING line names the CI' ($r.Text -match 'WARNING \(warn mode\): main CI: stub answer')

  # W9: -NoSync never waits for CI.
  $c = New-Case 'w9' -CiExit 1 -Config $enforce; $p = New-Paths 'w9'
  $r = Invoke-Land $c $p
  Check 'W9 -NoSync: the CI helper never ran and the land exits 0' (-not (Test-Path $c.CiArgs) -and $r.Code -eq 0)

  # W10: a mode written in capitals is lower-cased before it reaches the helper (case-sensitive match on purpose).
  $c = New-Case 'w10' -CombinedExit 1 -Config '{"land":{"combined_check":"ENFORCE"}}'; $p = New-Paths 'w10'
  $r = Invoke-Land $c $p
  Check 'W10 capitals: the helper got the lower-case word enforce, and enforce refused the land' ((Read-Text $c.CombinedArgs) -cmatch '--mode enforce' -and $r.Code -eq 1 -and -not (Test-Path $c.Merge))

  # W11: a config that cannot be read prints a WARNING that names the file and counts as enforce; a clean check lets the land go on.
  $c = New-Case 'w11' -Config '{ this is not json'; $p = New-Paths 'w11'
  $r = Invoke-Land $c $p
  Check 'W11 unreadable config: a WARNING names the config file' ($r.Text -match 'WARNING: .*review-router\.config\.json.*cannot be read')
  Check 'W11 unreadable config: it counts as enforce, not as an absent key (aegis finding 2)' ((Read-Text $c.CombinedArgs) -cmatch '--mode enforce' -and $r.Code -eq 0)

  # W18: keys that differ only in case cannot be parsed by ConvertFrom-Json. The root counts as enforce, never as a quiet warn default.
  $c = New-Case 'w18' -CombinedExit 1 -Config '{"land":{"combined_check":"warn"},"a":1,"A":2}'; $p = New-Paths 'w18'
  $r = Invoke-Land $c $p
  Check 'W18 keys that differ only in case: the root counts as enforce (refused, no merge)' ((Read-Text $c.CombinedArgs) -cmatch '--mode enforce' -and $r.Code -eq 1 -and -not (Test-Path $c.Merge))
  Check 'W18 keys that differ only in case: a WARNING names the config file' ($r.Text -match 'WARNING: .*review-router\.config\.json.*cannot be read')

  # W17: the PR's own config must not decide its main CI hold. The mode is read once before the merge; the stub merge rewrites the config to warn,
  # as the fast-forward brings in the PR's config. Enforce was read before the merge, so a red main CI still holds the sync (aegis finding 1).
  $c = New-Case 'w17' -CiExit 1 -Config $enforce -MergeRewrite '{"land":{"combined_check":"warn"}}'; $p = New-Paths 'w17'
  $r = Invoke-Land $c $p @()
  Check 'W17 the mode is read before the merge: red CI still holds the sync' ($r.Text -match 'SYNC HELD: main CI: stub answer' -and -not (Test-Path $c.BashRan) -and $r.Code -eq 1)

  # W12: the combined check runs for the CCv3 repo only. A real app-repo land needs the app contract harness (land-pr-app-repo.test.ps1),
  # so this row reads the source: the check block must be guarded by $isCcv3Repo, and the warning text must say the skip.
  $src = Get-Content -LiteralPath $script -Raw
  Check 'W12 app repo: the combined check block is guarded by isCcv3Repo' ($src -match 'if \(\$isCcv3Repo -and \$combinedMode -ne ''off''\)')

  # W13: a run opened while the land waited for main CI: the sync is held, the run is named, exit 1 (card land-sync-reread).
  $c = New-Case 'w13' -Config $enforce -RunsExit 1; $p = New-Paths 'w13'
  $r = Invoke-Land $c $p @()
  Check 'W13 open run: the reader was asked with --open-runs' ((Read-Text $c.RunsArgs) -match '--open-runs')
  Check 'W13 open run: SYNC NOW pending names the run' ($r.Text -match 'SYNC NOW pending: open runs: stub answer')
  Check 'W13 open run: the sync did not run and the cursor was not written' (-not (Test-Path $c.BashRan) -and -not (Test-Path $p.Cursor))
  Check 'W13 open run: merged (LANDED line) and exit 1' ($r.Text -match 'LANDED #7' -and $r.Code -eq 1)
  Check 'W13 open run: no cursor verdict line is printed' ($r.Text -notmatch 'SYNC CONFIRMED' -and $r.Text -notmatch 'NOT confirmed synced')
  Check 'W13 open run: the reader ran after the main CI wait' ((Read-Text $c.Order) -replace '\s+', ' ' -match '^ ?ci runs ?$')

  # W14: a reader that fails in another way holds the sync too (fail closed).
  $c = New-Case 'w14' -RunsExit 9; $p = New-Paths 'w14'
  $r = Invoke-Land $c $p @()
  Check 'W14 reader failure: the sync did not run and the line says the read failed' (-not (Test-Path $c.BashRan) -and $r.Text -match 'SYNC NOW pending: the open runs could not be read \(exit 9\)' -and $r.Code -eq 1)

  # W16: a reader that exits 0 and prints nothing is not proof that no run is open: the sync is held.
  $c = New-Case 'w16' -RunsExit 0 -RunsText ''; $p = New-Paths 'w16'
  $r = Invoke-Land $c $p @()
  Check 'W16 silent exit 0: the sync did not run, the line says the reader gave no answer, exit 1' (-not (Test-Path $c.BashRan) -and $r.Text -match 'SYNC NOW pending: the open runs reader gave no answer' -and $r.Code -eq 1)

  # W19: exit 0 is not proof that the check ran: a helper reached through a junction loads, does nothing and exits 0. Enforce needs its own PASS or skipped line, as the LAST line.
  foreach ($quiet in @(@('silent', ''), @('other line', 'combined check: WARNING (warn mode, not refused): x'), @('PASS is not the last line', "combined check: PASS (1 check(s))`r`nsomething else"))) {
    $n = 'w19' + ($quiet[0] -replace '\W', ''); $c = New-Case $n -Config $enforce -CombinedText $quiet[1]; $p = New-Paths $n
    $r = Invoke-Land $c $p
    Check "W19 enforce, exit 0, $($quiet[0]): refused, no merge, no lock left" ($r.Code -eq 1 -and -not (Test-Path $c.Merge) -and -not (Test-Path $p.Lock))
    Check "W19 enforce, exit 0, $($quiet[0]): the line says the check gave no answer" ($r.Text -match 'the combined check gave no PASS or skipped line')
  }

  # W20: the skipped line is an answer too.
  $c = New-Case 'w20' -Config $enforce -CombinedText 'combined check: skipped (the PR head is up to date with fork/main 1234567)'; $p = New-Paths 'w20'
  $r = Invoke-Land $c $p
  Check 'W20 enforce, a skipped line: the land succeeds' ($r.Code -eq 0 -and (Test-Path $c.Merge))

  # W21: warn mode and a silent helper: a warning, the land goes on.
  $c = New-Case 'w21' -Config $warn -CombinedText ''; $p = New-Paths 'w21'
  $r = Invoke-Land $c $p
  Check 'W21 warn, silent: a WARNING says so and the land goes on' ($r.Code -eq 0 -and (Test-Path $c.Merge) -and $r.Text -match 'WARNING \(warn mode\): the combined check gave no PASS or skipped line')

  # W21b: a warn-mode finding exits 0 with the helper's own WARNING line: that is an answer, so no second warning may call it silent.
  $c = New-Case 'w21b' -Config $warn -CombinedText 'combined check: WARNING (warn mode, not refused): check "x" failed'; $p = New-Paths 'w21b'
  $r = Invoke-Land $c $p
  Check 'W21b warn, a finding: the land goes on and the answer is not called silent' ($r.Code -eq 0 -and (Test-Path $c.Merge) -and $r.Text -match 'not refused' -and $r.Text -notmatch 'gave no PASS or skipped line')

  # W22: the same rule for the main CI helper: exit 0 without its green line holds the sync in enforce mode.
  foreach ($quiet in @(@('silent', ''), @('other line', 'main CI: not finished on 0123456 after 1200 s (x)'))) {
    $n = 'w22' + ($quiet[0] -replace '\W', ''); $c = New-Case $n -Config $enforce -CiText $quiet[1]; $p = New-Paths $n
    $r = Invoke-Land $c $p @()
    Check "W22 enforce, main CI exit 0, $($quiet[0]): SYNC HELD, the sync did not run, exit 1" ($r.Text -match 'SYNC HELD: the main CI helper gave no green line' -and -not (Test-Path $c.BashRan) -and $r.Code -eq 1)
  }

  # W23: warn mode and a silent main CI helper: a warning, the sync goes on.
  $c = New-Case 'w23' -Config $warn -CiText ''; $p = New-Paths 'w23'
  $r = Invoke-Land $c $p @()
  Check 'W23 warn, main CI silent: a WARNING says so and the sync ran' ($r.Text -match 'WARNING \(warn mode\): the main CI helper gave no green line' -and (Test-Path $c.BashRan) -and $r.Code -eq 0)

  # W15: -NoSync never reads the run store.
  $c = New-Case 'w15' -RunsExit 1; $p = New-Paths 'w15'
  $r = Invoke-Land $c $p
  Check 'W15 -NoSync: the reader never ran and the land exits 0' (-not (Test-Path $c.RunsArgs) -and $r.Code -eq 0)
}
finally {
  $env:PATH = $oldPath
  foreach ($v in 'CCV3_LAND_LOCK', 'CCV3_LAND_LOCK_LOG', 'CCV3_SYNC_CURSOR', 'CLAUDE_CODE_GIT_BASH_PATH') { Remove-Item "Env:\$v" -ErrorAction SilentlyContinue }
  Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}
Write-Host ''
Write-Host "land-pr-combined: $pass passed, $fail failed"
if ($fail) { exit 1 }
