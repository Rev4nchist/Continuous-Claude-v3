<#
.SYNOPSIS
  Daily package-blocklist update. Opens a reviewed pull request from a temporary worktree. Never writes main.

.WHY
  The old scripts/scheduled-blocklist-update.bat ran in the primary checkout and committed onto
  whatever branch was checked out. On 2026-10-09 that put an unrelated commit onto the feature
  branch feat/security-scan. Later the job pushed straight to main with no review, on five of seven
  days in one week: a bad list could open or block installs. This script never touches the primary
  checkout's branch, index or working tree, and pushes only auto/blocklist.

  This file lives in the repo at .claude/scripts/scheduled/. The forward sync installs it at
  ~/.claude/scripts/scheduled/, and the scheduled task runs that copy, so the job is always main's
  version. blocklist-gate.mjs sits beside it. git-safe.ps1 is loaded from the temp worktree.

.WHAT IT DOES
  1. git fetch <Remote> <Branch>, and auto/blocklist when the remote has it.
  2. git worktree add --detach %TEMP%\blocklist-update-<pid> <Remote>/<Branch>
  3. Link the primary checkout's .claude/hooks/node_modules into the worktree (junction).
  4. Advance local <Branch> (reviewed commits only). A fresh read of the checked-out branch decides
     how: exactly <Branch> -> merge --ff-only; anything else -> git fetch <Remote> <Branch>:<Branch>.
  5. Sync ~/.claude from the worktree (SYNC_MAIN_DETACHED=1), then compare ~/.claude/state/sync-cursor
     with local <Branch>. -NoSync waives only this step. Steps 4 and 5 run while the worktree is still
     clean at <Branch>, so a later failure cannot hold them back or put a refused list into ~/.claude.
  6. When auto/blocklist holds commits that <Branch> lacks: every commit that is not a merge must be
     the job's ([HUMAN-COMMIT] stops it) and only the three list files may differ ([GATE]). The job
     continues on that branch and merges <Branch> into it. Otherwise it starts from <Branch>.
  7. Put back what the last overlay holds and the list lacks ([CARRY] lines): the npm feed reads its newest page
     only. Then node scripts/update-blocklist.mjs --apply, then the gate: nothing removed or weakened.
  8. Write the overlay (the entries the guard's own list lacks). A whole-package block of a common
     name that <Branch> does not have is left out and named in the pull request.
  9. npm run build in .claude/hooks, commit the three list files, push auto/blocklist. Never forced.
  10. When the list differs from <Branch>: open a draft pull request, or update a body that does not
     name the head. A pull request closed by hand is opened again: the updater adds the entries again
     from the advisory feed, so a close cannot reject them.
  11. Always: unlink the junction, remove the worktree. Only a worktree this run made: when the path of step 2
     already exists, the job stops and leaves it.

  Exit 0 = success or nothing to do. Exit 1 = a step failed (the log names it). The branch is pushed
  only when the log says Pushed.
  Exit 2 = local main or ~/.claude did not follow the remote (log line [NOT-SYNCED]).
  Exit 3 = auto/blocklist is pushed but has no pull request (log line [PUSHED-NO-PR]).
  PowerShell 5.1 compatible (Task Scheduler runs powershell.exe), ASCII only.
#>
param(
  [string]$RepoPath = '',
  [string]$Remote = 'fork',
  [string]$Branch = 'main',
  # Updater script, relative to the worktree. Tests point this at a stub; production keeps the default.
  [string]$UpdateScript = 'scripts/update-blocklist.mjs',
  # node_modules to link into the worktree. Default: the primary checkout's.
  [string]$NodeModules = '',
  [string]$GitBash = '',
  # File sync-to-active.sh writes the last synced commit to. Tests point this into %TEMP%.
  [string]$SyncCursor = '',
  # Waives only the ~/.claude sync and its cursor check. A failed local update still returns 2.
  [switch]$NoSync,
  # Tests point the four below at a stub and at %TEMP%.
  [string]$GhCommand = 'gh',
  # owner/name. Default: read from the URL of <Remote>. Not named -Repo: that is a short form of -RepoPath.
  [string]$GhRepo = '',
  [string]$OverlayPath = '',
  # A JSON array of common names. Default: the popular lists of the guard's typosquat check.
  [string]$ProtectedNamesFile = '',
  # The list the guard reads. The overlay holds what this file lacks.
  [string]$GuardListPath = ''
)

# Continue, not Stop: in Windows PowerShell 5.1 a native command's stderr becomes a terminating
# error under Stop when redirected. Every native call below checks $LASTEXITCODE instead.
$ErrorActionPreference = 'Continue'
. (Join-Path $PSScriptRoot 'profile-paths.ps1')
$paths = Get-Ccv3Paths
if (-not $RepoPath) { $RepoPath = $paths.RepoRoot }
if (-not $GitBash) { $GitBash = $paths.GitBash }
if (-not $NodeModules) { $NodeModules = Join-Path $RepoPath '.claude\hooks\node_modules' }
if (-not $SyncCursor) { $SyncCursor = Join-Path $HOME '.claude\state\sync-cursor' }
# The guard reads CCV3_BLOCKLIST_OVERLAY first, so the job writes that file too.
if (-not $OverlayPath) { $OverlayPath = $env:CCV3_BLOCKLIST_OVERLAY }
if (-not $OverlayPath) { $OverlayPath = Join-Path $HOME '.claude\state\blocklist\overlay.json' }
if (-not $ProtectedNamesFile) { $ProtectedNamesFile = '-' }
if (-not $GuardListPath) { $GuardListPath = Join-Path $HOME '.claude\hooks\dist\malicious-packages.json' }
# Use the personal gh account when its own config folder exists, as the old .bat did: a GH_CONFIG_DIR
# inherited from the task's environment must not switch the account update-blocklist.mjs uses.
# When the folder is absent (a machine with one gh login), clear any inherited value so gh falls back
# to its default config instead of pointing at a missing folder.
$ghPersonal = Join-Path $env:USERPROFILE '.config\gh-personal'
if (Test-Path -LiteralPath $ghPersonal -PathType Container) { $env:GH_CONFIG_DIR = $ghPersonal }
else { Remove-Item Env:\GH_CONFIG_DIR -ErrorAction SilentlyContinue }

$wtLeaf = 'blocklist-update-' + $PID
$wt = Join-Path ([System.IO.Path]::GetTempPath()) $wtLeaf
# True only while $wt is a worktree this run made. The cleanup removes nothing else: a reused pid can name a worktree
# that someone keeps.
$script:wtOwned = $false
$wtNodeModules = Join-Path $wt '.claude\hooks\node_modules'
# From the temp worktree of <Branch>, not from $PSScriptRoot: the job must not depend on which
# branch the primary checkout has.
$gitSafe = Join-Path $wt 'scripts\git-safe.ps1'
$msgFile = Join-Path ([System.IO.Path]::GetTempPath()) ('blocklist-update-msg-' + $PID + '.txt')
$statsFile = Join-Path ([System.IO.Path]::GetTempPath()) ('blocklist-update-stats-' + $PID + '.json')
$bodyFile = Join-Path ([System.IO.Path]::GetTempPath()) ('blocklist-update-body-' + $PID + '.md')
$startFile = Join-Path ([System.IO.Path]::GetTempPath()) ('blocklist-update-start-' + $PID + '.json')
# A copy taken before the sync: the sync can replace the helper beside this script, and this run has the old arguments.
$gate = Join-Path ([System.IO.Path]::GetTempPath()) ('blocklist-update-gate-' + $PID + '.mjs')
$prBranch = 'auto/blocklist'
$subject = 'chore(security): daily blocklist update [automated]'
$mergeSubject = 'chore(security): merge main into the blocklist branch [automated]'
$listFiles = @('.claude/hooks/dist/.build-inputs.json', '.claude/hooks/dist/malicious-packages.json', '.claude/hooks/src/shared/malicious-packages.json')

function Log([string]$msg) { Write-Host ('[' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '] ' + $msg) }
function GitPrimary { & git -C $RepoPath @args 2>&1 | ForEach-Object { "$_" } }
function Run-Gate { & node $gate @args | Out-Host; return $LASTEXITCODE }

# Put the temp worktree where today's run starts. Returns @{ merging; tip } or $null on a refusal.
function Set-StartPoint([string]$main) {
  $start = @{ merging = $false; tip = '' }
  $found = @(& git ls-remote --heads $Remote "refs/heads/$prBranch")
  if ($LASTEXITCODE -ne 0) { Log "[ERROR] git ls-remote $Remote failed"; return $null }
  if (-not $found) { return $start }
  GitPrimary fetch $Remote "+refs/heads/${prBranch}:refs/remotes/$Remote/$prBranch" | ForEach-Object { Log "  $_" }
  if ($LASTEXITCODE -ne 0) { Log "[ERROR] git fetch $Remote $prBranch failed"; return $null }
  $tip = "$(& git rev-parse "refs/remotes/$Remote/$prBranch")".Trim()
  $ahead = @(& git log --format=%s "$main..$tip")
  # Landed: nothing on the branch that main lacks, so this run starts from main (a fast-forward of the branch).
  if (-not $ahead) { $start.tip = $tip; return $start }
  # A merge commit ("Update branch" on the web) is not an edit: the file list and the gate still judge it.
  $other = @(& git log --no-merges --format=%s "$main..$tip" | Where-Object { $_ -cne $subject -and $_ -cne $mergeSubject })
  if ($other) { Log "[HUMAN-COMMIT] $prBranch holds commits the job did not make: $($other -join '; '). Nothing was pushed."; return $null }
  $extra = @(& git diff --name-only "$main...$tip" | Where-Object { $listFiles -notcontains $_ })
  if ($extra) { Log "[GATE] $prBranch changes files the job does not own: $($extra -join ', ')"; return $null }
  & git checkout --quiet --detach $tip 2>&1 | ForEach-Object { Log "  $_" }
  if ($LASTEXITCODE -ne 0) { Log "[ERROR] could not check out $prBranch"; return $null }
  $start.tip = $tip
  & git merge-base --is-ancestor $main $tip
  if ($LASTEXITCODE -eq 0) { return $start }
  Log "Merging $Branch into $prBranch..."
  $base = "$(& git merge-base $main $tip)".Trim()
  # A conflict is expected in the list files: the merge step below writes them again.
  & git merge --no-ff --no-commit $main 2>&1 | ForEach-Object { Log "  $_" }
  & git rev-parse --quiet --verify MERGE_HEAD | Out-Null
  if ($LASTEXITCODE -ne 0) { Log "[ERROR] the merge of $Branch did not start"; return $null }
  if ((Run-Gate merge $wt $base $tip $main) -ne 0) { return $null }
  $start.merging = $true
  return $start
}

# Update, gate, write the overlay, build, commit and push. Returns @{ rc; ahead; head }.
function Update-Branch([string]$main) {
  $result = @{ rc = 1; ahead = $false; head = '' }
  $at = Set-StartPoint $main
  if ($null -eq $at) { return $result }

  # Before the copy, so the gate also protects a carried entry from the updater.
  if ((Run-Gate carry $wt $OverlayPath $main) -ne 0) { return $result }
  Copy-Item -LiteralPath (Join-Path $wt '.claude\hooks\src\shared\malicious-packages.json') -Destination $startFile -ErrorAction SilentlyContinue
  if (-not (Test-Path -LiteralPath $startFile)) { Log '[ERROR] cannot copy the list before the update'; return $result }
  Log 'Fetching advisories from GitHub...'
  & node $UpdateScript --apply | Out-Host
  $updaterRc = $LASTEXITCODE
  # Before the build, and after a failed updater too (an incomplete fetch writes what it got, then exits 1): the
  # guard gets the new entries even when the fetch, the build or the push fails.
  if ((Run-Gate check $wt $main $startFile $OverlayPath $ProtectedNamesFile $statsFile $GuardListPath) -ne 0) { return $result }
  if ($updaterRc -ne 0) { Log '[ERROR] Blocklist update failed. The overlay holds what it wrote. Nothing was pushed.'; return $result }

  Log 'Rebuilding hooks...'
  Push-Location (Join-Path $wt '.claude\hooks')
  try { & npm.cmd run build | Out-Host; $buildRc = $LASTEXITCODE } finally { Pop-Location }
  if ($buildRc -ne 0) { Log '[ERROR] Hook build failed'; return $result }
  if ((Run-Gate dist $wt) -ne 0) { return $result }

  # A failed add (an index.lock, say) would leave nothing staged and read as "no changes": check it.
  # The guard reads dist/malicious-packages.json at run time; the build manifest hashes the source list.
  $addOut = & git add -- $listFiles 2>&1
  if ($LASTEXITCODE -ne 0) { Log "[ERROR] git add failed: $addOut"; return $result }
  & git diff --cached --quiet
  $staged = $LASTEXITCODE -ne 0
  if ($staged -or $at.merging) {
    $message = if ($at.merging) { $mergeSubject } else { $subject }
    Set-Content -Path $msgFile -Value $message -Encoding ASCII
    & $gitSafe -C $wt commit -F $msgFile | ForEach-Object { Log "  $_" }
    if ($LASTEXITCODE -ne 0) { Log '[ERROR] Blocklist commit failed'; return $result }
  } else {
    Log 'No new blocklist changes to commit'
  }

  $head = "$(& git rev-parse HEAD)".Trim()
  $result.head = $head
  # The list, not the commit count: after a squash land the old commits still count as ahead.
  & git diff --quiet $main $head -- '.claude/hooks/src/shared/malicious-packages.json'
  if ($LASTEXITCODE -gt 1) { Log "[ERROR] cannot compare the list with $Branch"; return $result }
  $result.ahead = $LASTEXITCODE -eq 1
  if ($result.ahead -and $head -ne $at.tip) {
    # HEAD:refs/heads/<name> names the target explicitly. Never forced.
    & $gitSafe -C $wt push $Remote "HEAD:refs/heads/$prBranch" | ForEach-Object { Log "  $_" }
    if ($LASTEXITCODE -ne 0) { Log "[ERROR] push to $Remote/$prBranch failed; the next run retries"; return $result }
    Log "Pushed $($head.Substring(0,7)) to $Remote/$prBranch"
  }
  if ((Run-Gate body $statsFile $main $head $bodyFile) -ne 0) { return $result }
  $result.rc = 0
  return $result
}

# One open draft PR for auto/blocklist. Returns $true when it exists and its body is current.
function Publish-Request([string]$head) {
  $repo = $GhRepo
  if (-not $repo) {
    $url = "$(& git -C $RepoPath remote get-url $Remote)".Trim()
    if ($url -match 'github\.com[:/]([^/]+/[^/]+?)(\.git)?$') { $repo = $Matches[1] }
    else { Log "[ERROR] cannot read owner/name from the URL of $Remote"; return $false }
  }
  $owner = $repo.Split('/')[0]
  $listArgs = @('api', "repos/$repo/pulls", '-X', 'GET', '-f', 'state=open', '-f', "head=${owner}:$prBranch", '-f', "base=$Branch")
  $found = & $GhCommand @listArgs
  if ($LASTEXITCODE -ne 0) { Log '[ERROR] gh could not list the pull requests'; return $false }
  try { $open = @(("$found" | ConvertFrom-Json -ErrorAction Stop) | Where-Object { $_ }) }
  catch { Log '[ERROR] gh did not answer with JSON'; return $false }
  if (-not $open) {
    $createArgs = @('api', "repos/$repo/pulls", '-X', 'POST', '-f', "title=$subject", '-f', "head=$prBranch", '-f', "base=$Branch", '-F', 'draft=true', '-F', "body=@$bodyFile")
    & $GhCommand @createArgs | Out-Null
    if ($LASTEXITCODE -ne 0) { Log '[ERROR] gh could not create the pull request'; return $false }
    Log 'Opened a draft pull request'
  } elseif ("$($open[0].body)" -notlike "*@ $head*") {
    # Compared with the head, so a failed update is retried by a run that pushes nothing.
    $patchArgs = @('api', "repos/$repo/pulls/$($open[0].number)", '-X', 'PATCH', '-F', "body=@$bodyFile")
    & $GhCommand @patchArgs | Out-Null
    if ($LASTEXITCODE -ne 0) { Log '[ERROR] gh could not update the pull request'; return $false }
    Log "Updated pull request $($open[0].number)"
  }
  return $true
}

# The temp worktree at <Remote>/<Branch> with the node_modules junction. Returns $true when both exist.
function New-TempWorktree([string]$main) {
  if (Test-Path -LiteralPath $wt) { Log "[ERROR] $wt already exists and this run did not make it. Nothing there was touched."; return $false }
  GitPrimary worktree add --quiet --detach $wt $main | ForEach-Object { Log "  $_" }
  if ($LASTEXITCODE -ne 0) { Log "[ERROR] could not create the temp worktree $wt"; return $false }
  $script:wtOwned = $true
  New-Item -ItemType Junction -Path $wtNodeModules -Target $NodeModules | Out-Null
  if (-not (Test-Path $wtNodeModules)) { Log "[ERROR] could not link node_modules"; return $false }
  return $true
}

# Advance local <Branch> to <Remote>/<Branch>. Decided from a fresh read of the checked-out branch,
# taken immediately before acting: the primary checkout can change at any time. Returns $true when
# local <Branch> followed.
function Update-LocalBranch {
  $now = "$(& git -C $RepoPath symbolic-ref --quiet --short HEAD 2>$null)".Trim()
  if ($now -eq $Branch) {
    Log "Primary checkout is on '$Branch': fast-forwarding it."
    GitPrimary merge --ff-only "refs/remotes/$Remote/$Branch" | ForEach-Object { Log "  $_" }
  } else {
    if (-not $now) { $now = '(detached)' }
    Log "Primary checkout is on '$now': updating the '$Branch' ref only. Its branch, index and working tree are not touched."
    GitPrimary fetch $Remote "${Branch}:${Branch}" | ForEach-Object { Log "  $_" }
  }
  if ($LASTEXITCODE -ne 0) {
    Log "[WARN] local $Branch did not fast-forward; it is behind $Remote/$Branch. Run: git pull --ff-only on $Branch"
    return $false
  }
  return $true
}

# Run sync-to-active.sh from the temp worktree, then confirm with the cursor. Exit 0 from the
# script is not proof: it exits 0 when it skips (local main moved past the worktree) or when it
# finds the sync lock held. The proof is ~/.claude/state/sync-cursor equal to local <Branch>.
function Sync-Active {
  Log 'Syncing to active directory...'
  Push-Location $wt
  try {
    # sync-to-active.sh only syncs from main. A detached HEAD exactly at local main is accepted
    # with SYNC_MAIN_DETACHED=1 (same as land-pr.ps1).
    $env:SYNC_MAIN_DETACHED = '1'
    & $GitBash scripts/sync-to-active.sh --changed | ForEach-Object { Log "  $_" }
    if ($LASTEXITCODE -ne 0) {
      Log "[WARN] sync exited $LASTEXITCODE; run scripts/sync-to-active.sh --changed from $Branch by hand"
      return $false
    }
  }
  finally { Remove-Item Env:\SYNC_MAIN_DETACHED -ErrorAction SilentlyContinue; Pop-Location }
  $cursor = if (Test-Path -LiteralPath $SyncCursor) { "$(Get-Content -LiteralPath $SyncCursor -Raw)".Trim() } else { '' }
  $head = "$(& git -C $RepoPath rev-parse "refs/heads/$Branch" 2>$null)".Trim()
  if ($cursor -and $cursor -eq $head) { return $true }
  Log "[WARN] sync exited 0 but the cursor is '$cursor' and local $Branch is '$head'. The sync skipped, or another push landed meanwhile."
  return $false
}

function Invoke-Body {
  Log "Starting blocklist update. Primary checkout: $RepoPath"

  if (-not (Test-Path (Join-Path $NodeModules 'esbuild'))) {
    Log "[ERROR] node_modules not found at $NodeModules (the hook build needs esbuild)"
    return 1
  }

  Log "Fetching $Remote/$Branch..."
  GitPrimary fetch $Remote $Branch | ForEach-Object { Log "  $_" }
  if ($LASTEXITCODE -ne 0) { Log "[ERROR] git fetch $Remote $Branch failed"; return 1 }

  Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'blocklist-gate.mjs') -Destination $gate -ErrorAction SilentlyContinue
  if (-not (Test-Path -LiteralPath $gate)) { Log '[ERROR] cannot copy blocklist-gate.mjs'; return 1 }

  GitPrimary worktree prune | Out-Null
  $main = "$(& git -C $RepoPath rev-parse "refs/remotes/$Remote/$Branch")".Trim()
  if (-not (New-TempWorktree $main)) { return 1 }
  Log "Temp worktree $wt at $Remote/$Branch ($($main.Substring(0,7)))"

  Push-Location $wt
  try {
    # First, while the worktree is clean at <Branch>: it follows the reviewed commits on the remote, and
    # the overlay is then computed against the list the guard has after this sync.
    $followed = @(Update-LocalBranch)[-1]
    $synced = $followed
    if ($followed) {
      if ($NoSync) { Log 'Sync skipped (-NoSync)' }
      else { $synced = @(Sync-Active)[-1] }
    } else {
      Log "Sync skipped: local $Branch is not at $Remote/$Branch"
    }

    # The sync can write into the worktree it runs from (the agent .json files), and a checkout then refuses.
    if (@(& git status --porcelain)) {
      Log '[WARN] the sync left changes in the temp worktree: making it again'
      Pop-Location
      Remove-TempWorktree
      $made = New-TempWorktree $main
      Push-Location $(if ($made) { $wt } else { $RepoPath })
      if (-not $made) {
        if (-not $synced) { Log '[NOT-SYNCED] local main or ~/.claude is behind the remote' }
        return 1
      }
    }

    $result = @(Update-Branch $main)[-1]
    $published = $true
    if ($result.rc -eq 0 -and $result.ahead) { $published = @(Publish-Request $result.head)[-1] }
  }
  finally { Pop-Location }

  if (-not $synced) { Log '[NOT-SYNCED] local main or ~/.claude is behind the remote' }
  if ($result.rc -ne 0) { return 1 }
  if (-not $published) { Log "[PUSHED-NO-PR] $prBranch is pushed with no current pull request; the next run retries"; return 3 }
  # Exit 2 keeps the gap visible in Task Scheduler's Last Result: local main or ~/.claude did not follow.
  if (-not $synced) { return 2 }
  Log 'Blocklist update complete'
  return 0
}

