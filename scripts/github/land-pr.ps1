<#
.SYNOPSIS
  Land a PR Dave has approved: merge it, advance main, sync ~/.claude, clean up. One command.

.DESCRIPTION
  Dave walked the same 4-6 steps by hand for every PR ("merge #40", "advance main and clean up",
  "merge 43 and 44") - Opus 5.5 eval, P35. RUN THIS ONLY AFTER DAVE SAYS MERGE: the merge itself
  is his decision; this script only does the mechanics the same way every time.

  1. Ready check: scripts/github/review-status.mjs must report READY for the PR's CURRENT head
     (Greptile reviewed that exact commit, confidence >= 4, 0 unresolved threads, checks green,
     mergeable clean).
     -IgnoreReview skips this; say why in the PR when you use it. It needs -WaiverReason '<why>' (one line, trimmed): with no
     reason it refuses before any merge call. The reason is the "waiver" field of the land ledger. It skips the review wait only: a red CI check on the head
     (a check run that ended failure, timed_out, startup_failure or action_required, or a commit status failure or error;
     not the Greptile or CodeRabbit review results) still refuses, and so does a failed or cut-off read of the checks. Nothing is merged.
  1b. Pre-merge re-check (Gate C, scripts/github/land-recheck.mjs): right before the merge, re-read the
     PR and refuse (nothing merged) when the head changed, a CodeRabbit review or summary-comment edit
     is newer than the READY check, an "@coderabbitai review" request has no review after it, or the
     CodeRabbit commit status on the head is pending. A read error refuses. -IgnoreReview skips it too.
  1c. None-pick check (scripts/github/land-none-check.mjs): a review:none PR at band HIGH or CRITICAL lands only when
     Dave's own pick (his dialog or composer, not the bridge or auto-confirm) is on record for this exact head. A missing,
     stale or foreign record refuses (nothing merged). The provenance line goes into the LANDED summary. With
     -IgnoreReview the check still runs as a warning only: it prints the line or a WARNING, and the merge goes on.
  1c2. Land tap (scripts/github/land-decision.mjs): when decisions.enforce is true in <RepoPath>/review-router.config.json or in the config of the checkout this script runs from (the stricter wins), Dave's
     "Land now" or "Land when READY" answer (AskUserQuestion, ship-ask.mjs land --pr N --json) must be on record for this PR at this exact head.
     Nothing else lands it. It runs before the READY check, in both branches, under -IgnoreReview too. The tap is used up AFTER the merge
     succeeds. With the flag false or missing, it prints a WARNING line and does not block.
  1d. Migration gate (scripts/github/migration-gate.mjs): when the PR adds a drizzle migration, the live database
     (agentic_os.__migrations) must already have it applied. A database that is behind, or cannot be read, refuses
     (nothing merged). A PR without a new migration never needs the database. Runs under -IgnoreReview too: there is no bypass.
  2. Merge through the REST API with sha=<head>: GitHub refuses the merge if the head moved after
     the check, so nothing unreviewed can land between check and merge (review note P35).
  3. fetch fork --prune; fast-forward local main (never a reset; refuses if main diverged).
  4. Sync ~/.claude from main (scripts/sync-to-active.sh --changed, via Git Bash). It always syncs
     from a temporary detached worktree of main and removes it afterwards. The primary checkout is
     never used or switched: another session can switch it mid-sync. Right before the sync it reads the open runs again
     (land-wrap.mjs --open-runs): an open run, or a read that fails, holds the sync and prints SYNC NOW pending (exit 1).
  5. Clean up: copy the worktree's gitignored .claude/cache/e2e/ to <repo>\.claudedocs\e2e-pr<N>
     (a differing file already there is never overwritten), then remove the PR's worktree (clean
     worktrees only; kept when the copy fails or conflicts; every junction and symlink in it is
     unlinked first, and a link that cannot be unlinked keeps the worktree). Before the unlink it
     probes that nothing holds the folder (lock, rename away and back; $env:CCV3_LAND_HELD_RETRY_SEC,
     60): a held folder or a failed remove is kept, and either a reaper marker is written
     ($env:CCV3_REAPER_STATE) or the by-hand command is printed. Then
     delete the local branch with -d (merged-only), delete the remote branch on fork. When the primary
  checkout is on the PR branch, it keeps the primary AND the remote branch, and prints what to do.
  Every step is idempotent: re-running after a partial failure picks up where it stopped.
  -CleanupOnly skips steps 1-2 for a PR that is already merged.

  App repos (-Repo other than CCv3): the remote and the required CI jobs come from the repo's contract, appRepos["owner/name"]
  in review-router.config.json on main of the clone that holds this script. No valid contract refuses before any gh call.
  -Remote may be left out; a -Remote that differs from the contract refuses. git-safe.ps1 is the one beside this script's checkout.

  One lander at a time: the ready check, the pre-merge re-check, the none-pick check and the migration gate run
  OUTSIDE the lock (the ready check is slow). The script takes a lock file ($env:CCV3_LAND_LOCK, else
  ~/.claude/state/land.lock) just before the merge call and holds it through the fetch, the fast-forward of main,
  the sync and the sync-cursor check. A `finally` releases it right after the cursor check, on every exit path (also
  STOPPED, an error and Ctrl-C). Cleanup (step 5) runs after the release and only ever warns.
  A second run prints "STOPPED: another land is in progress" and exits 1 before it merges anything. A lock written on
  this host is stale when its pid is gone (dead-pid) or the pid's process started after the lock's `started` (pid-reused);
  a live holder keeps its lock at any age, and an unreadable start time counts as held. A lock from another host is stale
  after 30 minutes ($env:CCV3_LAND_LOCK_STALE_MIN overrides, in minutes). An unreadable or empty lock is stale after 2
  minutes by file time. A takeover prints one line and appends it to ~/.claude/logs/land-lock.log
  ($env:CCV3_LAND_LOCK_LOG overrides). The script deletes only a lock it created.
  Both fetches in the held section retry up to 3 times, 2 seconds apart.
  After the sync (not with -NoSync) it compares ~/.claude/state/sync-cursor ($env:CCV3_SYNC_CURSOR overrides)
  with main. The lock is released first. It prints "SYNC CONFIRMED" or "NOT confirmed synced" after the LANDED
  line, and exits 1 when not confirmed: the merge has already happened by then.
  Land-outcomes ledger: after a merge THIS run made (never on the already-merged path, never with -CleanupOnly), right after the
  tap is used up and still inside the lock, the script appends one JSON line to ~/.claude/state/land-outcomes.jsonl
  ($env:CCV3_LAND_LEDGER overrides). A set lock variable moves the ledger beside the lock: with $env:CCV3_LAND_LOCK set and no
  ledger variable, the file is land-outcomes.jsonl in the lock's folder, so a test with a temp lock never writes the real ledger.
  A failure only warns (one WARNING line) and never changes the land. band is null in this version: readers compute the risk band.
  "engine" in reviewers means only that an engine record exists for this head, not that the run counted. reviewers can be
  ["none","engine"]: no bot was required and an engine record exists. "coderabbit" means a finished CodeRabbit review on the PR,
  not one proven for this head. mergeCall is "ok" (the merge call succeeded), "failed-but-merged" (the call failed, and a second read
  shows the checked head merged at a merged_at no earlier than 120 s before the call), or "merged-elsewhere" (the call failed and the
  merge cannot be tied to this run: another head, or a merged_at that is older, missing or unreadable; mergeSha is then null).
  Readers count only "ok" and "failed-but-merged" as lands made by the land step, and skip "merged-elsewhere".
  reviewers is built only when the ready-check JSON holds routing.required as an array; otherwise it is "not read" (null).
  A CCV3_LAND_LEDGER set in the caller's shell also reaches the five older land tests (they set only the lock variable), so
  clear it before running the land tests.
  The engine-record slug and folder copy branchSlug, stateRoot and checkHead in scripts/github/local-review/record.mjs (lines 19-36).
  A reader opens the ledger with write-share (FileShare.ReadWrite), so the next land can still append, and treats a line as
  evidence only, never as an approval.
  -TestFailUnlink and -TestSwitchPrimary are TEST-ONLY switches (land-pr-worktree-links.test.ps1).
  Never use them in a real land. They replace the old LAND_PR_TEST_* env vars, which are no longer read.

.EXAMPLE
  pwsh -File scripts/github/land-pr.ps1 -Pr 45
  pwsh -File scripts/github/land-pr.ps1 -Pr 45 -Method squash
#>
#Requires -Version 7
[CmdletBinding(PositionalBinding = $false)]
param(
  [Parameter(Mandatory)][int]$Pr,
  [string]$Repo = 'Rev4nchist/Continuous-Claude-v3',
  [string]$RepoPath = (Join-Path $env:USERPROFILE 'continuous-claude'),
  [ValidateSet('merge', 'squash', 'rebase')][string]$Method = 'merge',
  [string]$Remote = 'fork',
  [switch]$IgnoreReview,
  [string]$WaiverReason = '',
  [switch]$CleanupOnly,
  [switch]$NoSync,
  [switch]$TestFailUnlink,      # TEST-ONLY: every worktree unlink fails, so a test reaches the "link not removed" branch
  [switch]$TestSwitchPrimary    # TEST-ONLY: switch the primary checkout to the PR branch after the worktree step
)
$ErrorActionPreference = 'Stop'
# CCV3_DECISIONS_FILE moves the decision store (a test seam of lib/decisions.mjs). A caller must not point the land check at a fake store: drop it before any node call.
Remove-Item -LiteralPath Env:\CCV3_DECISIONS_FILE -ErrorAction SilentlyContinue
# decisions.mjs falls back to os.homedir() for the store, and node reads USERPROFILE and HOME for that. A caller must not move the store with them.
# Invoke-LandDecision sets both from the OS profile folder (not from the environment) around its node call only, then restores the caller's values.
# Git reads the same variables to find its config, so they must stay the caller's for every other call in this script.
$osProfile = [Environment]::GetFolderPath('UserProfile')
function Invoke-LandDecision([string[]]$DecisionArgs) {
  $savedProfile = $env:USERPROFILE; $savedHome = $env:HOME
  try {
    $env:USERPROFILE = $osProfile
    $env:HOME = $osProfile
    $out = node (Join-Path $PSScriptRoot 'land-decision.mjs') @DecisionArgs
    $code = $LASTEXITCODE
  } finally {
    if ($null -eq $savedProfile) { Remove-Item -LiteralPath Env:\USERPROFILE -ErrorAction SilentlyContinue } else { $env:USERPROFILE = $savedProfile }
    if ($null -eq $savedHome) { Remove-Item -LiteralPath Env:\HOME -ErrorAction SilentlyContinue } else { $env:HOME = $savedHome }
  }
  [pscustomobject]@{ Out = $out; Code = $code }
}
# gh-personal routes the Rev4nchist account on machines with two GitHub logins
# (docs/github/auth-routing.md). Where it does not exist, gh's own default login is the account.
$ghPersonal = Join-Path $HOME '.config\gh-personal'
if (-not $env:GH_CONFIG_DIR -and (Test-Path $ghPersonal)) { $env:GH_CONFIG_DIR = $ghPersonal }
# git-safe.ps1 is the one of the checkout this script runs from: an app clone has no copy.
$gitSafe = Join-Path $PSScriptRoot '..\git-safe.ps1'
$done = [System.Collections.Generic.List[string]]::new()
function Step($msg) { Write-Host "-> $msg" }
# The one line land-none-check.mjs prints (the provenance line, or a WARNING under -IgnoreReview) goes into the LANDED summary.
# Add-NoneLine returns $true when it found that line. Show-NoneOutput prints the output; a WARNING line is red.
function Add-NoneLine($out) {
  $line = @($out | ForEach-Object { "$_" } | Where-Object { $_ -match '^(Dave chose none at|WARNING:)' }) | Select-Object -First 1
  if ($line) { $done.Add($line) }
  return [bool]$line
}
function Show-NoneOutput($out) {
  foreach ($l in @($out | Where-Object { $null -ne $_ })) {
    if ("$l" -match '^WARNING:') { Write-Host "$l" -ForegroundColor Red } else { Write-Host "$l" }
  }
}
function Fail($msg) { Write-Host "STOPPED: $msg" -ForegroundColor Red; if ($done.Count) { Write-Host "Done before stopping: $($done -join '; ')" }; exit 1 }
# Repo guards (lane app-pr-ready-land, PR 2). -Repo picks the GitHub repo, -RepoPath the clone every git step runs in: they must name one repo.
# The CCv3 defaults stay as they were. Another repo needs an explicit -RepoPath, and the raw `remote.<Remote>.url` of that clone must name -Repo
# (owner and name, any case; https, ssh:// and git@ forms). A url that names another repo refuses on both sides. A url that cannot be read as
# owner/name refuses for another repo and passes for CCv3 (the CCv3 test fixtures use local folders). Nothing is merged on a refusal.
$ccv3RepoName = 'Rev4nchist/Continuous-Claude-v3'
$isCcv3Repo = ($Repo -eq $ccv3RepoName)
# The none-pick check reads the band code of THIS (CCv3) checkout against its own base. For a CCv3 PR that is -Remote and the PR base. For an app PR -Remote
# names the app clone's remote, which the CCv3 checkout does not have, and the PR base is the app's: use the CCv3 remote fork and the branch main (R5 of PR 1).
$noneBaseArgs = if ($isCcv3Repo) { @('--remote', $Remote) } else { @('--remote', 'fork', '--band-base', 'main') }
function Get-RemoteRepoName([string]$Url) {
  if ($Url -match '^(?:https?://(?:[^@/\s]+@)?github\.com/|ssh://git@github\.com/|git@github\.com:)([^/\s]+)/([^/\s]+?)(?:\.git)?/?$') { return "$($Matches[1])/$($Matches[2])".ToLowerInvariant() }
  return $null
}
if (-not $isCcv3Repo -and -not $PSBoundParameters.ContainsKey('RepoPath')) {
  Fail "-Repo $Repo is not the CCv3 repo, so it needs an explicit -RepoPath (the clone of $Repo). The default path is the CCv3 clone. Nothing was merged."
}
# An app repo takes its remote and its required CI jobs from its contract: appRepos in review-router.config.json on main of the CCv3 clone that
# holds this script (review-status.mjs appContractFromMain), never from the PR or the app clone. No valid contract: nothing runs.
function Get-AppContract {
  $stop = "no app contract for ${Repo}"
  $mod = ([Uri](Join-Path $PSScriptRoot 'review-status.mjs')).AbsoluteUri
  $out = 'import(process.argv.at(-3)).then(m => console.log(JSON.stringify(m.appContractFromMain(process.argv.at(-2), process.argv.at(-1)))), e => { console.error(e.message); process.exit(1) })' | node --input-type=module - $mod $Repo $PSScriptRoot 2>$null
  if ($LASTEXITCODE) { Fail "$stop (review-status.mjs could not read it). Nothing was merged." }
  try { $read = $out | Out-String | ConvertFrom-Json -ErrorAction Stop } catch { Fail "$stop (the read is not JSON). Nothing was merged." }
  if (-not $read.contract) { Fail "$stop ($($read.problem)). Add its appRepos entry to review-router.config.json on CCv3 main, with Dave's tap. Nothing was merged." }
  return $read.contract
}
$appContract = $null
if (-not $isCcv3Repo) {
  $appContract = Get-AppContract
  if ($PSBoundParameters.ContainsKey('Remote') -and $Remote -cne $appContract.remote) { Fail "-Remote '$Remote' differs from the contract remote '$($appContract.remote)' of $Repo. Nothing was merged." }
  $Remote = $appContract.remote
}
$remoteUrl = "$(git -C $RepoPath config --get "remote.$Remote.url" 2>$null)".Trim()
$remoteRepoName = Get-RemoteRepoName $remoteUrl
if ($remoteRepoName -and $remoteRepoName -ne $Repo.ToLowerInvariant()) {
  Fail "-RepoPath '$RepoPath' does not name ${Repo}: its remote '$Remote' is $remoteUrl. Pass the clone of $Repo. Nothing was merged."
}
if (-not $remoteRepoName -and -not $isCcv3Repo) {
  Fail "-RepoPath '$RepoPath': the remote '$Remote' url ('$remoteUrl') cannot be read as owner/name, so it cannot be tied to $Repo. Nothing was merged."
}
# The ~/.claude sync belongs to the CCv3 harness. An app repo never runs it.
$syncWanted = (-not $NoSync) -and $isCcv3Repo

# `git worktree remove` follows a junction or symlink inside the worktree and deletes the TARGET's
# contents. On 2026-11-01 a gitignored node_modules junction (the worktree looked clean) to the
# primary checkout's node_modules emptied it. Unlink every link first. Self-contained: it uses no
# script-level variable and never throws. The walk never descends into a link, so a link inside a
# link target is not touched. Only the link goes: DirectoryInfo.Delete() on a junction or directory
# symlink calls RemoveDirectory, which leaves the target alone; a file symlink is deleted as a file.
#   -SkipPaths  full paths of links to leave alone: TRACKED symlinks. Git removes a tracked symlink as
#               a file and never follows it; unlinking it here would leave git a tracked deletion,
#               and `git worktree remove` would then refuse.
#   -Delete     the unlink, called with the FileSystemInfo. Default: its Delete(). A test passes one
#               that throws, because an unremovable link cannot be made reliably (Windows ignores
#               FILE_ATTRIBUTE_READONLY on directories).
function Remove-WorktreeLinks([string]$Path, [string[]]$SkipPaths = @(), [scriptblock]$Delete = { param($info) $info.Delete() }) {
  $removed = [System.Collections.Generic.List[string]]::new(); $remaining = [System.Collections.Generic.List[string]]::new(); $errors = [System.Collections.Generic.List[string]]::new()
  try {
    $stack = [System.Collections.Generic.Stack[string]]::new()
    $stack.Push([System.IO.Path]::GetFullPath($Path))
    $links = [System.Collections.Generic.List[System.IO.FileSystemInfo]]::new()
    $skip = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
    foreach ($sp in $SkipPaths) { if ($sp) { [void]$skip.Add([System.IO.Path]::GetFullPath($sp)) } }
    while ($stack.Count) {
      $dir = $stack.Pop()
      try {
        foreach ($e in [System.IO.DirectoryInfo]::new($dir).EnumerateFileSystemInfos()) {
          if ($e.Attributes -band [System.IO.FileAttributes]::ReparsePoint) { if (-not $skip.Contains($e.FullName)) { $links.Add($e) } }
          elseif ($e -is [System.IO.DirectoryInfo]) { $stack.Push($e.FullName) }
        }
      } catch { $errors.Add("${dir}: $($_.Exception.Message)") }
    }
    foreach ($l in $links) {
      try {
        & $Delete $l
        $l.Refresh()
        if ($l.Exists) { $remaining.Add($l.FullName) } else { $removed.Add($l.FullName) }
      } catch { $remaining.Add($l.FullName); $errors.Add("$($l.FullName): $($_.Exception.Message)") }
    }
  } catch { $errors.Add($_.Exception.Message) }
  [pscustomobject]@{
    Removed   = [string[]]$removed.ToArray()
    Remaining = [string[]]$remaining.ToArray()
    Error     = if ($errors.Count) { $errors -join '; ' } else { $null }
  }
}

# Full paths of the tracked symlinks (mode 120000) in a worktree. Git removes these itself.
# Self-contained, never throws; Error is set when git cannot answer, and the caller keeps the worktree.
function Get-TrackedSymlinkPaths([string]$Worktree) {
  $paths = [System.Collections.Generic.List[string]]::new(); $err = $null
  try {
    $raw = (git -C $Worktree ls-files -s -z 2>$null) -join ''
    if ($LASTEXITCODE) { $err = "git ls-files exited $LASTEXITCODE" }
    else {
      foreach ($rec in ($raw -split "`0")) {
        if ($rec -match '^120000 [0-9a-f]+ \d\t(.+)$') { $paths.Add([System.IO.Path]::GetFullPath((Join-Path $Worktree $Matches[1]))) }
      }
    }
  } catch { $err = $_.Exception.Message }
  [pscustomobject]@{ Paths = [string[]]$paths.ToArray(); Error = $err }
}

# Git Bash, never `bash` on PATH (WSL on these machines). Per-user and machine-wide installs differ.
$bashCandidates = @($env:CLAUDE_CODE_GIT_BASH_PATH)
foreach ($pair in @(@($env:LOCALAPPDATA, 'Programs\Git\bin\bash.exe'), @($env:ProgramFiles, 'Git\bin\bash.exe'), @(${env:ProgramFiles(x86)}, 'Git\bin\bash.exe'))) {
  if ($pair[0]) { $bashCandidates += Join-Path $pair[0] $pair[1] }
}
$gitBash = $bashCandidates | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -First 1
if (-not $gitBash -and $syncWanted) { Fail 'Git Bash not found (set CLAUDE_CODE_GIT_BASH_PATH). Nothing was merged.' }