function Remove-TempWorktree {
  foreach ($file in @($msgFile, $statsFile, $bodyFile, $startFile)) {
    if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue }
  }
  if (-not $script:wtOwned -or -not (Test-Path -LiteralPath $wt)) { GitPrimary worktree prune | Out-Null; return }
  # Unlink the junction FIRST. Directory.Delete without recurse removes only the link; a recursive
  # delete (or git worktree remove) through a live junction would empty the real node_modules.
  if (Test-Path -LiteralPath $wtNodeModules) {
    try { [System.IO.Directory]::Delete($wtNodeModules, $false) } catch { }
    if (Test-Path -LiteralPath $wtNodeModules) {
      Log "[WARN] could not unlink $wtNodeModules; leaving $wt in place. Remove the link, then: git -C $RepoPath worktree remove --force $wt"
      return
    }
  }
  GitPrimary worktree remove --force $wt | Out-Null
  if (Test-Path -LiteralPath $wt) {
    # git can drop the registration and leave the directory. Delete it only when git no longer
    # lists it and it is provably our own temp directory.
    $listed = @(git -C $RepoPath worktree list --porcelain | Where-Object { $_ -like 'worktree *' } |
      ForEach-Object { Split-Path $_.Substring(9) -Leaf }) -contains $wtLeaf
    $full = [System.IO.Path]::GetFullPath($wt)
    $tmpRoot = [System.IO.Path]::GetFullPath([System.IO.Path]::GetTempPath())
    $ownsIt = $full.StartsWith($tmpRoot, [StringComparison]::OrdinalIgnoreCase) -and (Split-Path $full -Leaf).StartsWith('blocklist-update-')
    if (-not $listed -and $ownsIt) { Remove-Item -LiteralPath $full -Recurse -Force -ErrorAction SilentlyContinue }
  }
  if (Test-Path -LiteralPath $wt) { Log "[WARN] could not remove temp worktree $wt" } else { $script:wtOwned = $false; Log 'Temp worktree removed' }
  GitPrimary worktree prune | Out-Null
}

$rc = 1
try { $rc = @(Invoke-Body)[-1] }
catch { Log "[ERROR] $($_.Exception.Message)"; $rc = 1 }
finally {
  Remove-TempWorktree
  if (Test-Path -LiteralPath $gate) { Remove-Item -LiteralPath $gate -Force -ErrorAction SilentlyContinue }
}
exit $rc