# ---- One-lander lock -------------------------------------------------------------------------------------------
# Taken by Hold-LandLock just before the merge call (or before step 3 when the PR is already merged), released by
# Exit-LandLock in the `finally` that closes right after the sync-cursor check. The try block below is NOT re-indented:
# 270 lines of whitespace would hide the real diff.
$lockPath = if ($env:CCV3_LAND_LOCK) { $env:CCV3_LAND_LOCK } else { Join-Path $HOME '.claude\state\land.lock' }
$lockLogPath = if ($env:CCV3_LAND_LOCK_LOG) { $env:CCV3_LAND_LOCK_LOG } else { Join-Path $HOME '.claude\logs\land-lock.log' }
$lockStaleMin = 30.0   # minutes
if ($env:CCV3_LAND_LOCK_STALE_MIN) {
  $m = 0.0
  if ([double]::TryParse($env:CCV3_LAND_LOCK_STALE_MIN, [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$m) -and $m -gt 0) { $lockStaleMin = $m }
}
$lockUnreadableMin = 2.0   # an empty or unreadable lock may be a racer mid-write: stale only after this long, by file time
$lockHost = [Environment]::MachineName
$script:lockMine = $null   # what this run wrote; Exit-LandLock deletes the file only when it still holds exactly this
# The land-outcomes ledger (see Add-LandOutcome): $env:CCV3_LAND_LEDGER; else, when the lock variable is set, land-outcomes.jsonl in the
# lock's folder; else ~/.claude/state/land-outcomes.jsonl. A path that cannot be formed is $null, and the write then only warns.
$ledgerPath = $null
try {
  # The folder comes from the FULL path of the lock value, so a bare file name gives the current folder, not an empty parent.
  $ledgerPath = if ($env:CCV3_LAND_LEDGER) { $env:CCV3_LAND_LEDGER } elseif ($env:CCV3_LAND_LOCK) { Join-Path ([System.IO.Path]::GetDirectoryName($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($env:CCV3_LAND_LOCK))) 'land-outcomes.jsonl' } else { Join-Path $HOME '.claude\state\land-outcomes.jsonl' }
} catch { $ledgerPath = $null }
$waiverClean = if ($IgnoreReview) { (([string]$WaiverReason) -replace '\s+', ' ').Trim() } else { '' }   # the waiver reason, one line; '' without -IgnoreReview
$script:readyJson = $null   # the ready-check JSON, kept for the ledger; it stays $null under -IgnoreReview (no ready check ran)
$mergeCallFailed = $false   # set to $true where the merge call's exit code is tested; the ledger's mergeCall
$mergeCallAt = $null   # the UTC time just before the merge call; the ledger ties a failed call's merged_at to this run with it

# The lock file as an object, or $null when it cannot be read or parsed (missing, empty, half written, held open by its writer).
function Get-LockInfo([string]$Path) {
  try {
    $o = [System.IO.File]::ReadAllText($Path) | ConvertFrom-Json -ErrorAction Stop
    $p = [int]$o.pid
    if ($p -le 0) { throw 'no pid' }
    # ConvertFrom-Json turns an ISO string into a DateTime; normalise either form to UTC.
    $s = if ($o.started -is [datetime]) { $o.started.ToUniversalTime() }
         else { [datetime]::Parse("$($o.started)", [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AdjustToUniversal -bor [Globalization.DateTimeStyles]::AssumeUniversal) }
    [pscustomobject]@{ Pid = $p; Host = "$($o.host)"; Pr = "$($o.pr)"; Session = "$($o.session)"; Started = $s.ToString('o'); StartedUtc = $s }
  } catch { $null }
}

# State of the lock file: Free (no file), Held, Stale (with the Reason: dead-pid, pid-reused or age).
function Get-LockState([string]$Path) {
  $item = Get-Item -LiteralPath $Path -ErrorAction SilentlyContinue
  if (-not $item) { return [pscustomobject]@{ State = 'Free'; Reason = $null; Info = $null } }
  $info = Get-LockInfo $Path
  if (-not $info) {
    $ageMin = ([DateTime]::UtcNow - $item.LastWriteTimeUtc).TotalMinutes
    return [pscustomobject]@{ State = $(if ($ageMin -gt $lockUnreadableMin) { 'Stale' } else { 'Held' }); Reason = 'age'; Info = $null }
  }
  if ($info.Host -eq $lockHost) {
    # Same host: the pid decides, at any age. A hung lander keeps its lock; nobody robs it after 30 minutes.
    #   no such process                                  -> Stale (dead-pid)
    #   process started AFTER the lock's `started`       -> Stale (pid-reused: the pid now belongs to another program)
    #   process started before it                        -> Held (the real holder)
    #   start time unreadable (access denied)            -> Held (never rob a lock we cannot disprove)
    $proc = Get-Process -Id $info.Pid -ErrorAction SilentlyContinue
    if (-not $proc) { return [pscustomobject]@{ State = 'Stale'; Reason = 'dead-pid'; Info = $info } }
    $procStart = $null; try { $procStart = $proc.StartTime.ToUniversalTime() } catch { }
    if ($procStart -and $procStart -gt $info.StartedUtc.AddSeconds(2)) { return [pscustomobject]@{ State = 'Stale'; Reason = 'pid-reused'; Info = $info } }
    return [pscustomobject]@{ State = 'Held'; Reason = $null; Info = $info }
  }
  # Another host: its pid says nothing here, so only the age rule applies.
  if (([DateTime]::UtcNow - $info.StartedUtc).TotalMinutes -gt $lockStaleMin) { return [pscustomobject]@{ State = 'Stale'; Reason = 'age'; Info = $info } }
  [pscustomobject]@{ State = 'Held'; Reason = $null; Info = $info }
}

# Atomic create: exactly one of two racers gets $true. The content goes through the same stream, so the file is never
# empty for longer than the write. An existing file is an IOException; any other failure propagates.
function New-LockFile([string]$Path, [string]$Content) {
  try { $fs = [System.IO.File]::Open($Path, 'CreateNew', 'Write', 'None') } catch [System.IO.IOException] { return $false }
  try { $b = [System.Text.UTF8Encoding]::new($false).GetBytes($Content + "`n"); $fs.Write($b, 0, $b.Length) } finally { $fs.Dispose() }
  $true
}

# Returns $true when this run now holds the lock. $false means someone else holds it (or took it first).
function Enter-LandLock([string]$Path, [string]$Content) {
  [void](New-Item -ItemType Directory -Force -Path (Split-Path -Parent $Path))
  if (New-LockFile $Path $Content) { return $true }
  # A stale lock is taken over under a named mutex: two racers that both judged it stale must not both delete and create.
  # Without it, B could delete the fresh lock A just created. The OS frees the mutex if its owner dies.
  $key = [BitConverter]::ToString([System.Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes([System.IO.Path]::GetFullPath($Path).ToLowerInvariant())), 0, 8).Replace('-', '')
  $mutex = [System.Threading.Mutex]::new($false, "Global\ccv3-land-lock-$key")
  $have = $false
  try {
    try { $have = $mutex.WaitOne(10000) } catch [System.Threading.AbandonedMutexException] { $have = $true }
    if (-not $have) { return $false }
    $st = Get-LockState $Path
    if ($st.State -eq 'Held') { return $false }
    if ($st.State -eq 'Stale') { try { Remove-Item -LiteralPath $Path -Force -ErrorAction Stop } catch { return $false } }
    if (-not (New-LockFile $Path $Content)) { return $false }   # lost to a racer outside the mutex: treat as held
    if ($st.State -eq 'Stale') {
      $i = $st.Info
      $line = "land lock: took over stale lock (pid $(if ($i) { $i.Pid } else { '?' }), session $(if ($i -and $i.Session) { $i.Session } else { '-' }), started $(if ($i) { $i.Started } else { '?' }), reason $($st.Reason))"
      Write-Host $line
      try { [void](New-Item -ItemType Directory -Force -Path (Split-Path -Parent $lockLogPath)); Add-Content -LiteralPath $lockLogPath -Value $line } catch { Write-Host "  could not write $lockLogPath`: $($_.Exception.Message)" }
    }
    return $true
  } finally { if ($have) { $mutex.ReleaseMutex() }; $mutex.Dispose() }
}

# Take the lock or stop. Nothing is merged when this stops. A no-op when this run already holds it.
function Hold-LandLock {
  if ($script:lockMine) { return }
  $started = [DateTime]::UtcNow
  $rec = [ordered]@{ pid = $PID; host = $lockHost; pr = $Pr; started = $started.ToString('o') }
  if ($env:CLAUDE_CODE_SESSION_ID) { $rec.session = $env:CLAUDE_CODE_SESSION_ID }
  $got = $false
  # Only an explicit $true counts: a stray value in the function's output must never read as "got the lock".
  try { $v = @(Enter-LandLock $lockPath ($rec | ConvertTo-Json -Compress)) | Select-Object -Last 1; $got = ($v -is [bool]) -and $v } catch { Fail "cannot take the land lock at ${lockPath}: $($_.Exception.Message). Nothing was merged." }
  if ($got) { $script:lockMine = @{ Pid = $PID; Host = $lockHost; Started = $started }; return }
  $i = Get-LockInfo $lockPath
  $who = if ($i) { "PR $($i.Pr), pid $($i.Pid), started $($i.Started)" } else { "lock file unreadable or just written, PR ?, pid ?, started $((Get-Item -LiteralPath $lockPath -ErrorAction SilentlyContinue).LastWriteTimeUtc.ToString('o'))" }
  Fail "another land is in progress ($who). Wait for it to finish, then run again."
}

# Delete the lock only when it still holds what this run wrote. Never throws, never exits.
function Exit-LandLock {
  $mine = $script:lockMine
  if (-not $mine) { return }
  $script:lockMine = $null
  try {
    $i = Get-LockInfo $lockPath
    if ($i -and $i.Pid -eq $mine.Pid -and $i.Host -eq $mine.Host -and [Math]::Abs(($i.StartedUtc - $mine.Started).TotalSeconds) -lt 1) {
      Remove-Item -LiteralPath $lockPath -Force -ErrorAction Stop
    } else { Write-Host "  land lock: not releasing $lockPath (it no longer holds this run's record)" }
  } catch { Write-Host "  land lock: could not release ${lockPath}: $($_.Exception.Message)" }
}

# ---- Land-outcomes ledger ----------------------------------------------------------------------------------------------
# The newest engine record of this branch and head, as "<slug>/<head40>/<file>.json" relative to the local-review root
# ($env:LOCAL_REVIEW_STATE_DIR, else ~/.claude/state/local-review), or $null. Relative on purpose: the line holds no home path.
# The slug, the root and the head check copy branchSlug, stateRoot and checkHead in scripts/github/local-review/record.mjs
# (lines 19-36): a change there must be made here too. A record name is a run id, so "newest" is the last write time (UTC), then the
# greater name (ordinal) on a tie. The files are those readJsonFiles in record.mjs reads: every *.json but a trace file
# (<runId>.trace.json). A record still being written is .<runId>.<pid>.tmp there, which is no *.json. Never throws; starts no program.
function Get-LandEngineRecord([string]$Branch, [string]$Head) {
  try {
    if ($Branch.Contains('..')) { return $null }
    $slug = $Branch -creplace '[^A-Za-z0-9._-]', '-'
    $h = $Head.ToLowerInvariant()
    if ($slug -eq '' -or $slug -cmatch '^\.+\z' -or $h -cnotmatch '^[0-9a-f]{40}\z') { return $null }
    $root = if ($env:LOCAL_REVIEW_STATE_DIR) { $env:LOCAL_REVIEW_STATE_DIR } else { Join-Path $HOME '.claude\state\local-review' }
    $dir = Join-Path (Join-Path $root $slug) $h
    if (-not (Test-Path -LiteralPath $dir -PathType Container)) { return $null }
    $best = $null
    foreach ($f in @(Get-ChildItem -LiteralPath $dir -File -Force -ErrorAction Stop)) {
      $n = $f.Name
      if (-not $n.EndsWith('.json', [StringComparison]::Ordinal) -or $n.EndsWith('.trace.json', [StringComparison]::Ordinal)) { continue }
      if (-not $best -or $f.LastWriteTimeUtc -gt $best.LastWriteTimeUtc -or ($f.LastWriteTimeUtc -eq $best.LastWriteTimeUtc -and [string]::CompareOrdinal($n, $best.Name) -gt 0)) { $best = $f }
    }
    if ($best) { return "$slug/$h/$($best.Name)" }
    return $null
  } catch { return $null }
}

# mergeCall of a merge call that failed while a second read said merged. A second read alone does not prove THIS run merged: another
# lander or a web merge gives the same answer. "failed-but-merged" only when the read shows the checked head and a merged_at no earlier
# than 120 s before the call (the clock margin of the ready check); anything else, also a missing or unreadable time, is
# "merged-elsewhere". ConvertFrom-Json may already have made merged_at a DateTime; a string is parsed as Get-LockInfo does. Never throws.
function Get-LandMergeCall($PullAgain, [string]$HeadSha, $CallAt) {
  try {
    if ($CallAt -isnot [datetime] -or -not $HeadSha -or "$($PullAgain.head.sha)" -cne $HeadSha) { return 'merged-elsewhere' }
    $at = $PullAgain.merged_at
    $atUtc = if ($at -is [datetime]) { $at.ToUniversalTime() }
             elseif ($at -is [string] -and $at) { [datetime]::Parse($at, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AdjustToUniversal -bor [Globalization.DateTimeStyles]::AssumeUniversal) }
             else { $null }
    if ($null -ne $atUtc -and $atUtc -ge $CallAt.ToUniversalTime().AddSeconds(-120)) { return 'failed-but-merged' }
    return 'merged-elsewhere'
  } catch { return 'merged-elsewhere' }
}

# The ledger record of this land: the keys of schema 1 in their fixed order, from values the run already holds plus the engine-record
# folder. "Not read" is $null, never [] and never 0: under -IgnoreReview no ready check ran, so reviewers and crRounds are unknown.
# band is $null in this version (readers compute the risk band); waiver is the -WaiverReason text of an -IgnoreReview land, else $null;
# openMajors (last key) is { count, runId } or $null (see the end of the function). Never throws: it returns
# $null when the record cannot be built. Arrays are assigned in plain statements, so a list of one stays a JSON array.
function Get-LandOutcome($PullRecord, $MergeAnswer, $PullAgain, $Ready, [int]$Number, [string]$RepoName, [string]$MergeMethod, [bool]$Ignored, [bool]$MergeCallFailed, $MergeCallAt, [string]$Waiver = '') {
  try {
    $headSha = "$($PullRecord.head.sha)"
    $call = if ($MergeCallFailed) { Get-LandMergeCall -PullAgain $PullAgain -HeadSha $headSha -CallAt $MergeCallAt } else { 'ok' }
    # ts has the form of JavaScript's toISOString (three fraction digits), so node readers compare it as text.
    $rec = [ordered]@{ schema = 1; ts = [DateTime]::UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", [Globalization.CultureInfo]::InvariantCulture); pr = $Number; repo = $RepoName
      headSha = $headSha; mergeSha = $null; mergeCall = $call; method = $MergeMethod
      band = $null; labels = $null; reviewers = $null; engineRecord = $null; crRounds = $null; ignoreReview = $Ignored; waiver = $null; openMajors = $null }
    $hex40 = '^[0-9a-f]{40}\z'
    # "ok": the sha of the call's answer. The answer holds gh's stderr lines too (2>&1); only its text lines can be the JSON.
    # "failed-but-merged": the second read's merge_commit_sha. "merged-elsewhere": no sha, the merge is not this run's.
    if ($call -eq 'ok') {
      try { $ans = @($MergeAnswer | Where-Object { $_ -is [string] }) | Out-String | ConvertFrom-Json -ErrorAction Stop; if ("$($ans.sha)" -cmatch $hex40) { $rec.mergeSha = "$($ans.sha)" } } catch { }
    } elseif ($call -eq 'failed-but-merged' -and "$($PullAgain.merge_commit_sha)" -cmatch $hex40) { $rec.mergeSha = "$($PullAgain.merge_commit_sha)" }
    if ($null -ne $PullRecord.labels) { $names = [string[]]@($PullRecord.labels | ForEach-Object { "$($_.name)" }); [Array]::Sort($names, [StringComparer]::Ordinal); $rec.labels = $names }
    $rec.engineRecord = Get-LandEngineRecord "$($PullRecord.head.ref)" $rec.headSha
    # A count from the ready check is a JSON number (Int32, Int64 or Double); a string, a bool or a missing field is "not read".
    $reviews = $Ready.coderabbitReviews; $rounds = $Ready.coderabbitRounds
    $list = $null
    # Built only from a routing.required ARRAY (ConvertFrom-Json gives Object[] for any JSON array, also [] and one item). A missing,
    # null, string or object value is "not read".
    if (-not $Ignored -and $null -ne $Ready -and $Ready.routing -isnot [array] -and $Ready.routing.required -is [array]) {
      $list = [System.Collections.Generic.List[string]]::new()
      foreach ($n in $Ready.routing.required) { if ($n -is [string] -and -not $list.Contains($n)) { $list.Add($n) } }
      if (($reviews -is [int] -or $reviews -is [long] -or $reviews -is [double]) -and $reviews -gt 0 -and -not $list.Contains('coderabbit')) { $list.Add('coderabbit') }
      if (-not $list.Count) { $list.Add('none') }
    }
    if ($rec.engineRecord) { if ($null -eq $list) { $list = [System.Collections.Generic.List[string]]::new() }; $list.Add('engine') }
    if ($null -ne $list) { $rec.reviewers = [string[]]$list.ToArray() }
    if (-not $Ignored -and ($rounds -is [int] -or $rounds -is [long] -or $rounds -is [double])) { $rec.crRounds = $rounds }
    # waiver: the reason of -IgnoreReview, already one trimmed line; $null when no waiver was made.
    if ($Waiver) { $rec.waiver = $Waiver }
    # openMajors (card re-gate-ready-b, E2): the open Major count of the engine record that the ready check read (localReview of
    # review-status.mjs, card re-gate-ready-a). Only state "ok" with a whole count of 0 or more is written; anything else, and every land
    # under -IgnoreReview (no ready check ran), is "not read" ($null), never 0. It only records: report-only, no refusal.
    $lr = if (-not $Ignored -and $null -ne $Ready) { $Ready.localReview } else { $null }
    if ($null -ne $lr -and "$($lr.state)" -ceq 'ok') {
      $cnt = $lr.majorsOpen
      if (($cnt -is [int] -or $cnt -is [long]) -and $cnt -ge 0) {
        $rid = if ($lr.runId -is [string] -and $lr.runId) { [string]$lr.runId } else { $null }
        $rec.openMajors = [ordered]@{ count = [long]$cnt; runId = $rid }
      }
    }
    return $rec
  } catch { return $null }
}

# Append the record to the ledger as ONE line: one Open and one Write of the whole line with its LF, UTF-8 without BOM. The lock
# keeps two writers apart; one Write call per line. A last line cut short earlier (no LF at the end) gets its LF in that same Write,
# so the new line stands alone. The open shares read and write, so a reader that holds the file with write-share does not stop it.
# Never throws, never exits, adds nothing to $done and prints nothing on success. A failure prints one WARNING line, and the land
# goes on: the merge is already done.
function Add-LandOutcome([string]$Path, $Record) {
  $fs = $null
  try {
    if (-not $Path) { throw 'no ledger path' }
    if ($null -eq $Record) { throw 'the record could not be built' }
    $full = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Path)
    $dir = [System.IO.Path]::GetDirectoryName($full)
    if ($dir) {
      [void](New-Item -ItemType Directory -Force -Path $dir -ErrorAction Stop)
      if (-not (Test-Path -LiteralPath $dir -PathType Container)) { throw "cannot make the folder $dir" }
    }
    $line = ($Record | ConvertTo-Json -Compress -Depth 5) + "`n"
    $fs = [System.IO.File]::Open($full, 'OpenOrCreate', 'ReadWrite', 'ReadWrite')
    if ($fs.Length -gt 0) { [void]$fs.Seek(-1, 'End'); if ($fs.ReadByte() -ne 10) { $line = "`n" + $line } }
    [void]$fs.Seek(0, 'End')
    $bytes = [System.Text.UTF8Encoding]::new($false).GetBytes($line)
    $fs.Write($bytes, 0, $bytes.Length)
    $fs.Flush()
  } catch {
    Write-Host "  WARNING: land ledger not written ($($_.Exception.GetBaseException().Message -replace '[\r\n]+', ' '))" -ForegroundColor Yellow
  } finally { if ($fs) { try { $fs.Dispose() } catch { } } }
}

# decisions.enforce of <root>/review-router.config.json. Only a literal true enforces; a missing or unreadable file is "off".
function Test-EnforceIn([string]$Root) {
  try {
    $cfg = Join-Path $Root 'review-router.config.json'
    if (-not (Test-Path -LiteralPath $cfg)) { return $false }
    return ((Get-Content -LiteralPath $cfg -Raw | ConvertFrom-Json).decisions.enforce -eq $true)
  } catch { return $false }
}
# The stricter of two roots: -RepoPath and the checkout this script runs from ($PSScriptRoot\..\..). A -RepoPath with no config, or a stale one, cannot switch the land check off.
function Test-DecisionsEnforced {
  return ((Test-EnforceIn $RepoPath) -or (Test-EnforceIn (Join-Path $PSScriptRoot '..\..')))
}

# land.combined_check of review-router.config.json (card land-combined-check): 'enforce' refuses a PR whose merged tree fails the fast checks
# and holds the sync until main CI is green (also the default when no root has the key: a lost key must not switch the gate off); 'warn' prints the same findings and never stops the land;
# 'off' skips both. Of the two roots (-RepoPath and the checkout this script runs from) the stricter value wins; a value that is not one of
# the three counts as 'enforce' (a typo must not switch a gate off). A root with no file or no key has no say; a file that cannot be read counts as 'enforce'.
function Get-CombinedCheckMode {
  $rank = @{ off = 0; warn = 1; enforce = 2 }
  $found = @()
  foreach ($root in @($RepoPath, (Join-Path $PSScriptRoot '..\..'))) {
    try {
      $cfg = Join-Path $root 'review-router.config.json'
      if (-not (Test-Path -LiteralPath $cfg)) { continue }
      $value = (Get-Content -LiteralPath $cfg -Raw | ConvertFrom-Json).land.combined_check
      if ($null -eq $value) { continue }
      $word = "$value".ToLowerInvariant()
      $found += $(if ($rank.ContainsKey($word)) { $word } else { 'enforce' })
    } catch {
      # A config that exists and cannot be read (a broken file, or keys that differ only in case) counts as enforce: it must never look like a root with no key.
      $found += 'enforce'
      Write-Host "  WARNING: land.combined_check: $cfg cannot be read ($("$($_.Exception.Message)".Split("`n")[0])). That root counts as enforce." -ForegroundColor Yellow
    }
  }
  if (-not $found.Count) { return 'enforce' }
  return ($found | Sort-Object { $rank[$_] } | Select-Object -Last 1)
}

# Red CI checks on a head commit, one line each. Review bots are not CI: the Greptile app's check run and CodeRabbit's commit status
# are review results, which -IgnoreReview skips (review-status.mjs reads them the same way). Red means a run that ended
# failure, timed_out, startup_failure or action_required, or a commit status that is failure or error. Skipped, neutral,
# cancelled and still-running checks are not red. Every page is read. A failed read, or fewer items than total_count, stops the land.
function Get-RedChecks([string]$Sha) {
  # --paginate --slurp: one JSON array holding every page. Any failed page makes gh exit non-zero, and the land stops.
  $runPages = @(gh api --paginate --slurp "repos/$Repo/commits/$Sha/check-runs?per_page=100" | ConvertFrom-Json | Where-Object { $_ })
  if ($LASTEXITCODE -or -not $runPages) { Fail "cannot read the check runs of #$Pr. Nothing was merged." }
  $statusPages = @(gh api --paginate --slurp "repos/$Repo/commits/$Sha/status?per_page=100" | ConvertFrom-Json | Where-Object { $_ })
  if ($LASTEXITCODE -or -not $statusPages) { Fail "cannot read the commit statuses of #$Pr. Nothing was merged." }
  $runs = @($runPages | ForEach-Object { $_.check_runs }); $statuses = @($statusPages | ForEach-Object { $_.statuses })
  $runsTotal = ($runPages | ForEach-Object { [int]$_.total_count } | Measure-Object -Maximum).Maximum
  $statusTotal = ($statusPages | ForEach-Object { [int]$_.total_count } | Measure-Object -Maximum).Maximum
  if ($runsTotal -gt $runs.Count) { Fail "#$Pr has $runsTotal check runs but only $($runs.Count) were read; cannot read them all. Nothing was merged." }
  if ($statusTotal -gt $statuses.Count) { Fail "#$Pr has $statusTotal commit statuses but only $($statuses.Count) were read; cannot read them all. Nothing was merged." }
  $badConclusions = 'failure', 'timed_out', 'startup_failure', 'action_required'
  $script:HeadCheckRuns = $runs   # the same runs feed Get-MissingRequiredChecks: one read, the head the land step merges
  foreach ($r in $runs) {
    if ($r.app.slug -ne 'greptile-apps' -and $r.status -eq 'completed' -and $r.conclusion -in $badConclusions) { "check run `"$($r.name)`" ended $($r.conclusion)" }
  }
  foreach ($s in $statuses) {
    if ($s.context -notmatch 'coderabbit' -and $s.state -in 'failure', 'error') { "status `"$($s.context)`" is $($s.state)" }
  }
}

# The required CI jobs of a PR to main. Read at run time from review-status.mjs beside THIS script (the checkout the land runs from),
# never from the PR branch and never from text of the PR, so a PR cannot loosen its own list. This script holds no copy of the names
# and no count of them: a count would refuse every land after a new job is added. Any read problem stops the land (fail closed).
function Get-RequiredCheckNames {
  $stop = 'cannot read the required CI job names from review-status.mjs. Nothing was merged.'
  $mod = ([Uri](Join-Path $PSScriptRoot 'review-status.mjs')).AbsoluteUri
  # The script goes in on stdin: the arguments hold no shell special character (a .cmd stub or wrapper cannot mangle them).
  $out = 'import(process.argv.at(-1)).then(m => console.log(JSON.stringify(m.REQUIRED_CHECK_RUNS)), e => { console.error(e.message); process.exit(1) })' | node --input-type=module - $mod 2>$null
  if ($LASTEXITCODE) { Fail $stop }
  try { $names = $out | Out-String | ConvertFrom-Json -NoEnumerate -ErrorAction Stop } catch { Fail "$stop (output is not JSON)" }
  if ($names -isnot [array] -or $names.Count -lt 1) { Fail "$stop (not an array of one or more names)" }
  $seen = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
  foreach ($n in $names) {
    if ($n -isnot [string] -or [string]::IsNullOrWhiteSpace($n)) { Fail "$stop (an entry is not a non-empty string)" }
    if (-not $seen.Add($n)) { Fail "$stop (duplicate entry)" }
  }
  return [string[]]$names
}

# A required job counts only when its newest try (per job name and per Actions workflow run) is completed and success, from the
# github-actions app. The newest try is the highest check-run id: a re-run keeps the workflow run id in details_url and gets a higher id.
# Missing, queued, running, skipped, neutral and cancelled stop the land. A newest try that ended failure, timed_out, startup_failure or
# action_required is already a line of Get-RedChecks. Same rule and words as review-status.mjs.
function Get-MissingRequiredChecks($Runs, [string[]]$Names) {
  foreach ($n in $Names) {
    $mine = @($Runs | Where-Object { $_.name -ceq $n -and $_.app.slug -ceq 'github-actions' })   # -ceq: exact, as review-status.mjs compares
    if (-not $mine.Count) { "required check `"$n`" missing on the head"; continue }
    $newest = @($mine | Group-Object { if ($_.details_url -match '/actions/runs/(\d+)/') { $Matches[1] } else { '?' } } |
      ForEach-Object { $_.Group | Sort-Object { [long]$_.id } -Descending | Select-Object -First 1 })
    foreach ($r in $newest) {
      if ($r.status -ne 'completed') { "required check `"$n`" not completed ($($r.status))" }
      elseif ($r.conclusion -ne 'success' -and $r.conclusion -notin 'failure', 'timed_out', 'startup_failure', 'action_required') { "required check `"$n`" ended $($r.conclusion)" }
    }
  }
}

try {   # closes after the sync-cursor check, with the `finally` that releases the lock
$pull = gh api "repos/$Repo/pulls/$Pr" | ConvertFrom-Json
if ($LASTEXITCODE) { Fail "cannot read PR #$Pr" }
$branch = $pull.head.ref; $head = $pull.head.sha

# 1-2. Ready check and head-pinned merge
if (-not $pull.merged -and -not $CleanupOnly) {
  # Land tap: Dave's answer to the Land question, for this PR at this head. No bypass: it runs before the -IgnoreReview split.
  $decisionsEnforced = Test-DecisionsEnforced
  if ($decisionsEnforced) {
    Step "land decision for #$Pr at $($head.Substring(0,7))"
    $ld = Invoke-LandDecision @('check', "$Pr", '--repo', $Repo, '--head', $head)
    $landCode = $ld.Code
    $ld.Out | Out-Host
    if ($landCode) { Fail "land decision check refused #$Pr (exit $landCode). Nothing was merged. Ask Dave the Land question (see the line above), then re-run." }
  } else {
    Write-Host "  WARNING: decisions.enforce is not true, so no land decision from Dave is required for #$Pr. Ask the Land question anyway (ship-ask.mjs land --pr $Pr --json)." -ForegroundColor Yellow
  }
  if (-not $IgnoreReview) {
    Step "ready check for #$Pr at $($head.Substring(0,7))"
    $skewMargin = 120  # seconds. The READY time is the local clock; GitHub stamps reviews. A fast local clock would hide a review that landed just before it. The re-check ignores CodeRabbit's automatic "Review skipped" notice on a PR with no CodeRabbit label, so that notice does not refuse inside this margin.
    Write-Host "  clock margin: the re-check treats anything CodeRabbit did in the $skewMargin s before the READY check as new"
    # GitHub reports mergeable_state "unknown" for a while after the base branch moves (every PR
    # after the first in a landing run). Re-ask for up to ~90s before treating it as not ready.
    for ($try = 1; $try -le 7; $try++) {
      # The last attempt's start, backed off by the margin and taken before review-status reads: Gate C refuses anything CodeRabbit did after it.
      $readyAt = [DateTime]::UtcNow.AddSeconds(-$skewMargin).ToString('o')
      $statusJson = node (Join-Path $PSScriptRoot 'review-status.mjs') $Pr --repo $Repo --json
      $ready = $LASTEXITCODE
      $st = $null; try { $st = $statusJson | ConvertFrom-Json } catch { }
      $script:readyJson = $st   # kept for the land-outcomes ledger (reviewers, crRounds)
      if (-not $st -or $st.mergeable_state -ne 'unknown') { break }
      Write-Host "  mergeable_state is unknown; GitHub is still computing it (try $try of 7)"
      Start-Sleep -Seconds 15
    }
    if ($ready -eq 1 -and $st) { Write-Host "  not ready: $($st.reasons -join '; ')"; Fail "PR #$Pr is not ready. Re-run after the review lands, or pass -IgnoreReview deliberately." }
    # Exit 0 alone is not proof: require the JSON to say ready for THIS head commit.
    if ($ready -ne 0 -or -not $st -or $st.ready -ne $true -or $st.head -ne $head) { Fail "could not confirm PR #$Pr is ready (review-status exit $ready). Nothing was merged." }
    # Gate C: re-read the PR right before the merge. Fails closed: a changed head, a CodeRabbit review or summary edit
    # since the READY check, a review request still in flight, or a pending CodeRabbit status refuses the merge.
    Step "pre-merge re-check for #$Pr"
    node (Join-Path $PSScriptRoot 'land-recheck.mjs') $Pr --repo $Repo --head $head --ready-at $readyAt | Out-Host
    if ($LASTEXITCODE) { Fail "pre-merge re-check refused #$Pr (exit $LASTEXITCODE). Nothing was merged. Read what changed, then re-run." }
    # None-pick check: a review:none PR at HIGH or CRITICAL needs Dave's own pick on record for this head. Fails closed.
    Step "none-pick check for #$Pr"
    # --remote: the check fetches <remote>/<base> and refuses when the band code of this checkout differs from it (card force-high-land-path).
    $noneOut = node (Join-Path $PSScriptRoot 'land-none-check.mjs') $Pr --repo $Repo --head $head @noneBaseArgs
    $noneCode = $LASTEXITCODE
    Show-NoneOutput $noneOut
    if ($noneCode -eq 1) { Fail "none-pick check refused #$Pr (exit 1). Nothing was merged. Call pr_checkpoint for PR #$Pr so Dave can pick again for this head, then re-run." }
    if ($noneCode) { Fail "none-pick check: could not determine; read the output above, then re-run. Nothing was merged (exit $noneCode)." }
    [void](Add-NoneLine $noneOut)
  } else {
    # Waiver (card re-gate-ready-b): -IgnoreReview is a waiver of the review, so it needs a reason. Nothing is merged without one.
    # The reason is one line: every run of white space (tab, line break) is one space. It goes to the ledger "waiver" field.
    if (-not $waiverClean) { Fail "-IgnoreReview needs -WaiverReason '<why the review is waived>'. Nothing was merged. Say why in the PR too, then re-run." }
    Write-Host "  -IgnoreReview: skipping the READY check and the pre-merge re-check (waiver: $waiverClean)"
    # -IgnoreReview skips the review wait only. A red CI check on the head still blocks, and so does a required CI job that is missing,
    # not finished or not success: branch protection is not available here (REST 403, private repo, free plan), so this script is the
    # only gate. Fails closed on a read error, a cut-off page or an unreadable job list.
    Step "CI check gate for #$Pr at $($head.Substring(0,7))"
    $redChecks = @(Get-RedChecks $head)
    $requiredNames = if ($isCcv3Repo) { Get-RequiredCheckNames } else { @($appContract.required_checks) }
    $notGreen = @(Get-MissingRequiredChecks $script:HeadCheckRuns $requiredNames)
    if ($redChecks.Count -or $notGreen.Count) {
      foreach ($rc in $redChecks) { Write-Host "  red: $rc" -ForegroundColor Red }
      foreach ($ng in $notGreen) { Write-Host "  not green: $ng" -ForegroundColor Red }
      Fail "#$Pr has $($redChecks.Count) red CI check(s) and $($notGreen.Count) required CI job(s) not green on the head; -IgnoreReview never skips them. Nothing was merged. Fix the check or wait for the job, then re-run."
    }
    # Dave's own yes. The none-pick check still runs, as a warning only, so the yes is informed. It never blocks.
    Step "none-pick check for #$Pr (warning only)"
    # A launch failure (node missing) must not stop the merge under -IgnoreReview: catch it and warn below.
    try {
      $noneOut = node (Join-Path $PSScriptRoot 'land-none-check.mjs') $Pr --repo $Repo --head $head @noneBaseArgs --warn
      $noneCode = $LASTEXITCODE
    } catch {
      $noneOut = @()
      $noneCode = 127
    }
    Show-NoneOutput $noneOut
    if (-not (Add-NoneLine $noneOut) -and $noneCode) {
      # --warn exits 0 on every path it reaches. A non-zero exit with no line means the helper did not run (node missing, crash).
      $notRun = "WARNING: none-pick check did not run (exit $noneCode)"
      Write-Host $notRun -ForegroundColor Red
      $done.Add($notRun)
    }
  }
  # Migration gate (scripts/github/migration-gate.mjs): a PR that adds a drizzle migration lands only after the live database
  # has applied it (apply first, then merge). It runs in BOTH branches above and has no bypass: -IgnoreReview skips the review
  # checks, not this one. It reads the database read-only; with no new migration in the PR it never needs the database.
  Step "migration gate for #$Pr"
  node (Join-Path $PSScriptRoot 'migration-gate.mjs') $head --repo-path $RepoPath --remote $Remote | Out-Host
  if ($LASTEXITCODE) { Fail "migration gate refused #$Pr (exit $LASTEXITCODE). Nothing was merged. Apply the migration to the live database (drizzle-kit migrate, after reading the SQL), then re-run." }
  # One lander at a time: every check above is read-only and runs outside the lock. From here to the sync-cursor check only one run works.
  Hold-LandLock
  # Combined check (card land-combined-check): two PRs that are green alone can break main once both are merged. Inside the lock the
  # PR head is joined to the main tip in a throwaway worktree and the fast checks run there. Nothing is pushed or changed: the READY
  # check, the Land tap and the stamp stay valid. A hung check is stopped at its time limit, so the lock is not held for ever.
  $combinedMode = Get-CombinedCheckMode
  if (-not $isCcv3Repo) {
    Write-Host "  combined check skipped: it joins the PR head to the CCv3 main tip and runs the CCv3 checks, which do not fit $Repo"
  }
  if ($isCcv3Repo -and $combinedMode -ne 'off') {
    Step "combined check for #$Pr ($combinedMode): the PR head joined to $Remote/main in a temp worktree"
    # 1800 s for each check: the helper's own default of 600 s stopped a changed test file that was only slow (land-combined.log, 2026-12-15).
    $combinedOut = node (Join-Path $PSScriptRoot 'land-combined-check.mjs') --repo-path $RepoPath --remote $Remote --head $head --mode $combinedMode --timeout-sec 1800
    $combinedCode = $LASTEXITCODE
    $combinedOut | Out-Host
    # Only enforce stops the land. In warn mode the helper itself exits 0 on a finding; a helper that did not run at all (node missing,
    # a crash) is a warning too, so the pilot cannot strand a land.
    if ($combinedCode -and $combinedMode -eq 'enforce') { Fail "combined check stopped #$Pr (exit $combinedCode). Nothing was merged. Read the line above: fix main or the PR, then re-run. Setting land.combined_check back to warn or off in review-router.config.json needs Dave's tap." }
    # Exit 0 alone is not proof that the check ran (a helper that loaded and did nothing also exits 0): enforce needs its own PASS or skipped line, as the last line.
    # In warn mode a finding also exits 0, with the helper's own WARNING line: that is an answer too.
    $combinedAnswer = if ($combinedMode -eq 'enforce') { '^combined check: (PASS|skipped)' } else { '^combined check: (PASS|skipped|WARNING)' }
    $combinedQuiet = -not $combinedCode -and -not ("$($combinedOut | Select-Object -Last 1)" -match $combinedAnswer)
    if ($combinedQuiet -and $combinedMode -eq 'enforce') { Fail "the combined check gave no PASS or skipped line for #$Pr (exit 0). Nothing was merged. Run the land from the checkout's real path, not through a link, then re-run." }
    if ($combinedQuiet) { Write-Host "  WARNING (warn mode): the combined check gave no PASS or skipped line (exit 0). The land goes on." -ForegroundColor Yellow }
    if ($combinedCode) { Write-Host "  WARNING (warn mode): the combined check did not run cleanly (exit $combinedCode). The land goes on." -ForegroundColor Yellow }
    $done.Add("combined check ($combinedMode)")
  }
  Step "merging #$Pr ($Method) pinned to head $($head.Substring(0,7))"
  $mergeCallAt = [DateTime]::UtcNow   # for the ledger's mergeCall
  $res = gh api "repos/$Repo/pulls/$Pr/merge" -X PUT -f "merge_method=$Method" -f "sha=$head" 2>&1
  if ($LASTEXITCODE) {
    $mergeCallFailed = $true   # for the ledger's mergeCall
    # A timed-out or failed call may still have merged server-side: verify before failing.
    $again = gh api "repos/$Repo/pulls/$Pr" | ConvertFrom-Json
    if (-not $again.merged) { Fail "merge refused: $res" }
  }
  $done.Add("merged #$Pr")
  # The merge is done: use up Dave's land tap. A failure here only warns.
  if ($decisionsEnforced) {
    try { (Invoke-LandDecision @('use', "$Pr", '--repo', $Repo, '--head', $head)).Out | Out-Host } catch { Write-Host "  WARNING: could not use up the land decision: $($_.Exception.Message)" }
  }
  # Land-outcomes ledger: one line for the merge this run made (see Add-LandOutcome). It starts no program, and $LASTEXITCODE is
  # put back after it, so every later line reads what it read before. A failure only warns and never changes the land.
  $ledgerExit = $LASTEXITCODE
  try {
    $null = Add-LandOutcome -Path $ledgerPath -Record (Get-LandOutcome -PullRecord $pull -MergeAnswer $res -PullAgain $again -Ready $script:readyJson -Number $Pr -RepoName $Repo -MergeMethod $Method -Ignored $IgnoreReview.IsPresent -MergeCallFailed ([bool]$mergeCallFailed) -MergeCallAt $mergeCallAt -Waiver $waiverClean)
  } catch { Write-Host "  WARNING: land ledger not written ($($_.Exception.GetBaseException().Message -replace '[\r\n]+', ' '))" -ForegroundColor Yellow }
  $global:LASTEXITCODE = $ledgerExit
} elseif ($pull.merged) {
  Step "#$Pr is already merged; continuing with the local steps"
}
$pull = gh api "repos/$Repo/pulls/$Pr" | ConvertFrom-Json
if (-not $pull.merged) { Fail "#$Pr is not merged; nothing to clean up" }

# 3. Fetch and fast-forward main
Hold-LandLock   # a no-op after a merge by this run; an already-merged PR (or -CleanupOnly) takes the lock here, because the sync is in the held section
# Both fetches run after the merge, so a network blip must not strand a merged PR: up to 3 retries, 2 seconds apart.
# Returns the exit code of the last attempt.
function Invoke-GitFetch([string[]]$GitArgs, [int]$Retries = 3, [int]$DelaySec = 2) {
  for ($n = 0; $n -le $Retries; $n++) {
    git -C $RepoPath @GitArgs 2>&1 | Out-Null
    $rc = $LASTEXITCODE
    if (-not $rc) { return 0 }
    if ($n -lt $Retries) { Write-Host "  git $($GitArgs -join ' ') failed (exit $rc); retry $($n + 1) of $Retries in $DelaySec s"; Start-Sleep -Seconds $DelaySec }
  }
  return $rc
}
Step "fetch $Remote --prune"
if (Invoke-GitFetch @('fetch', $Remote, '--prune')) { Fail "git fetch failed" }
$current = git -C $RepoPath rev-parse --abbrev-ref HEAD
if ($current -eq 'main') {
  git -C $RepoPath merge --ff-only "$Remote/main" 2>&1 | Out-Host
  if ($LASTEXITCODE) { Fail "local main could not fast-forward to $Remote/main (diverged, or local edits conflict). Resolve by hand." }
} else {
  # main is not checked out here: fetch into it, which only ever fast-forwards.
  if (Invoke-GitFetch @('fetch', $Remote, 'main:main')) { Fail "local main could not fast-forward to $Remote/main" }
}
$done.Add("main at $((git -C $RepoPath rev-parse --short main))")

# 4. Sync ~/.claude from a temp worktree of main
# Exit 0 from sync-to-active.sh is not proof: a run that finds the sync lock held only writes
# ~/.claude/.sync.pending and exits 0, and a run that skips also exits 0. The proof is the cursor:
# ~/.claude/state/sync-cursor must equal main's commit.
function Get-SyncStatus {
  # Never throws: a cursor that cannot be read (a directory, a locked file) is "not confirmed", with the reason, and the
  # LANDED line and the cleanup still happen. The merge is already done.
  $cursor = ''; $mainSha = ''; $err = $null
  try {
    $cursorFile = if ($env:CCV3_SYNC_CURSOR) { $env:CCV3_SYNC_CURSOR } else { Join-Path $HOME '.claude\state\sync-cursor' }
    $cursor = if (Test-Path -LiteralPath $cursorFile) { "$(Get-Content -LiteralPath $cursorFile -Raw -ErrorAction Stop)".Trim() } else { '' }
  } catch { $err = $_.Exception.Message }
  try { $mainSha = "$(git -C $RepoPath rev-parse main 2>$null)".Trim() } catch { }
  [pscustomobject]@{ Ok = [bool](-not $err -and $cursor -and $cursor -eq $mainSha); Cursor = $cursor; Main = $mainSha; Error = $err }
}
if (-not $NoSync -and -not $syncWanted) { Write-Host "  sync skipped: not the CCv3 repo ($Repo)" }
# Main CI gate (card land-combined-check): main goes live in ~/.claude only after the ccv3-checks workflow is green on the merge commit.
# On red, on a timeout or on an unreadable answer the sync is HELD in enforce mode: the cursor stays where it was and the land exits 1
# after the LANDED line, as for any unconfirmed sync. In warn mode the same finding is only a warning. It runs inside the held section,
# so no second lander starts while it waits; the limit is 20 minutes (land-main-ci.mjs).
$ciHold = ''
# The mode was read before the merge (the check above). Read it here only when this run did not merge (an already-merged PR, -CleanupOnly):
# after the fast-forward the checkout holds the landed PR's own config, which must not decide its own CI hold.
$ciMode = if ($combinedMode) { $combinedMode } else { Get-CombinedCheckMode }
if ($syncWanted -and $ciMode -ne 'off') {
  $ciSha = if ($pull.merge_commit_sha) { "$($pull.merge_commit_sha)" } else { "$(git -C $RepoPath rev-parse main)".Trim() }
  Step "wait for main CI on $($ciSha.Substring(0, [Math]::Min(7, $ciSha.Length))) before the sync ($ciMode)"
  $ciOut = node (Join-Path $PSScriptRoot 'land-main-ci.mjs') --repo $Repo --sha $ciSha
  $ciCode = $LASTEXITCODE
  $ciOut | Out-Host
  # As for the combined check: exit 0 counts only with the helper's own green line.
  $ciLast = "$($ciOut | Select-Object -Last 1)"
  if ($ciCode -or -not ($ciLast -match '^main CI: green on ')) {
    $ciWhy = if (-not $ciCode) { 'the main CI helper gave no green line (exit 0)' } elseif ($ciLast) { $ciLast } else { "main CI is not green (exit $ciCode)" }
    if ($ciMode -eq 'enforce') { $ciHold = $ciWhy }
    else { Write-Host "  WARNING (warn mode): $ciWhy. The sync goes on." -ForegroundColor Yellow }
  }
}
# Card land-sync-reread: the CI wait can take 20 minutes, and a run can start in it. Read the open runs again right before the sync.
# Any non-zero exit holds the sync (fail closed): an open run, a torn lock, a run store that cannot be read, or a reader that did not start.
$runHold = ''
if ($syncWanted -and -not $ciHold) {
  # Exit 0 alone is not proof that the reader ran (a reader that loaded and did nothing also exits 0): only its own "no open run" line lets the sync go on.
  $runsOut = node (Join-Path $PSScriptRoot 'land-wrap.mjs') --open-runs
  $runsCode = $LASTEXITCODE
  $runsLast = "$($runsOut | Select-Object -Last 1)".Trim()
  if ($runsCode -or $runsLast -ne 'no open run') {
    $runHold = if ($runsLast -and $runsCode) { $runsLast } elseif ($runsCode) { "the open runs could not be read (exit $runsCode)" } else { 'the open runs reader gave no answer' }
  }
}
if ($syncWanted -and -not $ciHold -and -not $runHold) {
    # Always sync from a throwaway detached worktree of main, never from the primary checkout.
    # Other sessions share the primary checkout: on 2026-10-24 one switched it to a feature branch
    # mid-sync, and 8 of 10 synced hooks came from that branch while the cursor said main.
    # A worktree only this run uses cannot change under the copy. SYNC_MAIN_DETACHED=1 lets the
    # script accept a detached HEAD that sits exactly at main's commit; it then moves the sync
    # cursor like a run on main.
    # The path is unique per run: a fixed name could be left behind by a killed run and collide.
    $syncLeaf = "land-pr-sync-$Pr-$PID"
    $syncWt = Join-Path ([System.IO.Path]::GetTempPath()) $syncLeaf
    Step "sync ~/.claude through a temp worktree of main ($RepoPath stays on '$current')"
    $wtOk = $false
    try {
      git -C $RepoPath worktree prune 2>&1 | Out-Null
      git -C $RepoPath worktree add --detach $syncWt main 2>&1 | Out-Host
      if ($LASTEXITCODE) { Write-Host "  could not create the temp worktree; sync from main by hand" }
      else {
        $wtOk = $true
        Push-Location $syncWt
        try {
          $env:SYNC_MAIN_DETACHED = '1'
          $syncOut = & $gitBash scripts/sync-to-active.sh --changed
          $rc = $LASTEXITCODE
          $syncOut | Out-Host
          if ($rc -ne 0) { Write-Host "  sync exited $rc; run it by hand" }
          else {
            # main's own copy of the script decides. Show a skip line as printed, then let the cursor judge.
            $skip = $syncOut | Where-Object { "$_" -match 'Sync skipped' } | Select-Object -First 1
            if ($skip) { Write-Host "  main's sync script reported: $skip" }
          }
        }
        finally { Remove-Item Env:\SYNC_MAIN_DETACHED -ErrorAction SilentlyContinue; Pop-Location }
      }
    }
    finally {
      if ($wtOk -or (Test-Path $syncWt)) {
        # The sync script makes no link here, but --force deletes through one, so unlink first.
        # A link that stays keeps the temp worktree: no removal and no --force hint.
        $syncLinks = if (Test-Path -LiteralPath $syncWt) { Remove-WorktreeLinks -Path $syncWt } else { $null }
        if ($syncLinks -and ($syncLinks.Remaining.Count -or $syncLinks.Error)) {
          $syncNamed = if ($syncLinks.Remaining.Count) { $syncLinks.Remaining -join ', ' } else { $syncLinks.Error }
          Write-Host "  kept temp worktree $syncWt`: link not removed ($syncNamed)"
        } else {
          git -C $RepoPath worktree remove --force $syncWt 2>&1 | Out-Null
          if (Test-Path $syncWt) {
            # git can drop the registration and leave the directory. Delete it only when git no longer
            # lists it AND it is provably our own temp directory.
            $listed = @(git -C $RepoPath worktree list --porcelain | Where-Object { $_ -like 'worktree *' } |
              ForEach-Object { Split-Path $_.Substring(9) -Leaf }) -contains $syncLeaf
            $full = [System.IO.Path]::GetFullPath($syncWt)
            $tmpRoot = [System.IO.Path]::GetFullPath([System.IO.Path]::GetTempPath())
            $ownsIt = $full.StartsWith($tmpRoot, [StringComparison]::OrdinalIgnoreCase) -and (Split-Path $full -Leaf).StartsWith('land-pr-sync-')
            if (-not $listed -and $ownsIt) { Remove-Item -LiteralPath $full -Recurse -Force -ErrorAction SilentlyContinue }
          }
          if (Test-Path $syncWt) { Write-Host "  could not remove temp worktree $syncWt; run: git -C $RepoPath worktree remove --force $syncWt" }
        }
      }
    }
}
# Hard sync line: the proof is the cursor, not the exit code. Judged here, inside the held section; printed after LANDED.
$syncStatus = $null
if ($syncWanted) {
  $syncStatus = Get-SyncStatus
  if ($syncStatus.Ok) { $done.Add('synced via temp worktree') }
}
} finally { Exit-LandLock }   # release right after the cursor check, before cleanup, on every exit path

# 5. Cleanup: worktree, local branch, remote branch
# A worktree's .claude/cache/ is gitignored, so `git status --porcelain` does not see the PR's e2e
# evidence there and removing the worktree would delete it. Copy it out first. Self-contained: it
# uses no script-level variable and never throws; a failure is reported in the result.
function Save-E2eArtifacts([string]$Source, [string]$Destination) {
  $copied = 0; $skipped = 0; $conflicts = [System.Collections.Generic.List[string]]::new(); $errors = [System.Collections.Generic.List[string]]::new()
  try {
    if (Test-Path -LiteralPath $Source -PathType Container) {
      $root = (Get-Item -LiteralPath $Source).FullName.TrimEnd('\', '/')
      foreach ($file in @(Get-ChildItem -LiteralPath $root -Recurse -File -Force)) {
        $rel = $file.FullName.Substring($root.Length).TrimStart('\', '/')
        try {
          $target = Join-Path $Destination $rel
          if (Test-Path -LiteralPath $target -PathType Leaf) {
            $same = ((Get-Item -LiteralPath $target).Length -eq $file.Length) -and
              ((Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash -eq (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash)
            if ($same) { $skipped++ } else { $conflicts.Add($rel) }
          } else {
            New-Item -ItemType Directory -Force -Path (Split-Path $target -Parent) | Out-Null
            [System.IO.File]::Copy($file.FullName, $target, $false)
            $copied++
          }
        } catch { $errors.Add("${rel}: $($_.Exception.Message)") }
      }
    }
  } catch { $errors.Add($_.Exception.Message) }
  [pscustomobject]@{
    Copied    = $copied
    Skipped   = $skipped
    Conflicts = [string[]]$conflicts.ToArray()
    Error     = if ($errors.Count) { $errors -join '; ' } else { $null }
  }
}

# Card land-held-defer. Get-WorktreeHold: $null when the worktree folder can be renamed (nothing holds it), else the reason text.
# It locks the worktree for the probe, renames the folder away and back, retries for $RetrySeconds, and unlocks the lock it took.
function Get-WorktreeHold([string]$RepoPath, [string]$Path, [int]$RetrySeconds) {
  $probe = "$Path.held-probe"
  # A move onto an existing folder would nest the worktree inside it.
  if (Test-Path -LiteralPath $probe) { return "a leftover $probe exists: remove or rename it by hand" }
  $deadline = [DateTime]::UtcNow.AddSeconds($RetrySeconds)
  # A lock that fails is somebody else's lock (a session, an agent, the reaper): never unlock it.
  git -C $RepoPath worktree lock $Path 2>&1 | Out-Null
  if ($LASTEXITCODE) { return 'git worktree lock failed (it is locked already)' }
  $unlock = $true
  try {
    while ($true) {
      $reason = $null
      # Directory.Move is one rename or nothing. Never Move-Item: on "access denied" (a holder in a subfolder) it moves file by file and
      # walks the junctions into other checkouts.
      try { [System.IO.Directory]::Move($Path, $probe) } catch { $reason = ($_.Exception.Message -split "`r?`n")[0] }
      if (-not $reason) {
        $back = $false
        for ($k = 0; $k -lt 10 -and -not $back; $k++) {
          try { [System.IO.Directory]::Move($probe, $Path); $back = $true } catch { Start-Sleep -Seconds 1 }
        }
        if (-not $back) {
          $unlock = $false   # the lock keeps a later prune from dropping the registration
          throw "the probe renamed $Path to $probe and could not rename it back: rename it by hand, then run git worktree unlock $Path"
        }
        return $null
      }
      if ([DateTime]::UtcNow -ge $deadline) { return $reason }
      Start-Sleep -Seconds 1
    }
  } finally { if ($unlock) { git -C $RepoPath worktree unlock $Path 2>&1 | Out-Null } }
}
# Write-ReaperMarker: ~/.claude/state/reaper/pending/<leaf>.json ($env:CCV3_REAPER_STATE replaces the state folder; tests use it). Returns the file.
function Write-ReaperMarker([string]$Leaf, $Data) {
  $dir = if ($env:CCV3_REAPER_STATE) { $env:CCV3_REAPER_STATE } else { Join-Path $HOME '.claude\state\reaper' }
  $pending = Join-Path $dir 'pending'
  New-Item -ItemType Directory -Force -Path $pending | Out-Null
  $file = Join-Path $pending "$Leaf.json"
  ($Data | ConvertTo-Json -Compress) | Set-Content -LiteralPath $file -Encoding utf8
  $file
}

# The merge and the sync are done and the lock is released. A cleanup failure (for example 'Permission denied' on a
# worktree that holds a copied node_modules) is a warning: it never changes the exit code and never blocks the next lander.
try {
$wtLines = git -C $RepoPath worktree list --porcelain
$wtPath = $null; $primaryOnBranch = $false; $deferred = $false
for ($i = 0; $i -lt $wtLines.Count; $i++) {
  if ($wtLines[$i] -eq "branch refs/heads/$branch") { $wtPath = ($wtLines[$i - 2] -replace '^worktree ', '') }
}
# The first porcelain entry is the primary checkout. Never walk or remove it: its tree holds the
# junctions of other sessions' worktrees (.claude\worktrees\*), and git cannot remove a main worktree.
$mainWt = @($wtLines | Where-Object { $_ -like 'worktree *' } | Select-Object -First 1)
$normWt = { param($p) [IO.Path]::GetFullPath(($p -replace '^worktree ', '')).TrimEnd('\', '/') }
if ($wtPath -and $mainWt.Count -and ((& $normWt $wtPath) -ieq (& $normWt $mainWt[0]))) {
  Write-Host "  kept primary checkout $wtPath (it is on $branch; no link cleanup, no removal)"
  $wtPath = $null
  $primaryOnBranch = $true
}
if ($wtPath) {
  $dirty = git -C $wtPath status --porcelain 2>$null
  if ($LASTEXITCODE -or $dirty) {
    Write-Host "  kept worktree $wtPath (it has uncommitted changes or cannot be read)"
  } else {
    # Save the e2e evidence before the worktree goes. The PR is already merged, so this never calls
    # Fail: any problem keeps the worktree and says why.
    $saveProblem = $null
    try {
      $e2eDest = Join-Path $RepoPath ".claudedocs\e2e-pr$Pr"
      $saved = Save-E2eArtifacts -Source (Join-Path $wtPath '.claude\cache\e2e') -Destination $e2eDest
      if ($saved.Error) { $saveProblem = $saved.Error }
      elseif ($saved.Conflicts.Count) { $saveProblem = "different files already saved in .claudedocs\e2e-pr${Pr}: $($saved.Conflicts -join ', ')" }
      elseif ($saved.Copied -gt 0) { $done.Add("saved $($saved.Copied) e2e files to .claudedocs\e2e-pr$Pr") }
    } catch { $saveProblem = $_.Exception.Message }
    if ($saveProblem) {
      Write-Host "  kept worktree $wtPath`: e2e artifacts not saved ($saveProblem)"
    } else {
      # Card land-held-defer: a process that stands in the folder (a builder shell) makes Windows refuse the delete, and git then leaves
      # an empty folder with the branch gone. Probe first, before the links go: a held worktree keeps them. A held folder, or a failed
      # remove, is deferred: the worktree stays registered and a marker tells CCv3-Worktree-Reaper to retry it every hour.
      $heldRetry = 60; if ($env:CCV3_LAND_HELD_RETRY_SEC -match '^\d+$') { $heldRetry = [int]$env:CCV3_LAND_HELD_RETRY_SEC }
      $headSha = "$(git -C $wtPath rev-parse HEAD 2>$null)".Trim()
      $holdReason = Get-WorktreeHold -RepoPath $RepoPath -Path $wtPath -RetrySeconds $heldRetry
      $deferReason = $null
      if ($holdReason) { $deferReason = "the folder is held: $holdReason" }
      else {
        # Unlink every junction and symlink first; git would delete through them (see Remove-WorktreeLinks).
        # Tracked symlinks are left to git (it removes them as files). -TestFailUnlink is
        # TEST-ONLY: when set, every unlink fails, so a test can reach the "link not removed" branch.
        $tracked = Get-TrackedSymlinkPaths -Worktree $wtPath
        $failUnlink = { param($info) throw 'unlink failure injected by -TestFailUnlink' }
        $links = if ($tracked.Error) { [pscustomobject]@{ Removed = @(); Remaining = @(); Error = "cannot list tracked symlinks: $($tracked.Error)" } }
          elseif ($TestFailUnlink) { Remove-WorktreeLinks -Path $wtPath -SkipPaths $tracked.Paths -Delete $failUnlink }
          else { Remove-WorktreeLinks -Path $wtPath -SkipPaths $tracked.Paths }
        if ($links.Remaining.Count -or $links.Error) {
          $named = if ($links.Remaining.Count) { $links.Remaining -join ', ' } else { $links.Error }
          Write-Host "  kept worktree $wtPath`: link not removed ($named)"
        } else {
          if ($links.Removed.Count) { $done.Add("unlinked $($links.Removed.Count) link(s) in the worktree") }
          git -C $RepoPath worktree remove $wtPath 2>&1 | Out-Host
          if ($LASTEXITCODE -eq 0) { $done.Add("removed worktree $wtPath") } else { Write-Host "  could not remove worktree $wtPath"; $deferReason = 'git worktree remove failed' }
        }
      }
      if ($deferReason) {
        # An unread list is not "gone": the folder may still hold its links, so it counts as registered.
        $listed = @(git -C $RepoPath worktree list --porcelain)
        $registered = ($LASTEXITCODE -ne 0) -or [bool]($listed -like 'worktree *' | Where-Object { (& $normWt $_) -ieq (& $normWt $wtPath) })
        $deferred = $registered   # a branch stays only while a worktree holds it
        # The reaper scans only <CCv3 primary>\.claude\worktrees and takes a head it finds in main (its own test: an ancestor, or
        # every `git cherry` line is "-"), so promise a retry only then. Never decide from -Method: a web squash leaves it at merge.
        $scanned = $isCcv3Repo -and ((& $normWt (Split-Path $wtPath -Parent)) -ieq (& $normWt (Join-Path $RepoPath '.claude\worktrees')))
        $inMain = $false
        foreach ($ref in 'main', "$Remote/main") { git -C $RepoPath merge-base --is-ancestor $headSha $ref 2>$null; if ($LASTEXITCODE -eq 0) { $inMain = $true } }
        if (-not $inMain) {
          $cherry = @(git -C $RepoPath cherry main $headSha 2>$null)
          $inMain = ($LASTEXITCODE -eq 0) -and -not ($cherry -notlike '-*')
        }
        if (-not $registered) {
          Write-Host "  kept folder $wtPath ($deferReason): it is no longer registered as a worktree. Delete it by hand."
          $done.Add("kept unregistered folder $wtPath")
        } elseif (-not $inMain -or -not $scanned) {
          # Never print a plain remove: it deletes through the junctions the held folder still has. -CleanupOnly unlinks them first.
          $where = if ($isCcv3Repo) { '' } else { " -Repo $Repo -RepoPath '$RepoPath'" }
          Write-Host "  kept worktree $wtPath ($deferReason): the reaper cannot take it, so remove it by hand once nothing holds it: pwsh -NoProfile -File '$PSCommandPath' -Pr $Pr -CleanupOnly -NoSync$where (it unlinks the links first)"
          $done.Add("kept worktree $wtPath")
        } else {
          $markerFile = Write-ReaperMarker -Leaf (Split-Path $wtPath -Leaf) -Data ([ordered]@{ path = $wtPath; branch = $branch; pr = $Pr; head = $headSha; at = (Get-Date -Format 'o'); reason = $deferReason })
          $when = if ($deferReason -match 'lock failed') { 'retries it once the lock is gone' } else { 'retries it every hour' }
          Write-Host "  DEFERRED worktree $wtPath ($deferReason): it stays registered and CCv3-Worktree-Reaper $when, and removes it only when its MODE file says apply (marker $markerFile). The local branch stays: after the folder is gone, run git branch -d $branch"
          $done.Add("deferred worktree cleanup $wtPath to the reaper")
        }
      }
    }
  }
}
if ($TestSwitchPrimary) { git -C $RepoPath checkout -q $branch 2>&1 | Out-Null }   # TEST-ONLY: another session switches the primary here
if ($deferred) {
  Write-Host "  kept local $branch (its worktree folder is kept)"   # never delete the local branch while its worktree is held; the merged remote branch still goes
} elseif (git -C $RepoPath branch --list $branch) {
  git -C $RepoPath branch -d $branch 2>&1 | Out-Host
  if ($LASTEXITCODE -eq 0) { $done.Add("deleted local $branch") } else { Write-Host "  kept local $branch (git branch -d refused)" }
}
$remoteRef = git -C $RepoPath ls-remote --heads $Remote $branch
# Re-read the primary's branch: another session may have switched it to $branch since the first check.
if ((git -C $RepoPath branch --show-current) -eq $branch) { $primaryOnBranch = $true }
if ($remoteRef -and $primaryOnBranch) {
  # git branch -d refuses a checked-out branch. Deleting the remote one would leave the primary on a branch the remote no longer has.
  Write-Host "  kept $Remote/$branch (the primary checkout is on it): switch the primary to main and delete the branch: git switch main; git branch -d $branch; git push $Remote --delete $branch"
} elseif ($remoteRef) {
  pwsh -File $gitSafe -C $RepoPath push $Remote --delete $branch 2>&1 | Out-Host
  if ($LASTEXITCODE -eq 0) { $done.Add("deleted $Remote/$branch") } else { Write-Host "  could not delete $Remote/$branch" }
}
} catch {
  # "and synced" only when the cursor check passed (not under -NoSync, not when unconfirmed).
  $cleanupWarn = "WARNING: cleanup did not finish ($($_.Exception.Message)). #$Pr is merged$(if ($syncStatus -and $syncStatus.Ok) { ' and synced' }); remove the worktree and branches by hand."
  Write-Host $cleanupWarn -ForegroundColor Yellow
  $done.Add($cleanupWarn)
}

Write-Host "LANDED #${Pr}: $($done -join '; ')" -ForegroundColor Green
if ($ciHold) { Write-Host "SYNC HELD: $ciHold. The sync cursor is unchanged. Fix main (or revert the merge), then sync by hand from a detached worktree of main (SYNC_MAIN_DETACHED=1, Git Bash) once CI is green." -ForegroundColor Red }
if ($runHold) {
  # No cursor verdict: the sync did not run, so "confirmed" or "not confirmed, sync before anyone else lands" would both mislead.
  Write-Host "SYNC NOW pending: $runHold. The sync cursor is unchanged. After the run ends, sync by hand from a detached worktree of main (SYNC_MAIN_DETACHED=1, Git Bash)." -ForegroundColor Yellow
  exit 1
}
if ($syncStatus) {
  $short = { param($s) if ($s) { $s.Substring(0, [Math]::Min(8, $s.Length)) } else { 'missing' } }
  if ($syncStatus.Ok) { Write-Host "SYNC CONFIRMED: cursor $(& $short $syncStatus.Cursor) equals main" -ForegroundColor Green }
  else {
    $cursorText = if ($syncStatus.Error) { "unreadable ($($syncStatus.Error))" } else { & $short $syncStatus.Cursor }
    Write-Host "NOT confirmed synced: cursor $cursorText main $(& $short $syncStatus.Main). The merge already happened; only the sync is open. Sync by hand from a detached worktree of main (SYNC_MAIN_DETACHED=1, Git Bash) before anyone else lands." -ForegroundColor Red
    exit 1
  }
}
