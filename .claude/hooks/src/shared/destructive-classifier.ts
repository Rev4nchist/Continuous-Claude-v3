/**
 * Destructive-command classifier (pure, no side effects).
 *
 * Split out of destructive-command-guard.ts on 2026-09-23 so permission-auto-allow can
 * ask the same question ("is this command destructive?") without importing the guard,
 * whose module auto-runs main() on import. The guard re-exports everything here, so
 * existing imports from destructive-command-guard.js keep working.
 */

// Each pattern is HIGH blast radius (irreversible / large scope) and chosen to
// avoid matching the safe everyday form (e.g. recursive rm only, not `rm -f file`;
// force-push only, not plain push; DB drops only inside a DB-CLI invocation).
import { EAS_PATTERN, isOutwardEasCommand, namesOutwardEas } from './eas-command.js';
import { blankDocHeredocBody } from './doc-heredoc.js';
import { Script } from 'node:vm';
import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';

export interface DPattern { name: string; re: RegExp; }

/**
 * A long option and every prefix of it down to `min` chars, as a regex source: abbrev('force', 3) is
 * `for(?:c(?:e)?)?`. git parse-options accepts any unique prefix (`git clean --fo` is --force, R4).
 * `min` is the shortest prefix no other option of that subcommand shares.
 */
const abbrev = (word: string, min: number): string =>
  word.slice(0, min) + [...word.slice(min)].reduceRight((rest, c) => `(?:${c}${rest})?`, '');
// Each git subcommand has its own `[^;&|\n]*` scan, so the flag may sit anywhere after the subcommand.
const gitFlag = (sub: string, flags: string): RegExp => new RegExp(String.raw`\bgit\s+${sub}\b[^;&|\n]*\s(?:${flags})`, 'i');
// `git checkout` long options git rejects together with a pathspec, so they can only switch or create a
// branch (B2, F2). -b/-B are short options and never reach this list. Every other long option
// (--guess, --recurse-submodules, --overwrite-ignore, --patch ...) is accepted before a path and asks.
const CHECKOUT_SWITCH_OPTIONS = String.raw`(?:track|no-track|detach|orphan)`;

export const DESTRUCTIVE_PATTERNS: DPattern[] = [
  // filesystem — recursive deletion only (single-file `rm -f x` is allowed).
  // The flag may sit ANYWHERE after rm (`rm -f -r x`, `rm build -rf`, F04). It must be a SHORT
  // cluster containing r/R (-r, -rf, -fr) OR the long --recursive — NOT any long flag that
  // merely contains the letter r (round-2 FP fix: `rm --force` / `--verbose` /
  // `--interactive` are single-file deletes and must stay allowed). `(?<![-\w])` keeps
  // `docker run --rm -it` out; `(?=\s)` keeps `$(echo rm) -rf` an accepted gap. One bounded scan:
  // the old `(?:\s+-{1,2}[^\s]+)*` split `--a` two ways and took 4 s on 28 repeats (F16).
  { name: 'recursive rm', re: /(?<![-\w])rm(?=\s)[^;&|\n]*?\s(?:-[a-zA-Z]*[rR][a-zA-Z]*|--recursive)\b/i },
  { name: 'find -delete', re: /\bfind\b[^&|;]*-delete\b/i },
  { name: 'find -exec(dir) rm', re: /\bfind\b[^&|;]*-exec(?:dir)?\s+rm\b/i },
  // bulk delete via xargs — e.g. `find … | xargs rm`. Catches the non-recursive
  // form too (plain `xargs rm`), which the recursive-rm pattern alone misses.
  { name: 'xargs rm', re: /\bxargs\b[^|&;]*\brm\b/i },
  // rsync --delete removes dest files absent from source; with an empty/sparse source
  // it wipes the destination tree. Only the --delete* variants are gated.
  { name: 'rsync --delete', re: /\brsync\b[^&|;]*--delete(-\w+)?\b/i },
  { name: 'dd to/from device', re: /\bdd\s+[^&|;]*\b(if|of)=/i },
  { name: 'mkfs', re: /\bmkfs(\.\w+)?\b/i },
  // shred/wipefs/blkdiscard are bare verbs — anchor to a command POSITION (start,
  // or after a separator) so the word as an ARGUMENT (`echo shred`, `grep -r shred .`)
  // does NOT false-trigger (round-2 FP fix).
  { name: 'shred', re: /(?:^|[;&|(]|&&|\|\|)\s*(?:sudo\s+)?shred\b/i },
  { name: 'wipefs (disk signature wipe)', re: /(?:^|[;&|(]|&&|\|\|)\s*(?:sudo\s+)?wipefs\b/i },
  { name: 'blkdiscard (device discard)', re: /(?:^|[;&|(]|&&|\|\|)\s*(?:sudo\s+)?blkdiscard\b/i },
  { name: 'truncate to zero', re: /\btruncate\s+-s\s*0\b/i },
  { name: 'write to block device', re: /(?:>|of=)\s*\/dev\/(sd|nvme|disk|hd)/i },
  // Windows cmd recursive/force delete (also reached via the `cmd /c …` wrapper).
  // rmdir /s is the Windows recursive form; POSIX `rmdir foo` (empty-dir only) has
  // no /s and stays allowed.
  { name: 'rd/rmdir /s (recursive)', re: /\b(?:rd|rmdir)\b[^&|;]*\s\/s\b/i },
  { name: 'del /f|/s (force/recursive)', re: /\bdel\b[^&|;]*\s\/[fs]\b/i },
  // git — history rewrite / working-tree or remote destruction
  // --hard anywhere after reset (`git reset HEAD~3 --hard`, `git reset -q --hard`, F05).
  // Abbreviations count (`--har`, R4).
  { name: 'git reset --hard', re: gitFlag('reset', String.raw`--${abbrev('hard', 1)}\b`) },
  // Force push: --force, a short cluster with f (-f, -uf, -fu), or a +refspec (`origin +main`, F05).
  // `--for` and longer (R4): --follow-tags shares `--fo`. --force-with-lease matches at the `-` boundary.
  { name: 'git push --force', re: new RegExp(String.raw`\bgit\s+push\b[^&|;]*(?:--${abbrev('force', 3)}\b|\s-[a-zA-Z]*f[a-zA-Z]*\b|\s\+\S)`, 'i') },
  { name: 'git push --delete', re: /\bgit\s+push\b[^&|;]*(--delete|\s-d\b)/i },
  { name: 'git push --mirror', re: /\bgit\s+push\b[^&|;]*--mirror\b/i },
  // colon-refspec remote delete: `git push origin :branch`. The leading SPACE before
  // the colon distinguishes it from `src:dst` (a normal push to a remote branch).
  { name: 'git push :refspec delete', re: /\bgit\s+push\b[^&|;]*\s:[^\s]/i },
  // One bounded scan (F16: the old `(?:\s+-{1,2}[^\s]+)*` backtracked exponentially on `--a` runs).
  // `--f` and longer (R4): --force is the only clean option that starts with f.
  { name: 'git clean -f', re: gitFlag('clean', String.raw`--${abbrev('force', 1)}\b|-[a-zA-Z]*f`) },
  // Anywhere after checkout (`git checkout main -- src`, F05): a bare `--`; a path that starts with `.`
  // (`.`, `./src`, `../x`: a ref name cannot start with a dot, R3); -f; and ANY long option outside the
  // branch-switch set (B2: --no-overlay, --quiet, --merge, --conflict=x restore files). This covers every
  // abbreviation too (R4: `--forc`, `--theirs`, `--pathspec-from-file`). An abbreviated switch (`--det`) asks.
  { name: 'git checkout discard', re: gitFlag('checkout', String.raw`--(?=\s|$)|\.|-[a-zA-Z]*f[a-zA-Z]*\b|--(?!${CHECKOUT_SWITCH_OPTIONS}(?=[\s=]|$))\w`) },
  // git restore discarding the WORKTREE (parity with `git checkout .`/`--`). `--staged`-only
  // (reversible unstage) and single-file `git restore file` are NOT gated (accepted).
  { name: 'git restore discard', re: /\bgit\s+restore\b[^&|;]*(--worktree\b|\s\.(?:\s|$))/i },
  { name: 'git switch --discard-changes', re: /\bgit\s+switch\b[^&|;]*--discard-changes\b/i },
  // case-SENSITIVE on the force letter so `git branch -d` (lowercase, merged-only,
  // safe) is NOT flagged — only `-D` / `-fD` / `--delete --force` (round-2 FP fix).
  { name: 'git branch -D', re: /\bgit\s+branch\s+(-D\b|--delete\s+--force|--force\s+--delete|-[a-zA-Z]*D[a-zA-Z]*\s)/ },
  // `git branch -f main abc123` moves a branch and drops the commits it pointed at (F05).
  // `--forc` and longer (R4): --format shares `--for`.
  { name: 'git branch -f (force move)', re: gitFlag('branch', String.raw`(?:-[a-zA-Z]*f[a-zA-Z]*|--${abbrev('force', 4)})\b`) },
  // `git checkout -B x main` and `git switch -C x main` reset an existing branch the same way (CR 299).
  // Case-SENSITIVE on the letter: lowercase -b / -c only create a new branch and stay allowed.
  { name: 'git checkout -B / switch -C (force reset a branch)', re: /\bgit\s+(?:checkout\b[^;&|\n]*\s-[a-zA-Z]*B[a-zA-Z]*\b|switch\b[^;&|\n]*\s(?:-[a-zA-Z]*C[a-zA-Z]*\b|--force-c(?:r(?:e(?:a(?:t(?:e)?)?)?)?)?\b))/ },
  { name: 'git worktree remove --force', re: /\bgit\s+worktree\s+remove\b[^&|;]*(--force|\s-f\b)/i },
  { name: 'git submodule deinit -f', re: /\bgit\s+submodule\s+deinit\b[^&|;]*(--force|\s-f\b)/i },
  // bare `git rebase` rewrites history, but the recovery subcommands UNDO / continue an
  // in-progress rebase and must not be gated (round-2 FP fix).
  { name: 'git rebase', re: /\bgit\s+rebase\b(?!\s+(--abort|--continue|--skip|--quit|--edit-todo|--show-current-patch)\b)/i },
  { name: 'git stash clear/drop', re: /\bgit\s+stash\s+(clear|drop)\b/i },
  // `git stash -u` / `--include-untracked` / `--all` sweeps UNTRACKED files out of the
  // working tree; they come back only if someone finds and pops that stash. On 2026-09-17
  // this emptied a pre-demo FourthBot artifacts folder (45 files), recovered only because the
  // stash survived. Plain `git stash` (tracked changes) and pop/apply/list stay allowed.
  { name: 'git stash -u (sweeps untracked files)', re: /\bgit\s+stash\b(?!\s+(?:list|show|pop|apply|branch|drop|clear|create|store)\b)[^&|;]*\s(?:-u|--include-untracked|-a|--all)\b/i },
  { name: 'git update-ref -d', re: /\bgit\s+update-ref\s+-d\b/i },
  { name: 'git reflog expire', re: /\bgit\s+reflog\s+expire\b/i },
  { name: 'git gc --prune', re: /\bgit\s+gc\b[^&|;]*--prune/i },
  { name: 'git filter-branch/repo', re: /\bgit\s+filter-(branch|repo)\b/i },
  // docker — volume/image/system destruction
  { name: 'docker prune', re: /\bdocker\s+(system|volume|network|container|image)\s+prune\b/i },
  { name: 'docker volume rm', re: /\bdocker\s+volume\s+rm\b/i },
  { name: 'docker force rm', re: /\bdocker\s+(rm|rmi)\s+[^&|;]*(--force|-f\b|-\w*f\b)/i },
  // `docker compose down -v` deletes the project's named volumes (F05).
  // `down` is a whole word (`-f down.yml` is a file, R5). The lookahead takes the FIRST down and the
  // backreference consumes it atomically, so a failed `-v` scan never retries a later down (two greedy
  // scans around down were cubic on `docker compose down` x500). A -v after any down is after the first.
  { name: 'docker compose down --volumes', re: /\bdocker(?:-compose|\s+compose)\b(?=([^;&|\n]*?\sdown(?=\s|$)))\1[^;&|\n]*\s(?:-v|--volumes)\b/i },
];

// Fabric guards (skill-intake-fabric Phase 1). Suspend, resume, resize or delete of a capacity stops,
// bills or removes every workload on it; a bulk PUT to dataAccessRoles replaces ALL OneLake roles.
// REST calls carry the URL in QUOTES, which stripQuotedStrings() blanks, so these patterns run on the
// raw command SEGMENTS (quotes kept, split on ; & | and newlines). Each must START with the command, after
// zero or more lead-ins, so an echo, a commit message or a grep that only names the URL never matches.
// Lead-ins: VAR=x, `$x =`, `[void]`, `(`, `{`, `try {`, `if (...) {`, `ForEach-Object {`, `&`, sudo.
// A VAR=x value runs to the next whitespace: if it could stop early, `x=/nohup` also split into `x=/` and
// the `nohup` item, and a run of those took exponential time (found in the round-2 C1 audit).
const LEAD_ITEM = String.raw`(?:[A-Za-z_]\w*=\S*(?=\s|$)|\$\w+\s*=|\[\w+\]|\(|\{|\)|&|\.|sudo|time(?=\s|\()|nohup|call|(?:try|else|finally|do|ForEach-Object|ForEach|Where-Object|%)\s*\{|(?:if|elseif|foreach|while|switch)\s*\((?:[^()]|\([^()]*\))*\)\s*\{)`;
const SEG_START = String.raw`^\s*(?:${LEAD_ITEM}\s*)*`;
const HTTP_CLIENT = String.raw`(?:az(?:\.cmd|\.exe)?\s+rest|fab(?:\.exe)?\s+api|curl(?:\.exe)?|Invoke-RestMethod|Invoke-WebRequest|Invoke-AzRestMethod|irm|iwr)\b`;
// The HTTP method, any spelling: --method x, --request x, -X x, -m x, -Method x, -Method:x, -CustomMethod x, -Meth x.
const methodIs = (verbs: string): string =>
  String.raw`(?=.*(?:(?:--method|--request|-(?:Custom)?Meth\w*)[\s=:]+["']?(?:${verbs})\b|\s-[Xm]\s*["']?(?:${verbs})\b))`;
// An ARM capacity resource itself (not a subpath such as /skus), with or without a host, trailing slash allowed.
// The host part cannot span another host name: `(?:(?!management\.azure\.com)\S)*` stops at the next one. A match that
// started at an earlier host name also matches from the later one, so no match is lost, and a token with k copies of the
// host costs k short scans, not k scans of the whole token (card guard-split-word: a 25 KB token took 8.7 s).
const CAPACITY_RESOURCE = String.raw`.*(?:Microsoft\.(?:Fabric|PowerBIDedicated)/|management\.azure\.com(?:(?!management\.azure\.com)\S)*/)capacities/[^/\s"'?#]+/?(?:[?#"'\s]|$)`;
// One table, two readings. \`re\` is anchored at a segment start (the parser path). \`head\` and \`tail\` feed the
// raw-text backstop (card guard-comment-quote): head is the program words, tail what must follow on the same line.
// `need` is a lowercase literal that every match of the row holds (card guard-split-word). The backstop skips a line view
// without it, so a long padded line costs a substring search per row, not a regex run per row and view.
// `reHead` is the head of `re` when the parser path reads more than the backstop (card reaper-apply-guard: a bare script path runs a script, but a `cat` of it must stay allowed).
interface SegmentPattern extends DPattern { head: string; tail: string; flags: string; need: string; reHead?: string; }
// Card reaper-apply-guard: a program path before a word. A quoted path may hold blanks; an unquoted one holds none, so a word in front of it is not part of it.
// TOKCH is one character of an unquoted path word. An unquoted path starts only at a word start (the lookbehind), and it never crosses a separator, a quote or `=`.
// So each character is scanned once per row, however many `/`, `.`, `(` or `call` a padded line holds (seat re-review 12-13: a run of slashes took 10 s).
const TOKCH = String.raw`[^\s"';&|(){}=,\x60<>]`;
const PROG = String.raw`(?:"[^"\n]*[\\/]|'[^'\n]*[\\/]|(?<!${TOKCH})${TOKCH}*[\\/])?`;
// The same for a script argument: also a bare opening quote with no path (`"reap-worktrees.mjs"`).
const SCRIPT_PATH = String.raw`(?:"[^"\n]*[\\/]|'[^'\n]*[\\/]|["']|(?<!${TOKCH})${TOKCH}*[\\/])?`;
const WRAPPER_LAUNCH = String.raw`(?:(?:pwsh|powershell)(?:\.exe)?["']?\s+(?:[^\s"']+\s+){0,10}|[&.]\s*|\.[\\/])`;
const WRAPPER_NAME = String.raw`scheduled-worktree-reaper(?:\.ps1)?["']?(?=\s|$)`;
// A bare path (no launcher) runs the script only as a whole command: a path with a separator, then the end of the statement, a closer, or a dash parameter.
// A text line that starts with the path and goes on in words (a heredoc or commit body line: `.claude/scripts/.../scheduled-worktree-reaper.ps1 now logs`) is no command.
const BARE_PATH = String.raw`(?:"[^"\n]*[\\/]|'[^'\n]*[\\/]|(?<!${TOKCH})${TOKCH}*[\\/])`;
const BARE_NAME = String.raw`scheduled-worktree-reaper(?:\.ps1)?["']?(?=\s*(?:$|[)}\]])|\s+-)`;
const row = (name: string, head: string, tail = '', flags = 'i', need = '', reHead = head): SegmentPattern =>
  ({ name, head, tail, flags, need, reHead, re: new RegExp(SEG_START + reHead + tail, flags) });
export const SEGMENT_PATTERNS: SegmentPattern[] = [
  row('Fabric capacity suspend/resume/resize/delete', String.raw`az(?:\.cmd|\.exe)?\s+fabric\s+capacity\s+(?:suspend|resume|update|delete)\b`, '', 'i', 'capacity'),
  row('Az.Fabric capacity cmdlet (suspend/resume/update/remove)', String.raw`(?:Suspend|Resume|Update|Remove)-AzFabricCapacity\b`, '', 'i', 'azfabriccapacity'),
  // az resource on a capacity: delete, update (--set sku...), create (PUT), invoke-action suspend|resume.
  row('az resource change of a Fabric capacity', String.raw`az(?:\.cmd|\.exe)?\s+resource\s+(?:delete|update|create|invoke-action)\b`,
    String.raw`.*Microsoft\.(?:Fabric|PowerBIDedicated)/capacities`, 'i', 'capacities'),
  // Fabric CLI verbs that act on a capacity path (.capacities/<name>.Capacity). Case-sensitive on purpose.
  row('Fabric CLI capacity stop/start/set/rm/create', String.raw`fab(?:\.exe)?\s+(?:stop|start|set|rm|create)\b`,
    String.raw`.*(?:\.capacities[\\/]|\.Capacity(?:["'\s]|$))`, '', 'capacit'),
  row('Fabric capacity suspend/resume via REST', HTTP_CLIENT, String.raw`.*/capacities/[^/\s"'?#]+/(?:suspend|resume)\b`, 'i', 'capacities'),
  // ARM PATCH, PUT or DELETE on the capacity resource itself changes its SKU or removes it. GET and subpaths stay allowed.
  row('Fabric capacity SKU change or delete via REST (PATCH/PUT/DELETE)', HTTP_CLIENT, methodIs('patch|put|delete') + CAPACITY_RESOURCE, 'i', 'capacities'),
  // PUT .../dataAccessRoles replaces EVERY OneLake role (DefaultReader too). A named role
  // (.../dataAccessRoles/<name>) and POST are not the bulk replace.
  row('OneLake bulk PUT dataAccessRoles (replaces ALL roles)', HTTP_CLIENT, methodIs('put') + String.raw`.*/dataAccessRoles/?(?:[?#"'\s]|$)`, 'i', 'dataaccessroles'),
  // Card reaper-apply-guard: the worktree reaper removes worktree folders, and only `--apply` makes it remove. A model never runs it applied, and never starts
  // the task that adds `--apply` itself when the MODE file says apply. The script path and the task name are usually QUOTED, so these rows live here (quotes kept),
  // not in DESTRUCTIVE_PATTERNS. Each row starts at a command position (SEG_START), so a message or a grep that only names the words never matches.
  // Not covered, named in the PR: the MODE file edited to apply, launchers (timeout, env, nice, npx node, pnpm exec), Start-Process -ArgumentList, globs and variables, a path
  // built at run time, schtasks /create or /change, the COM scheduler Run, a spawn from `node -e` or a script, a node option that takes a value word, and
  // `Get-ScheduledTask ... | Start-ScheduledTask` (the name and the verb stand in two pipeline segments).
  // Every scan is linear: an unquoted path starts at a word start and holds no blank or separator (TOKCH), a quoted path ends at its next quote, node options are at most
  // six words that start with a dash, and each tail stops at a separator (`[^;&|\n]*`), so a padded line costs one scan per row and the whole-line view never crosses a `;` or `&&`.
  row('worktree reaper run with --apply (removes worktree folders)',
    String.raw`${PROG}node(?:\.exe)?["']?\s+(?:-[^\s"']*\s+){0,6}${SCRIPT_PATH}reap-worktrees(?:\.mjs)?["']?(?=\s|$)`, String.raw`[^;&|\n]*\s["']?--apply["']?(?=[\s)}\]]|$)`, 'i', 'reap-worktrees'),
  row('schtasks /run of the worktree reaper task',
    String.raw`${PROG}schtasks(?:\.exe)?["']?(?=\s)`, String.raw`(?=[^;&|\n]*\s(?:/{1,2}|-)run(?:["'\s]|$))(?=[^;&|\n]*CCv3-Worktree-Reaper(?![\w-]))`, 'i', 'schtasks'),
  row('Start-ScheduledTask of the worktree reaper task',
    String.raw`${PROG}Start-ScheduledTask(?![\w-])`, String.raw`(?=[^;&|\n]*CCv3-Worktree-Reaper(?![\w-]))`, 'i', 'start-scheduledtask'),
  // The task runs this wrapper, which adds --apply itself when the MODE file says apply (and a MODE-file env override can force it): a model-run of the script asks too.
  row('worktree reaper task wrapper run (adds --apply when MODE says apply)',
    // The launcher is part of the head (pwsh or powershell with up to ten words, the call operator `&`, the dot operator `.`, or a `./` start), because the raw-text
    // backstop finds a head anywhere in a line: a bare path (`cat <path>`, `git diff -- <path>`, `Get-Content <path>`) is a read, not a run, and must stay allowed.
    // The parser path (`reHead`) has the command position and also takes the bare path: PowerShell runs `C:\x\scheduled-worktree-reaper.ps1` and `.claude\scripts\...` as typed.
    String.raw`${WRAPPER_LAUNCH}${SCRIPT_PATH}${WRAPPER_NAME}`, '', 'i', 'scheduled-worktree-reaper',
    String.raw`(?:${WRAPPER_LAUNCH}${SCRIPT_PATH}${WRAPPER_NAME}|${BARE_PATH}${BARE_NAME})`),
];
// The backstop's compiled form: where the program words first stand as a word, then the whole row from there.
const BACKSTOP = SEGMENT_PATTERNS.map((p) => ({
  name: p.name,
  need: p.need,
  find: new RegExp(String.raw`(?<![\w.-])(?:${p.head})`, p.flags),
  whole: new RegExp(String.raw`^(?:${p.head})${p.tail}`, p.flags),
}));
// PowerShell TOOL only. On the PowerShell tool a recursive delete is the command itself,
// unquoted, so it can be gated without the false-positive problem described below (which is
// about the Bash tool, where `Remove-Item` only ever appears inside a quoted payload). Aliases:
// ri, rm, rmdir, rd, del, erase. -r / -rec / -Recurse all abbreviate -Recurse.
export const POWERSHELL_PATTERNS: DPattern[] = [
  { name: 'PowerShell recursive delete (Remove-Item -Recurse)', re: /(?:^|[;|&({]|\s)(?:Remove-Item|ri|rm|rmdir|rd|del|erase)\b[^;|&\n]*\s-(?:r|rec|recurse)\w*\b/i },
  { name: 'PowerShell recursive delete ([IO.Directory]::Delete $true)', re: /\[(?:System\.)?IO\.Directory\]::Delete\([^)]*,\s*\$true\s*\)/i },
  // F06. A second argument that is not literally $false ($r, 1, (1 -eq 1)) can be true.
  { name: 'PowerShell [IO.Directory]::Delete with a recurse argument', re: /\[(?:System\.)?IO\.Directory\]::Delete\((?:[^(),;\n]|\([^()\n]*\))*,\s*(?!\$false\s*\))[^\s)]/i },
  // F06. A splat (`Remove-Item @p`) hides -Recurse inside a hashtable; the guard cannot see it.
  { name: 'PowerShell splatted delete (Remove-Item @args)', re: /(?<![\w-])(?:Remove-Item|ri|rm|rmdir|rd|del|erase)\b[^;|&\n]*\s@\w/i },
  // F06. A pipe into a delete removes every item the left side yields (parity with `xargs rm`).
  { name: 'PowerShell pipe into delete (| Remove-Item)', re: /\|\s*(?:Remove-Item|ri|rm|rmdir|rd|del|erase)\b/i },
];

// NOTE: DB drops are gated by namesDbDrop below (card guard-db-drop): a DB CLI program word plus a drop verb in the raw
// text asks. On the BASH tool, PowerShell
// Remove-Item TEXT is intentionally NOT gated here. A real `powershell -Command "..."` call on the
// Bash tool is: its payload is classified as PowerShell (2026-11-04). Their payload is inherently inside quotes, which
// stripQuotedStrings() removes, and the same keywords appear constantly in
// migration commit messages — gating them produces more false-positives than
// value. Those destructive paths stay covered by: the settings deny rule
// (neonctl *delete*), the per-tool safety rules (neonctl/kusto/databases skills),
// and the human confirm-first convention. This Bash guard owns UNQUOTED shell ops.

/**
 * Strip quoted-string CONTENTS so destructive keywords that live inside a
 * commit message, echo arg, or other string literal don't false-trigger
 * (e.g. `git commit -m "... git reset --hard ..."`). Best-effort, non-nested:
 * ONE pass over both quote styles, so a quote char inside the other style (`'"'`) is plain text
 * (F01: two passes let `echo '"'; rm -rf x; echo '"'` hide the rm). Bash: backslash escapes
 * inside "...", none inside '...'. Real destructive commands
 * are unquoted (`rm -rf build`, `git push --force`) so they still match.
 * NOTE: this strip is for the TOP-LEVEL scan only. A destructive op WRAPPED in
 * `bash -c "rm -rf /"` or hidden in a command substitution `"$(rm -rf x)"` /
 * `` "`rm -rf x`" `` is NO LONGER a blind spot (Phase 1b): classifyDestructive
 * separately recurses into executable payloads via parseExecutable, so those
 * match too — while quoted MESSAGE text (not at a command position, or in single
 * quotes) still does not false-trigger.
 */
// PowerShell quoting: backslash is NOT an escape (`"C:\repo\"` is a complete string);
// the escape character is the backtick, and '' is a literal quote inside '...'.
// Using bash rules here let `"C:\repo\" reset --hard` swallow the rest of the command.
// The first alternative is a TOP-LEVEL escape (`\'` in Bash, `` `' `` in PowerShell): it is kept as
// is, so an escaped quote never opens a string (H1: `echo \'; rm -rf x; echo \'` hid the rm).
const PS_QUOTED = /`.|"(?:[^"`]|`.)*"|'(?:[^']|'')*'/g;
const BASH_QUOTED = /\\.|"(?:[^"\\]|\\.)*"|'[^']*'/g;
const ESCAPE_CHARS = '\\`';

export function stripQuotedStrings(command: string, tool: string = 'Bash'): string {
  return command.replace(tool === 'PowerShell' ? PS_QUOTED : BASH_QUOTED, (m) => (ESCAPE_CHARS.includes(m[0]) ? m : m[0] + m[0]));
}

/** True when `text` leaves a quote open after the one-pass strip (a lone `"` or `'`). */
function hasOpenQuote(text: string, tool: string): boolean {
  return /["']/.test(text.replace(tool === 'PowerShell' ? PS_QUOTED : BASH_QUOTED, ''));
}

/**
 * Quote-aware parse of a shell command into the pieces bash would actually
 * EXECUTE, so the classifier can recurse into payloads stripQuotedStrings would
 * otherwise hide (the documented blind spot). Returns:
 *   - segments: top-level command segments, split on UNQUOTED ; && || | & and
 *     newlines (quotes preserved). A shell-wrapper (bash -c "...") is treated as
 *     real only when it BEGINS a segment, so "bash -c ..." text inside a
 *     -m "..." message (not at a segment start) is not mistaken for an invocation.
 *   - substitutions: contents of $(...) and `...` that bash WOULD run -- i.e.
 *     those NOT inside single quotes (top-level and double-quoted substitutions
 *     execute; single-quoted are literal). Catches the commit-message backtick
 *     incident class: git commit -m "... `rm -rf x` ...".
 * Best-effort + defensive; callers wrap this and fail OPEN on any error.
 */
export function parseExecutable(command: string): { segments: string[]; substitutions: string[] } {
  const segments: string[] = [];
  const substitutions: string[] = [];
  let seg = '';
  let inSingle = false;
  let inDouble = false;
  const n = command.length;
  let i = 0;
  const pushSeg = () => { const t = seg.trim(); if (t) segments.push(t); seg = ''; };

  while (i < n) {
    const c = command[i];
    const next = command[i + 1];

    if (inSingle) {
      seg += c;
      if (c === "'") inSingle = false;
      i++;
      continue;
    }
    if (inDouble) {
      if (c === '\\' && next !== undefined) { seg += c + next; i += 2; continue; }
      if (c === '"') { inDouble = false; seg += c; i++; continue; }
      if (c === '$' && next === '(') {
        const { inner, end } = readBalanced(command, i + 2, '(', ')');
        substitutions.push(inner);
        seg += command.slice(i, end); i = end; continue;
      }
      if (c === '`') {
        const { inner, end } = readBacktick(command, i + 1);
        substitutions.push(inner);
        seg += command.slice(i, end); i = end; continue;
      }
      seg += c; i++;
      continue;
    }
    // top level (unquoted)
    if (c === '\\' && next !== undefined) { seg += c + next; i += 2; continue; }
    if (c === "'") { inSingle = true; seg += c; i++; continue; }
    if (c === '"') { inDouble = true; seg += c; i++; continue; }
    if (c === '$' && next === '(') {
      const { inner, end } = readBalanced(command, i + 2, '(', ')');
      substitutions.push(inner);
      seg += command.slice(i, end); i = end; continue;
    }
    if (c === '`') {
      const { inner, end } = readBacktick(command, i + 1);
      substitutions.push(inner);
      seg += command.slice(i, end); i = end; continue;
    }
    if (c === ';' || c === '\n') { pushSeg(); i++; continue; }
    if ((c === '&' && next === '&') || (c === '|' && next === '|')) { pushSeg(); i += 2; continue; }
    // `&>` and `&>>` (stdout and stderr to a file) are one redirect operator, not a background cut.
    // A blank first, so `install&>log` reads as the word `install` and the redirect `&>log`.
    if (c === '&' && next === '>') { seg += i > 0 && !/\s/.test(command[i - 1]) ? ' &' : '&'; i++; continue; }
    if (c === '|' || c === '&') { pushSeg(); i++; continue; }
    seg += c; i++;
  }
  pushSeg();
  return { segments, substitutions };
}

/** Read until the matching close of a $(...) group (quote- and nesting-aware). */
function readBalanced(s: string, start: number, open: string, close: string): { inner: string; end: number } {
  let depth = 1;
  let i = start;
  let inS = false;
  let inD = false;
  while (i < s.length) {
    const c = s[i];
    if (inS) { if (c === "'") inS = false; i++; continue; }
    if (inD) { if (c === '\\') { i += 2; continue; } if (c === '"') inD = false; i++; continue; }
    if (c === "'") { inS = true; i++; continue; }
    if (c === '"') { inD = true; i++; continue; }
    if (c === '$' && s[i + 1] === open) { depth++; i += 2; continue; }
    if (c === open) { depth++; i++; continue; }
    if (c === close) { depth--; if (depth === 0) return { inner: s.slice(start, i), end: i + 1 }; i++; continue; }
    i++;
  }
  return { inner: s.slice(start), end: s.length };
}

/** Read until the matching closing backtick. */
function readBacktick(s: string, start: number): { inner: string; end: number } {
  let i = start;
  while (i < s.length) {
    if (s[i] === '\\') { i += 2; continue; }
    if (s[i] === '`') return { inner: s.slice(start, i), end: i + 1 };
    i++;
  }
  return { inner: s.slice(start), end: s.length };
}

// A shell-wrapper at a COMMAND POSITION: a segment that, after optional launchers and
// VAR= prefixes, begins with a shell interpreter invoked with an exec
// flag whose flag-cluster ends in the exec letter (-c / -lc / -Command / /c).
// The payload is the following quoted string (trailing args after it allowed, `sh -c '...' _ x`),
// or the rest of the segment. The option area skips flags and their QUOTED values
// (`pwsh -wd "C:/zz" -c ...`, `bash --rcfile "/a b" -c ...`). Every name may carry a path
// prefix (`/bin/bash`, `C:\Windows\System32\cmd.exe`, F03). Each launcher takes optional flags;
// sudo -u/-g, env -u and timeout take one value (timeout: the duration).
// The alternatives under each `*` are DISJOINT (C1): a value form takes `-u`/`-g` and a value that is not
// a flag; the flag form excludes a bare `-u`/`-g`; the timeout duration is not a flag. Overlapping
// alternatives (`-u` matched both) split `-u -u -u ...` every way and hung on 38 repeats.
// A launcher's path prefix has no `=`, so `x=/nohup` is only ever a VAR=x item, never also a path.
const PATH_PREFIX = String.raw`(?:\S*[\\/])?`;
const LAUNCHER_PATH = String.raw`(?:[^\s=]*[\\/])?`;
const valueFlags = (letters: string): string => String.raw`(?:\s+-[${letters}]\s+(?!-)\S+|\s+-(?![${letters}](?:\s|$))\S+)*`;
// time/nohup flags (`time -p`, `nohup --`, B3) hold no `=`, `/` or `\`, so a flag is never also a VAR=x item
// or a path-prefixed launcher (`-x/time`): the alternatives stay disjoint (C1).
const SIMPLE_FLAGS = String.raw`(?:\s+-[^\s=\\/]*)*`;
const LAUNCHER = String.raw`(?:${LAUNCHER_PATH}(?:sudo${valueFlags('ug')}|env${valueFlags('u')}|nohup${SIMPLE_FLAGS}|time${SIMPLE_FLAGS}|exec|command|nice(?:\s+-\S+)*|wsl(?:\s+-\S+)*|xargs(?:\s+-\S+)*|timeout(?:\s+-\S+)*\s+(?!-)\S+)\s+|[^\s=]+=\S+\s+)*`;
const OPTION_AREA = String.raw`(?:[^'"]|"[^"]*"|'[^']*')*?`;
// R1: the tail is `[\s\S]*`, not `.*`. JS `.` stops at `\r`, so `\S.*)(?:\s.*)?$` failed on a mid-line CR
// and the engine retried every exec-flag position and every tail split (cubic: 10.6 s on 10 KB). Now, once
// the exec flag has a non-space after it, the payload cannot fail, and the bare form has no second tail.
// Groups: 1 a quoted payload, 2 the trailing args after it, 3 the bare rest of the segment.
const PAYLOAD = String.raw`\s*(?:("(?:[^"\\]|\\[\s\S])*"|'[^']*')(?=\s|$)(?:\s([\s\S]*))?|(\S[\s\S]*))$`;
const wrapper = (interp: string, flag: string): RegExp =>
  new RegExp(`^${LAUNCHER}${PATH_PREFIX}${interp}\\b${OPTION_AREA}${flag}${PAYLOAD}`, 'i');

// Exec flags. POSIX: `c` anywhere in a short flag cluster (`-c`, `-lc`, `-cx`, `-ce`). PowerShell: any
// prefix of -Command (`-c`, `-com`, `-comm`, ...) and -CommandWithArgs / -cwa (pwsh 7.4).
const POSIX_EXEC_FLAG = String.raw`\s-[a-z]{0,5}c[a-z]{0,5}\b`;
const PWSH_EXEC_FLAG = String.raw`\s-(?:c(?:o(?:m(?:m(?:a(?:n(?:d(?:withargs)?)?)?)?)?)?)?|cwa)\b`;

// `eval` runs its arguments, joined by spaces, as one command line: a wrapper with no exec flag.
type WrapperShell = 'posix' | 'powershell' | 'cmd' | 'eval';
const WRAPPER_RES: Array<{ shell: WrapperShell; re: RegExp }> = [
  { shell: 'posix', re: wrapper('(?:bash|sh|zsh|dash|ksh|ash)(?:\\.exe)?', POSIX_EXEC_FLAG) },
  { shell: 'powershell', re: wrapper('(?:powershell|pwsh)(?:\\.exe)?', PWSH_EXEC_FLAG) },
  { shell: 'cmd', re: wrapper('cmd(?:\\.exe)?', String.raw`\s\/[ck]\b`) },
  { shell: 'eval', re: new RegExp(`^${LAUNCHER}eval(?=\\s)${PAYLOAD}`, 'i') },
];

function unwrapPayload(raw: string): string {
  const s = raw.trim();
  // Inside "...", a backslash is removed only before " ` $ \ ; a \' stays \' (an escaped quote to the inner shell).
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) return s.slice(1, -1).replace(/\\(["`$\\])/g, '$1');
  // Inside '...', a backslash is literal. A bare payload has no quotes to remove.
  if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) return s.slice(1, -1);
  return s;
}

const dropQuotes = (s: string): string => s.replace(/["']/g, '');

/**
 * Card guard-split-verb-reset: the text a POSIX shell passes on after it reads `s` as words: `'..'` is literal, `".."` keeps its text (a backslash
 * before " \ $ ` goes), a backslash outside quotes goes, `$'..'` is decoded. The quote-backslash-quote idiom (`bash -c 'git '\''reset'\'' --hard'`) is
 * the payload `git 'reset' --hard`. dropQuotes keeps the backslash, so that payload read `git \reset\ --hard`, one word. Used as one more payload,
 * not in place of the old one: a Windows path (`C:\x`) must keep its backslash in the old reading.
 */
function unquoteWords(s: string): string {
  let out = '';
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === "'") {
      const close = s.indexOf("'", i + 1);
      out += s.slice(i + 1, close < 0 ? s.length : close);
      i = close < 0 ? s.length : close + 1;
    } else if (c === '"') {
      let k = i + 1;
      for (; k < s.length && s[k] !== '"'; k += 1) {
        if (s[k] === '\\' && k + 1 < s.length && '"\\$`'.includes(s[k + 1])) k += 1;
        out += s[k];
      }
      i = k + 1;
    } else if (c === '$' && s[i + 1] === "'") {
      let k = i + 2;
      while (k < s.length && s[k] !== "'") k += s[k] === '\\' ? 2 : 1;
      out += decodeAnsiC(s.slice(i + 2, k)) ?? s.slice(i + 2, k);
      i = k + 1;
    } else if (c === '\\' && i + 1 < s.length) {
      out += s[i + 1];
      i += 2;
    } else {
      out += c;
      i += 1;
    }
  }
  return out;
}

/**
 * The payload of a segment that is a shell-wrapper invocation, tagged with its interpreter; else null.
 * The trailing args after a quoted payload are part of it, for every shell. pwsh, powershell and cmd join
 * EVERY argument into the command they run (B1). A POSIX payload can run its args too (`bash -c 'eval "$1"'
 * _ 'rm -rf x'`, F1). Their quote characters are deleted, not parsed (fail closed; no reading of $1 or eval).
 * Accepted false positive: `bash -c "echo" "; rm -rf x"` asks, though there the second string is only $0.
 * The bare form keeps its quotes: `pwsh -File x.ps1 -C C:\repo commit -m "..."` reads `-C` as -Command (H2)
 * and must stay allowed.
 */
function matchWrapper(segment: string, tool: string = 'Bash'): { payload: string; shell: WrapperShell; alt?: string } | null {
  // A redirect before the payload (`bash -c &>log "..."`, `bash -c >log "..."`) would turn the quoted payload into
  // a bare tail whose quotes blank it. Blank the redirects first, so package-install-guard (which reads
  // the same payloads) sees `npm install zz` too.
  const seg = stripRedirects(segment, tool);
  for (const { shell, re } of WRAPPER_RES) {
    const m = seg.match(re);
    if (!m || !(m[1] || m[3])) continue;
    // A bare payload that starts with a quote is a quoted payload glued to more text (`"rm -rf x">f`,
    // `'...'x`): its quotes would blank the command, so delete them (fail closed; CR 299). A bare payload
    // that starts with a word keeps its quotes for pwsh and cmd (H2: `pwsh -File x.ps1 -C C:\repo commit -m "..."`).
    // A POSIX or eval payload that starts with a word (`bash -c -- "rm -rf x"`, or the text a redirect the
    // regex could not take leaves in front of the payload) loses its quotes too: they would blank the command
    // (round 2). Accepted false positive: `bash -c echo "rm -rf x"` asks, though it only echoes $0.
    if (!m[1]) {
      const dequote = shell === 'posix' || shell === 'eval' || /^["']/.test(m[3]);
      // Card guard-split-verb-reset: a POSIX or eval payload with a backslash is also read as the shell words it spells (`'git '\''reset'\'' --hard`).
      const alt = (shell === 'posix' || shell === 'eval') && /\\/.test(m[3]) ? unquoteWords(m[3]) : undefined;
      return { payload: dequote ? dropQuotes(m[3]) : unwrapPayload(m[3]), shell, alt };
    }
    if (!m[2]?.trim()) return { payload: unwrapPayload(m[1]), shell };
    // pwsh and cmd join their args into one command. A POSIX tail is $0, $1, ...: it runs only through
    // the payload ($1, eval), so it is scanned as its own command after a `;`, never as an argument of
    // the payload's last word (`bash -c 'git rebase' '--abort'` runs a bare rebase; CR 299).
    const join = shell === 'posix' ? ' ; ' : ' ';
    return { payload: unwrapPayload(m[1]) + join + dropQuotes(m[2]), shell };
  }
  return null;
}

// The word as a command or a call, outside a quoted string: not part of a longer name, a variable, a parameter or a member (`$iex`, `-iex`, `a.iex`, `iexplorer`, `iex-x`).
const IEX_WORD_AT = /(?<![\w.$-])(?:iex|Invoke-Expression)(?![\w-])/i;
// What may follow `iex` when the payload comes down the pipe: nothing, or a parameter first (`-ErrorAction Stop`, `-ErrorAction ('Stop')`, `--`, a splat `@p`),
// a closer that ends the enclosing block or call (`} catch {`, `).Count`, `)[0]`), or a redirect (`> ('o.txt')`), redirects with a plain target blanked first.
// Card guard-iex-paren-param: the old test read every parameter value, and a value it could not read (a parenthesis, a subexpression, a nested call) made the
// tail "not parameters only", so the piped text was never classified. The text after that first token is not read now (fail closed on the raw text).
// A positional payload starts the tail with a word, a quote, `$var` or `(`, so it is not matched here; the tail is read as a payload anyway (line below).
const IEX_PIPE_FED_START = /^(?:-|@\w|[)}\]]|[0-9*]*[<>])/;
/**
 * Card guard-exe-iex-dash: `iex` and `Invoke-Expression` run their argument text as a command, like `eval` in a POSIX shell. PowerShell only (`iex` is no
 * Bash command, and the other hooks that read wrapper payloads read them as Bash). Three payloads, all read as PowerShell text with the quotes deleted
 * (fail closed, like a bare wrapper payload). Two payloads:
 *   - the text after the first `iex` word of a segment, wherever the word stands (`$r = iex '..'`, `if ($x) { iex '..' }`, `(iex '..')`, `iex('..')`);
 *     one tail per segment, so a long run of `iex` costs one read, not one per word; a word inside a quoted string is not read;
 *   - when the last segment with `iex` takes nothing after it or starts with a parameter, a closer or a redirect (`'git reset --hard' | iex -ErrorAction ('Stop')`,
 *     `try { '..' | iex } catch { }`), the text before it: the pipeline feeds it (`| Out-String | iex`). What follows that first token is not read (card
 *     guard-iex-paren-param). The parser splits on `;` as well as `|`, so a `;` before `iex` asks the same way (accepted false ask).
 */
function iexPayloads(segments: string[], tool: string): string[] {
  if (tool !== 'PowerShell') return [];
  const out: string[] = [];
  let lastPipeFed = -1;
  segments.forEach((segment, i) => {
    if (!/iex|Invoke-Expression/i.test(segment)) return;
    const masked = segment.replace(PS_QUOTED, (m) => (ESCAPE_CHARS.includes(m[0]) ? m : ' '.repeat(m.length)));
    const found = IEX_WORD_AT.exec(masked);
    if (!found) return;
    const tail = segment.slice(found.index + found[0].length);
    if (tail.trim()) out.push(dropQuotes(tail));
    // A closing brace or parenthesis (or `;`) after the parameters ends the enclosing block, not the pipeline: `& { 'git reset --hard' | iex }`.
    // (A loop, not a `[\s)};]+$` regex: that one rescans from each start on a long run of blanks.)
    const kept = stripRedirects(tail, tool);
    let end = kept.length;
    while (end > 0 && ' \t\r\n)};'.includes(kept[end - 1])) end -= 1;
    const rest = kept.slice(0, end).trimStart();
    if (rest === '' || IEX_PIPE_FED_START.test(rest)) lastPipeFed = i;
  });
  if (lastPipeFed > 0) out.push(segments.slice(0, lastPipeFed).map(dropQuotes).join(' ; '));
  return out;
}

/** Wrapper payloads tagged with the interpreter that runs them. */
function taggedWrapperPayloads(segments: string[]): Array<{ payload: string; shell: WrapperShell }> {
  return segments.map((s) => matchWrapper(s)).filter((w): w is { payload: string; shell: WrapperShell } => w !== null);
}

export function wrapperPayloadsFromSegments(segments: string[]): string[] {
  return taggedWrapperPayloads(segments).map((w) => w.payload);
}

/**
 * Payloads of shell-wrapper invocations (bash -c "...", powershell -Command
 * "...", cmd /c "...") found at a command position. These are commands the
 * wrapper will execute, so classifyDestructive recurses into them.
 */
export function extractShellWrapperPayloads(command: string): string[] {
  try { return wrapperPayloadsFromSegments(parseExecutable(command).segments); }
  catch { return []; }
}

/**
 * Pure classifier -- returns the first matching destructive pattern name, or null.
 * Scans the quote-stripped top-level command, then RECURSES into executable
 * payloads it would otherwise miss: shell-wrapper bodies (bash -c "...") and
 * command substitutions ($()/backticks bash executes). Depth-bounded; fail-open.
 */
/**
 * Drop git's GLOBAL options (`-C <path>`, `-c k=v`, `--git-dir`, `--work-tree`, `--no-pager`,
 * `-P`) so `git -C repo reset --hard` reads as `git reset --hard`. Every git pattern above
 * expects the subcommand right after `git`, so the `git -C` form -- the normal form on this
 * machine -- passed ungated (found 2026-09-23 while adding the PowerShell tool, P42).
 */
export function normalizeGitGlobalOptions(scan: string): string {
  return scan.replace(
    /\bgit((?:\s+(?:-C\s+\S+|-c\s+\S+|--git-dir(?:=\S+|\s+\S+)|--work-tree(?:=\S+|\s+\S+)|--namespace(?:=\S+|\s+\S+)|--no-pager|--no-replace-objects|--bare|-P))+)(?=\s)/gi,
    'git',
  );
}

/**
 * Read a call of the git wrapper as a call of git: `pwsh [-NoProfile ...] -File <path>git-safe.ps1 [-C path] push ...` and `& <path>git-safe.ps1 ...`
 * become `git push ...` (card prflow-push-blocks). Every git pattern needs the literal text `git <verb>`, so a force push through the wrapper
 * matched none of them (a probe of the built guard returned ALLOW). Also git-for.ps1 and its own options (-UseGitSafe, -Path, -Remote,
 * -WhichAccount). Run it on text whose quoted strings are already stripped, so a commit message that names `push --force` stays a message.
 * The match starts only at a token start (a lookbehind for the text start, a space, a quote or a separator): the optional path part would
 * otherwise start at every character of one long token and run to its end (quadratic cost in the guard on every shell call).
 */
export function normalizeGitWrappers(scan: string): string {
  return scan.replace(
    /(?<![^\s"'`;&|(])(?:\bpwsh(?:\.exe)?(?:\s+(?:-NoProfile|-NonInteractive|-NoLogo|-ExecutionPolicy\s+\S+))*\s+-File\s+|&\s*)?(?:[^\s"'`;&|()]*[\\/])?git-(?:safe|for)\.ps1(?:\s+(?:-C\s+\S+|-UseGitSafe|-Path\s+\S+|-Remote\s+\S+|-WhichAccount\s+\S+))*(?=\s)/gi,
    'git',
  );
}

/**
 * Fail closed on the raw text (CLI round 1, item e): a command that names the git wrapper, whose subcommand is `push`, with a force form
 * (--force*, --mirror, --all, --delete, --prune, a short bundle with f or d, a +refspec or a :refspec). It is read on the text with the quotes
 * KEPT, so a quoted wrapper path ("C:\my repo\scripts\git-safe.ps1") and every spelling the rewrite does not know still ask. The subcommand
 * must be `push` right after the wrapper's own options, so a commit message that names `push --force` stays a message.
 */
const WRAPPER_VAL = String.raw`(?:"[^"]*"|'[^']*'|[^\s"'-]\S*)`; // a bare value never starts with a quote (backtracking must not read `"fix:` as a value) or a dash (a dash token is always an option: one split only, no exponential backtracking)
// Any option token may stand before `push` (seat delta read, hole 1): an option is `-name`, with one optional value that is not `push`.
// Round 3 item 11: the subcommand may be quoted (`'push'`, `"push"`): PowerShell runs a quoted argument as the same word, and the quote
// strip of the git patterns empties it. Only an optional quote mark is added before push in WRAPPER_FORCE_PUSH, so the rule can only ask
// more. WRAPPER_OPT keeps (?!push\b): a quoted option value that starts with push stays an option value (seat fix 1, C3-5b).
const WRAPPER_OPT = String.raw`-[A-Za-z]\S*(?:\s+(?!push\b)${WRAPPER_VAL})?`;
const WRAPPER_FORCE_PUSH = new RegExp(
  String.raw`git-(?:safe|for)\.ps1["']?(?:\s+${WRAPPER_OPT})*\s+["']?push\b[^\n;&|]*?\s["']?(?:--(?:force|mirror|all|delete|prune)|-[A-Za-z]*[fd][A-Za-z]*(?=[\s"']|$)|[+:]\S)`,
  'i',
);
// Hole 2 (`"+feat/x"`, `'--force'`): the force form may start after a quote character, so a quoted argument asks like a bare one.
// A copy of the whole text with the quotes removed is NOT tested: it turns a quoted commit message into extra tokens.
function wrapperForcePush(command: string): boolean {
  return WRAPPER_FORCE_PUSH.test(command);
}

/**
 * The `$(...)` and (Bash) backtick substitutions of a text block that EXPANDS, i.e. an unquoted heredoc
 * or a PowerShell `@"` here-string: the shell runs those. A backslash (Bash) or backtick (PowerShell)
 * before the `$` makes it literal. Quotes inside the prose are plain text, so this scans by hand.
 */
function bodySubstitutions(body: string, tool: string): string[] {
  const out: string[] = [];
  const esc = tool === 'PowerShell' ? '`' : '\\';
  let i = 0;
  while (i < body.length) {
    const c = body[i];
    if (c === esc) { i += 2; continue; }
    if (c === '$' && body[i + 1] === '(') {
      const { inner, end } = readBalanced(body, i + 2, '(', ')');
      out.push(inner); i = end; continue;
    }
    if (c === '`' && tool !== 'PowerShell') {
      const { inner, end } = readBacktick(body, i + 1);
      out.push(inner); i = end; continue;
    }
    i++;
  }
  return out;
}

// `stuck`: a double quote that BASH_QUOTED can never close (a backslash before a line end inside it).
export type OpenQuote = '' | '"' | "'" | 'stuck';

/**
 * hasOpenQuote for Bash, one line at a time: the state after `line`, given the state before it. A line end follows
 * `line`. Joining every earlier line again for each heredoc opener took quadratic time.
 */
export function bashQuoteAfter(line: string, open: OpenQuote): OpenQuote {
  let state = open;
  for (let i = 0; i < line.length && state !== 'stuck'; i += 1) {
    const c = line[i];
    if (c === '\\' && state !== "'") {
      if (i + 1 >= line.length || line[i + 1] === '\r') { if (state === '"') state = 'stuck'; } else i += 1;
    } else if (c === state) state = '';
    else if (!state && (c === '"' || c === "'")) state = c;
  }
  return state;
}

/**
 * What the shell would EXECUTE, with text blocks reduced. A block that only WRITES TEXT is not a call,
 * so a doc that quotes a Fabric command stays allowed. A literal block (`<<'EOF'`, `<<"EOF"`, `@'...'@`)
 * is dropped. An expanding block (`<<EOF`, `@"..."@`) is replaced by its `$(...)` substitutions, which
 * run. Bash: only `cat|tee ... <<EOF` with nothing after the marker but an optional redirect counts (no
 * pipe, `;` or `&`, so `cat <<EOF | bash` and `bash <<EOF` keep their body: those lines run).
 * PowerShell: `$x = @'` / `$x = @"` assignments (accepted gap: `iex $x` can still run one).
 * An unterminated block ends at the end of the command. Anything unrecognised is left alone.
 * A Bash opener inside an open quote (`echo "x` on an earlier line) is text, not an opener, so the
 * lines after it stay in the view (F14).
 */
export function executableView(command: string, tool: string): string {
  const out: string[] = [];
  let quote: OpenQuote = ''; // the quote left open by the command lines outside any block
  let end: RegExp | null = null;
  let expands = false;
  let body: string[] = [];
  const flush = (): void => {
    if (expands) for (const s of bodySubstitutions(body.join('\n'), tool)) out.push(`$(${s})`);
    end = null; body = [];
  };
  for (const line of command.split('\n')) {
    if (end) { if (end.test(line)) flush(); else body.push(line); continue; }
    if (tool === 'PowerShell') {
      // The opener (`$x = @'`) goes too: its lone quote would swallow the lines after the block.
      const h = line.match(/^\s*\$\w+\s*=\s*@(['"])\s*$/);
      if (h) { end = new RegExp(`^\\s*${h[1]}@`); expands = h[1] === '"'; continue; }
      out.push(line);
      continue;
    }
    out.push(line);
    const m = line.match(/^\s*(?:cat|tee)\b[^|;&<()]*<<-?\s*(['"]?)([A-Za-z_]\w*)\1\s*(?:>>?\s*[^\s()]+)?\s*$/);
    const open = m !== null && bashQuoteAfter(line.slice(0, line.indexOf('<<')), quote) !== '';
    quote = bashQuoteAfter(line, quote);
    if (m && !open) { end = new RegExp(`^\\s*${m[2]}\\s*$`); expands = m[1] === ''; }
  }
  if (end) flush();
  return out.join('\n');
}

/** The tag word after "<<" or "<<-": quotes and backslashes removed, as bash does. Quoted: the body is literal. */
function heredocTag(text: string, from: number): { tag: string; quoted: boolean; end: number } {
  let i = from;
  while (text[i] === ' ' || text[i] === '\t') i += 1;
  let tag = '';
  let quoted = false;
  while (i < text.length && !/[\s;&|<>()]/.test(text[i])) {
    const c = text[i];
    if (c === "'" || c === '"') {
      const close = text.indexOf(c, i + 1);
      if (close < 0) break;
      tag += text.slice(i + 1, close); quoted = true; i = close + 1;
    } else if (c === '\\') { tag += text[i + 1] ?? ''; quoted = true; i += 2; }
    else { tag += c; i += 1; }
  }
  return { tag, quoted, end: i };
}

/** Where the quote at "at" closes on this line, or -1. A backslash escapes inside double quotes and backticks. */
function closeOnLine(line: string, at: number): number {
  const quote = line[at];
  for (let i = at + 1; i < line.length; i += 1) {
    if (line[i] === '\\' && quote !== "'") i += 1;
    else if (line[i] === quote) return i;
  }
  return -1;
}

/** A body line with only its UNPAIRED quote marks blanked, so a quoted phrase in prose stays a quoted string. */
function blankUnpaired(line: string): string {
  const out = line.split('');
  const none = new Set<string>(); // a kind with no closing mark: no later mark of it is searched again
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (c === '\\') {
      if (i + 1 >= line.length || /["'`]/.test(line[i + 1])) out[i] = ' ';
      if (/["'`]/.test(line[i + 1] ?? '')) out[i + 1] = ' ';
      i += 1;
    } else if (c === '"' || c === "'" || c === '`') {
      const close = none.has(c) ? -1 : closeOnLine(line, i);
      if (close < 0) { none.add(c); out[i] = ' '; } else i = close;
    }
  }
  return out.join('');
}

/**
 * Card guard-heredoc-apostrophe. A lone quote mark in a heredoc body (an apostrophe in a word) pairs with a LATER quote, so the
 * quote readings take the lines between them for one string and a destructive row after the heredoc passes. This reads the
 * command with the unpaired quote marks of every body line blanked. One pass, left to right: it carries the quote state, skips
 * comments, reads a "$(" inside double quotes as code, and reads the tag as a whole shell word. The words of the body stay: a
 * body that runs still asks for a row it holds. The caller uses this as an extra reading, so it can only add an ask.
 * Known limits: "$((x<<y))" reads as an opener, so a later unpaired quote is blanked until a line "y" (that can only add an
 * ask). A quoted string that runs over two body lines is blanked as two unpaired marks (also add-only).
 */
export function neutralizeHeredocBodies(command: string): string {
  if (!/<<(?!<)/.test(command)) return command;
  const pending: { tag: string; dash: boolean; quoted: boolean }[] = [];
  const edits: { from: number; to: number; text: string }[] = [];
  const stack: { quote: '' | '"'; depth: number }[] = []; // the contexts a "$(" left
  let quote = '' as '' | '"' | "'" | "$'";
  let depth = 0;
  let i = 0;
  const n = command.length;
  const lineEnd = (from: number): number => { const at = command.indexOf('\n', from); return at < 0 ? n : at; };
  const readBodies = (): void => {
    while (pending.length && i < n) {
      const { tag, dash, quoted } = pending[0];
      let logical = '';
      let more = true;
      while (more && i < n) {
        const end = lineEnd(i);
        const line = command.slice(i, end);
        // An unquoted tag: a line that ends in an odd run of backslashes joins the next one before the tag is compared.
        more = !quoted && /(?:^|[^\\])(?:\\\\)*\\$/.test(line);
        logical += more ? line.slice(0, -1) : line;
        const blank = blankUnpaired(line);
        if (blank !== line) edits.push({ from: i, to: end, text: blank });
        i = end + 1;
      }
      if ((dash ? logical.replace(/^\t+/, '') : logical) === tag) {
        while (edits.length && edits[edits.length - 1].from >= command.lastIndexOf('\n', i - 2) + 1) edits.pop(); // the tag line stays as typed
        pending.shift();
      }
    }
  };
  while (i < n) {
    const c = command[i];
    if (c === '\\' && quote !== "'") { i += 2; continue; }
    if (quote === "'" || quote === "$'") { if (c === "'") quote = ''; i += 1; continue; }
    if (c === '$' && command[i + 1] === '(') { stack.push({ quote, depth }); quote = ''; depth = 0; i += 2; continue; }
    if (quote === '"') { if (c === '"') quote = ''; i += 1; continue; }
    if (c === "'") { quote = command[i - 1] === '$' ? "$'" : "'"; i += 1; continue; }
    if (c === '"') { quote = '"'; i += 1; continue; }
    if (c === '(') depth += 1;
    else if (c === ')') {
      if (depth > 0) depth -= 1;
      else if (stack.length) ({ quote, depth } = stack.pop()!);
    } else if (c === '#' && (i === 0 || /[\s;&|(]/.test(command[i - 1]))) { i = lineEnd(i); continue; }
    else if (c === '<' && command[i + 1] === '<') {
      if (command[i + 2] === '<') { i += 3; continue; }
      const dash = command[i + 2] === '-';
      const { tag, quoted, end } = heredocTag(command, i + (dash ? 3 : 2));
      if (tag || quoted) pending.push({ tag, dash, quoted }); // <<'' is a real tag: a blank line closes it
      i = Math.max(end, i + 2);
      continue;
    }
    i += 1;
    if (c === '\n' && pending.length) readBodies();
  }
  if (!edits.length) return command;
  let out = '';
  let at = 0;
  for (const e of edits) { out += command.slice(at, e.from) + e.text; at = e.to; }
  return out + command.slice(at);
}

// Over this size the extra readings are not worth their time: a hook that runs past its limit asks nothing at all.
const HEREDOC_SIZE_BAR = 20_000;
export const BIG_HEREDOC_PATTERN = 'large command with a heredoc';
// Set at each depth-0 call. Its own flag: "heredocs" means "do not blank this text again" and must not carry the size state.
let wholeCommandOverBar = false;
// Set at each depth-0 call: when the whole call started. The line reading stops at this deadline.
let wholeCommandStart = 0;
// Set while the lines are read alone: every nested call checks it, so one costly line cannot pass the deadline. 0 is off.
let lineDeadline = 0;

const splitCommand = (command: string): string[] => parseExecutable(command).segments;
// The EAS and Expo program names as whole words. `eas.json` is a file, not the CLI.
const EAS_WORD = /(?<![-\w.])(?:eas|eas-cli|expo|expo-cli|testflight|submit-expo-feedback)(?:\.cmd|\.exe|\.ps1|\.bat)?(?![-\w.])/i;

/**
 * Join line continuations and resolve escapes, so a pattern sees the command the shell sees.
 * Bash: a backslash before a newline continues the line. PowerShell: a backtick does, and a backtick
 * before a letter or digit is only an escape (`` del`ete `` runs as delete), so the character stays.
 * Any other backtick pair (an escaped quote, `$`, space) is dropped whole: that keeps an escaped quote
 * from opening a string. A backslash before a newline in PowerShell is a path, not a continuation:
 * a space after it stops parseExecutable (bash rules) from swallowing the newline.
 */
export function normalizeEscapes(s: string, tool: string): string {
  // Bash joins the two lines with NOTHING (`r\<newline>m -rf x` runs rm). The old space join is spaceJoined: a second reading.
  if (tool !== 'PowerShell') return s.replace(/\\\r?\n/g, '');
  return s.replace(/`\r?\n/g, ' ').replace(/`([A-Za-z0-9])/g, '$1').replace(/`./g, '').replace(/\\(\r?\n)/g, '\\ $1');
}

/** The text with a Bash continuation joined by a space, as before card guard-split-word. An extra reading, so no old match is lost. */
function spaceJoined(s: string, tool: string): string {
  return tool === 'PowerShell' ? normalizeEscapes(s, tool) : s.replace(/\\\r?\n/g, ' ');
}

/**
 * Card guard-split-verb-reset: a quote or backslash split INSIDE one shell word (`re''set`, `'reset'`, `re\set`, `$'\x72eset'`) is one word
 * to the shell, but every verb row reads the raw letters, and the quote strip empties a quoted word. The text with such words joined is one
 * more reading: add-only, so no old match is lost. Only a word whose quoted pieces hold plain word characters is joined. A piece with a space,
 * a `;`, a `$` or a glob (a commit message, a pattern, a path with spaces) leaves its whole word as typed (a quote or backslash inside a piece is
 * dropped by the lenient value only, see below), so a message that names
 * `reset --hard` stays a message, and the join never makes a new separator or glob. One pass, no backtracking: a long run of quote marks costs
 * a linear read. The word after a heredoc marker (`<<'EOF'`) is never joined: the join would turn a literal body into an expanding one.
 * Each word has two values. The exact one is what the shell does once: `\x` is `x`, `$'\x72'` is `r`, a NUL ends a `$'..'` string, a PowerShell
 * backtick-u{72} is `r`. The lenient one drops every quote and backslash: it is the word a second shell pass sees (`eval git re\\set` is
 * `eval git re\set`, and eval joins that again). A word takes its exact value, and its lenient value only when the exact one is not plain.
 * Mode `apart` (PowerShell): a word that starts with a quoted piece ends after that piece (`'reset'--hard` is `reset` and `--hard`), so the
 * join keeps a space there; the plain mode glues them and misses the flag. PowerShell also reads the curly quotes (U+2018 to U+201F) as quote
 * marks, and `@'` or `@"` ending its line as a here-string argument.
 */
const SPLIT_SAFE = /^[\w.\-/=:@+,%~^]*$/;
const SPLIT_BREAK = /[\s;&|()<>]/;
const HEREDOC_MARK = /<<-?$/;
const CURLY_SINGLE = /[\u2018\u2019\u201a\u201b]/g;
const CURLY_DOUBLE = /[\u201c\u201d\u201e\u201f]/g;
const ANSI_C_SIMPLE: Record<string, string> = { a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '\\': '\\', "'": "'", '"': '"', '?': '?' };
const PS_ESCAPES: Record<string, string> = { '0': '\0', a: '\x07', b: '\b', e: '\x1b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v' };
const NESTING_LIMIT = 32; // `$( )` inside `"..."` inside `$( )` ...: past this the quote counts as open and the word stays as typed
const OPEN_LIMIT = 64; // quotes that may stay open before the join stops for the rest of the text (each one costs a scan to the end)

export interface JoinMode { apart?: boolean }
interface Piece { end: number; exact: string | null; lenient: string | null } // end -1: the quote never closes
const OPEN: Piece = { end: -1, exact: null, lenient: null };
const plain = (value: string | null): string | null => (value !== null && SPLIT_SAFE.test(value) ? value : null);
const bare = (body: string): string => body.replace(/['"\\`]/g, '');

/** The text of a `$'...'` body, or null when it holds an escape this reading does not know. Bash ends the string at a NUL. */
function decodeAnsiC(body: string): string | null {
  let out = '';
  for (let i = 0; i < body.length; i += 1) {
    const c = body[i];
    if (c !== '\\') { out += c; continue; }
    const n = body[i + 1];
    if (n === undefined) return null;
    if (n in ANSI_C_SIMPLE) { out += ANSI_C_SIMPLE[n]; i += 1; continue; }
    const hex = /^(?:x([0-9a-fA-F]{1,2})|u([0-9a-fA-F]{1,4})|U([0-9a-fA-F]{1,8}))/.exec(body.slice(i + 1, i + 10));
    if (hex) {
      const code = parseInt(hex[1] ?? hex[2] ?? hex[3], 16);
      if (code === 0) return out;
      if (code > 0x10ffff) return null;
      out += String.fromCodePoint(code); i += hex[0].length; continue;
    }
    const oct = /^[0-7]{1,3}/.exec(body.slice(i + 1, i + 4));
    if (oct) {
      const code = parseInt(oct[0], 8) & 0xff; // bash keeps the low byte of \NNN
      if (code === 0) return out;
      out += String.fromCharCode(code); i += oct[0].length; continue;
    }
    return null;
  }
  return out;
}

/** The text of a PowerShell "..." body without a variable: a backtick escape is its character, and backtick-u{72} is a code point. */
function decodePsDouble(body: string): string | null {
  let out = '';
  for (let i = 0; i < body.length; i += 1) {
    const c = body[i];
    if (c === '$') return null;
    if (c !== '`') { out += c; continue; }
    const n = body[i + 1];
    if (n === undefined) return null;
    if (n === 'u' && body[i + 2] === '{') {
      const close = body.indexOf('}', i + 3);
      const hex = close < 0 ? '' : body.slice(i + 3, close);
      if (!/^[0-9a-fA-F]{1,6}$/.test(hex)) return null;
      const code = parseInt(hex, 16);
      if (code === 0 || code > 0x10ffff) return null;
      out += String.fromCodePoint(code); i = close; continue;
    }
    out += PS_ESCAPES[n] ?? n; i += 1;
  }
  return out;
}

/**
 * The index just after the `)` that closes a `$(` whose body starts at `from` (text length when none). Quotes inside it are read as the shell
 * does, with its escape character: a backslash in Bash, a backtick in PowerShell (`"$(Test-Path "C:\")"` is a closed string there).
 */
function endOfParen(text: string, from: number, esc: string, depth: number): number {
  let level = 1;
  let k = from;
  while (k < text.length && level > 0) {
    const c = text[k];
    if (c === "'") { const e = text.indexOf("'", k + 1); k = e < 0 ? text.length : e + 1; continue; }
    if (c === '"') { const e = endOfDouble(text, k, esc, depth + 1); k = e < 0 ? text.length : e + 1; continue; }
    if (c === esc) { k += 2; continue; }
    // A comment runs to the end of its line, so a `)` or a quote in it counts for nothing.
    if (c === '#' && (k === from || /\s/.test(text[k - 1]))) { const e = text.indexOf('\n', k); k = e < 0 ? text.length : e; continue; }
    if (esc === '\\' && c === '$' && text[k + 1] === "'") { // a Bash ANSI-C string: a backslash escapes the quote inside it
      k += 2;
      while (k < text.length && text[k] !== "'") k += text[k] === '\\' ? 2 : 1;
      k += 1;
      continue;
    }
    if (esc === '\\' && c === '`') { const e = text.indexOf('`', k + 1); k = e < 0 ? text.length : e + 1; continue; }
    if (c === '(') level += 1;
    else if (c === ')') level -= 1;
    k += 1;
  }
  return k;
}

/** The index of the quote that closes the `"` at `open` (-1 when none). A `$( )` or a Bash backtick pair inside holds its own quotes. */
function endOfDouble(text: string, open: number, esc: string, depth: number): number {
  if (depth > NESTING_LIMIT) return -1;
  let k = open + 1;
  while (k < text.length) {
    const c = text[k];
    if (c === '"') return k;
    if (c === esc) { k += 2; continue; }
    if (c === '$' && text[k + 1] === '(') { k = endOfParen(text, k + 2, esc, depth); continue; }
    if (c === '`' && esc === '\\') { const e = text.indexOf('`', k + 1); if (e < 0) return -1; k = e + 1; continue; }
    k += 1;
  }
  return -1;
}

function readSingle(text: string, i: number): Piece {
  const close = text.indexOf("'", i + 1);
  if (close < 0) return OPEN;
  const body = text.slice(i + 1, close);
  return { end: close + 1, exact: plain(body), lenient: plain(bare(body)) };
}

function readDouble(text: string, open: number, bash: boolean): Piece {
  const close = endOfDouble(text, open, bash ? '\\' : '`', 0);
  if (close < 0) return OPEN;
  const body = text.slice(open + 1, close);
  return { end: close + 1, exact: plain(bash ? body : decodePsDouble(body)), lenient: plain(bare(body)) };
}

function readAnsiC(text: string, i: number): Piece {
  let k = i + 2;
  while (k < text.length && text[k] !== "'") k += text[k] === '\\' ? 2 : 1;
  if (k >= text.length) return OPEN;
  const body = text.slice(i + 2, k);
  // The lenient value reads the decoded text: `$'re\x5cset'` is `re\set` for the shell, and a second pass joins that to `reset`.
  return { end: k + 1, exact: plain(decodeAnsiC(body)), lenient: plain(bare(decodeAnsiC(body) ?? body)) };
}

/** A PowerShell here-string used as an argument: the opener ends its line (blanks allowed), the closer starts a line. */
function readHereString(text: string, i: number): Piece | null {
  const quote = text[i + 1];
  if (text[i] !== '@' || (quote !== "'" && quote !== '"')) return null;
  let nl = i + 2; // walk the blanks (a search for the line end would rescan the rest of the text for every word that starts with @')
  while (text[nl] === ' ' || text[nl] === '\t') nl += 1;
  if (text[nl] === '\r') nl += 1;
  if (text[nl] !== '\n') return null;
  const close = text.indexOf(`\n${quote}@`, nl);
  if (close < 0) return OPEN;
  const body = text.slice(nl + 1, close).replace(/\r$/, '');
  return { end: close + 3, exact: plain(quote === '"' && body.includes('$') ? null : body), lenient: plain(bare(body)) };
}

/** A Bash backslash outside quotes: the next character is plain. */
function readEscape(text: string, i: number): Piece {
  const next = i + 1 < text.length ? text[i + 1] : null;
  return { end: i + 2, exact: next === null ? null : plain(next), lenient: next === null ? null : plain(/['"\\]/.test(next) ? '' : next) };
}

/** True when the word at `start` follows `<<` or `<<-` (blanks between are skipped). */
function followsHeredocMark(text: string, start: number): boolean {
  let j = start;
  while (j > 0 && (text[j - 1] === ' ' || text[j - 1] === '\t')) j -= 1;
  return HEREDOC_MARK.test(text.slice(Math.max(0, j - 3), j));
}

/** One piece of the word at `i`. A bare character is its own piece. */
function readPiece(text: string, i: number, first: boolean, bash: boolean): Piece | null {
  const c = text[i];
  if (c === "'") return readSingle(text, i);
  if (c === '"') return readDouble(text, i, bash);
  if (bash && c === '$' && text[i + 1] === '"') return readDouble(text, i + 1, bash);
  if (bash && c === '$' && text[i + 1] === "'") return readAnsiC(text, i);
  if (!bash && c === '@' && (first || '=:,'.includes(text[i - 1]))) { const here = readHereString(text, i); if (here) return here; }
  if (bash && c === '\\') return readEscape(text, i);
  return null;
}

export function joinSplitWords(input: string, tool: string, mode: JoinMode = {}): string {
  if (typeof input !== 'string') return input;
  const bash = tool !== 'PowerShell';
  const text = bash ? input : input.replace(CURLY_SINGLE, "'").replace(CURLY_DOUBLE, '"');
  if (!/['"\\]/.test(text)) return text;
  const out: string[] = [];
  const n = text.length;
  let i = 0;
  let opens = 0; // quotes that did not close so far
  while (i < n) {
    if (SPLIT_BREAK.test(text[i])) { out.push(text[i]); i += 1; continue; }
    const start = i;
    let exact: string | null = followsHeredocMark(text, start) ? null : '';
    let lenient: string | null = exact;
    let touched = false; // a quote or a backslash was read
    let apartAfter = false;
    while (i < n && !SPLIT_BREAK.test(text[i])) {
      const at = i;
      const piece = readPiece(text, at, at === start, bash);
      if (piece === null) { // a bare character
        const ch = plain(text[at]);
        exact = exact === null || ch === null ? null : exact + ch;
        lenient = lenient === null || ch === null ? null : lenient + ch;
        i += 1;
        continue;
      }
      touched = true;
      if (piece.end < 0) {
        // The quote did not close in this reading. The word stays as typed, and the reading goes on after the quote mark: a quote that
        // this scan misread must not stop every later join (`echo "$(echo #)"` then `git 're'set` joined nothing). The number of tries is
        // capped, so a text made of open quotes costs a few scans to its end, not one for each quote mark.
        exact = null;
        lenient = null;
        opens += 1;
        if (opens > OPEN_LIMIT) { i = n; break; }
        i = at + 1;
        continue;
      }
      exact = exact === null || piece.exact === null ? null : exact + piece.exact;
      lenient = lenient === null || piece.lenient === null ? null : lenient + piece.lenient;
      i = piece.end;
      const leadingQuote = at === start && (text[at] === "'" || text[at] === '"');
      if (mode.apart && !bash && leadingQuote && i < n && !SPLIT_BREAK.test(text[i])) { apartAfter = true; break; }
    }
    const value = exact ?? lenient;
    out.push(!touched || value === null ? text.slice(start, Math.min(i, n)) : value);
    if (apartAfter) out.push(' ');
  }
  return out.join('');
}

/** PowerShell: a backtick before a dash, dot or underscore keeps its character (git reset `--hard runs --hard). normalizeEscapes drops that pair whole,
 *  so this is one more reading beside it, not a change of it. */
function keepEscapedDash(text: string): string {
  return text.replace(/`\r?\n/g, ' ').replace(/`([\w.\-])/g, '$1').replace(/`./g, '');
}

/**
 * Every joined reading of one command, for the three places that read the shell text. A caller reads them with the unchanged text
 * (a Set in two places, an array in namesGuardedVerb), so a command with no split word pays for none of them. Bash: the text and its continuation-joined form, each joined once (2 readings).
 * PowerShell: those two, each also in mode apart, and the backtick-dash reading with its joins (6 joined readings), then up to 3 more readings of each first-of-a-pair
 * joined reading (programAndDashViews: the `.exe`-less text, the dash-fixed text, both; up to 9). Bash: the 2 joined readings, plus the `.exe`-less text of each (up to 2).
 */
function splitViews(command: string, joined: string, tool: string): string[] {
  const ps = tool === 'PowerShell';
  const texts = ps ? [command, joined, keepEscapedDash(command)] : [command, joined];
  const modes: JoinMode[] = ps ? [{}, { apart: true }] : [{}];
  const views = texts.flatMap((text) => modes.map((mode) => joinSplitWords(text, tool, mode)));
  // Every joined reading gets the extra readings, the apart ones too (`git.exe 'reset'--hard` is `git.exe reset --hard` only in the apart reading).
  // A reading equal to another is read once: the Set removes it, and the payload memo keeps a nested text from being read again.
  return [...new Set([...views, ...programAndDashViews(views, ps)])];
}

/**
 * Card guard-exe-iex-dash: two more readings of each view, add-only (a reading that changes nothing adds nothing).
 * A program word that ends in .exe runs the same program (`git.exe reset --hard`, `/usr/bin/git.exe`, `rm.exe -rf`), and the rows read the bare word.
 * PowerShell reads U+2013, U+2014 and U+2015 as a hyphen before a parameter (`Remove-Item x –Recurse`), and the rows read the ASCII hyphen.
 * Both run after the join, so a quoted `'git.exe'` is a plain word by then. A word that only ends like a program (`mygit.exe`, `git.exe.bak`, `-git.exe`) stays.
 */
// The five programs whose rows fail on the `.exe` spelling (`\bgit\s+`, `docker\s+`, `rm(?=\s)`, `dd\s+`, `truncate\s+-s`). The others (find, xargs, rsync, shred, mkfs, rd, rmdir, del, wipefs,
// blkdiscard) match with a word boundary before the dot, so `rm.exe`-style spellings of them ask on main already. Same reading as the bare word, also in an argument
// position (`Get-Command rm.exe -Force` asks as `Get-Command rm -Force` does on main).
const EXE_WORD = /(?<=^|[\s;&|(){}`'"\\/])(git|docker|rm|dd|truncate)\.exe(?=[\s;&|<>(){}`'"]|$)/gi;
const DASH_LOOKALIKE_PARAM = /(?<=[\s(;|&{,])[–—―](?=[A-Za-z])/g;
function programAndDashViews(views: string[], ps: boolean): string[] {
  const out: string[] = [];
  for (const view of views) {
    const dashed = ps ? view.replace(DASH_LOOKALIKE_PARAM, '-') : view;
    for (const text of dashed === view ? [view] : [view, dashed]) {
      const bare = /\.exe/i.test(text) ? text.replace(EXE_WORD, (_, word: string) => word.toLowerCase()) : text; // lower case: the git rows for -D and -B read case-sensitive
      if (bare !== view) out.push(bare);
      if (text !== view) out.push(text);
    }
  }
  return out;
}

// Every segment row names one of these (the rows' own need words, plus the Fabric words of their heads). A line without them is not read further.
// Built from the rows, so a new row is read by the backstop without a second list to keep (card reaper-apply-guard: the old fixed list skipped its words).
const SEGMENT_HINT = new RegExp(['fabric', 'capacit', 'dataAccessRoles', ...BACKSTOP.map((p) => p.need)].filter(Boolean).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'i');

function matchSegmentRow(part: string): string | null {
  const lower = part.toLowerCase();
  for (const p of BACKSTOP) {
    if (p.need && !lower.includes(p.need)) continue;
    const found = p.find.exec(part);
    if (found && p.whole.test(part.slice(found.index))) return p.name;
  }
  return null;
}

/** The ways one line is read, with no quote reading: any view that matches asks. */
function segmentViews(line: string, tool: string): Set<string> {
  const bases = [line, line.replace(/["']/g, ''), line.replace(/["'\\]/g, ''), line.replace(/`/g, ''), line.replace(/["'`]/g, '')];
  // A closer or separator glued to the target (`dataAccessRoles)`, `...Roles&`) fails an end anchor: space views
  // too. The separator view cuts nothing, so a quoted separator earlier in the line keeps the head with the target.
  return new Set(bases.flatMap((base) => [base, stripRedirects(base, tool)])
    .flatMap((view) => [view, view.replace(/[)}]/g, ' '), view.replace(/[;&|]/g, ' ')]));
}

/**
 * The raw-text backstop for the segment rows. parseExecutable does not know comments, heredocs or here-strings, so
 * one quote mark in them hid every later line. This reads the command text itself, never a view that a parser cut
 * down; its one exemption is the literal .md or .txt document of blankDocHeredocBody. A quoted mention asks too.
 */
function namesSegmentCall(command: string, tool: string): string | null {
  const text = tool === 'PowerShell' ? command : blankDocHeredocBody(command);
  // A Bash backslash-newline joins with NOTHING (`fab\<newline>ric` runs as fabric), so a word split that way is
  // rebuilt too. PowerShell: a backtick-newline is whitespace, so the space join above is the right reading there.
  const bashJoined = tool === 'PowerShell' ? [] : text.replace(/\\\r?\n/g, '').split('\n');
  const lines = new Set([...text.split('\n'), ...text.replace(/[\\`]\r?\n/g, ' ').split('\n'), ...bashJoined]);
  for (const line of lines) {
    if (!SEGMENT_HINT.test(line.replace(/["'\\`]/g, ''))) continue;
    for (const view of segmentViews(line, tool)) {
      // The whole line and each statement: a split end lets an end anchor match, and the whole line keeps a call
      // whose quoted argument holds a separator.
      // Two splits, added up: a single "&" glued to the target needs the second one, which also cuts inside "2>&1".
      for (const part of new Set([view, ...view.split(/;|&&|\|\||\|/), ...view.split(/[;&|]/)])) {
        const hit = matchSegmentRow(part);
        if (hit) return hit;
      }
    }
  }
  return null;
}

// Card guard-db-drop (seat ruling 12-10). A DB CLI program word plus a drop verb anywhere in the raw text asks, and so does a
// named SQL file that holds a drop verb. The raw text is read, never a parsed view: the SQL sits inside quotes and heredocs.
// Known limits: `neonctl branches delete` (no SQL), `cat file | psql`, a drop that a mysql `source` or a sqlite3 `.read` pulls in.
const DB_CLI = /(?<![\w.-])(?:Invoke-)?(?:psql|mysql|mariadb|sqlite3|sqlcmd|neonctl)(?:\.exe)?(?![\w-])/i;
// A substring gate: a command without one of these words holds no DB CLI call and costs one scan.
const DB_ANY = /psql|mysql|mariadb|sqlite3|sqlcmd|neonctl|dropdb/i;
// Programs that drop a database by name, with no SQL text: `dropdb prod`, `mysqladmin drop prod`. A mention asks too.
// The scan after the program word is bounded: an unbounded `[^\n;&|]*` was quadratic on a line of repeated program words.
const DB_ADMIN_DROP = /(?<![\w.-])(?:dropdb(?:\.exe)?(?![\w-])|(?:mysqladmin|mariadb-admin)(?:\.exe)?(?![\w-])[^\n;&|]{0,200}\s["']?drop\b)/i;
// A directory change anywhere before the DB call (also after a quote, `then`, `do`, `cd;`, `cd..` or `env -C dir`): a
// relative file name then points somewhere the guard cannot see. A word `cd` elsewhere only makes a relative name ask.
const DB_CD_WORD = /(?<![\w.-])(?:cd|pushd|chdir|sl|Set-Location|Push-Location)(?=[\s;&|)]|$|\.\.)|\benv\b[^;&|\n]{0,80}\s-C|--chdir/i;
const DB_DROP = /\b(?:DROP\s+(?:TABLES?|DATABASE|SCHEMA)\b|TRUNCATE(?:\s+(?!-)[\w"`[]|(?=["`[])))/i;
/**
 * The text with every SQL block comment replaced by a blank, in one linear pass. Three readings, each added to the plain text:
 * 'plain' (the first `*` + `/` closes), 'nested' (Postgres and T-SQL nest block comments) and 'bang' (MySQL runs the text of
 * a `/*!` comment, so its inner text stays). An unclosed comment leaves the rest as text: a drop in it still counts.
 */
function stripBlockComments(sql: string, mode: 'plain' | 'nested' | 'bang'): string {
  let out = '';
  let at = 0;
  for (;;) {
    const open = sql.indexOf('/*', at);
    if (open < 0) return out + sql.slice(at);
    out += sql.slice(at, open);
    const keep = mode === 'bang' && sql[open + 2] === '!';
    let depth = 1;
    let i = open + 2;
    for (; i < sql.length; i += 1) {
      if (mode === 'nested' && sql[i] === '/' && sql[i + 1] === '*') { depth += 1; i += 1; }
      else if (sql[i] === '*' && sql[i + 1] === '/') { depth -= 1; i += 1; if (depth === 0) break; }
    }
    if (depth !== 0) return out + ' ' + sql.slice(open + 2); // unclosed
    out += keep ? ' ' + sql.slice(open + 3, i - 1) + ' ' : ' ';
    at = i + 1;
  }
}
/** A drop verb in SQL text: as written, or with its block comments read three ways. Cheap when the text holds no `/*`. */
function hasDbDrop(sql: string): boolean {
  if (DB_DROP.test(sql)) return true;
  if (!sql.includes('/*')) return false;
  return (['plain', 'nested', 'bang'] as const).some((mode) => DB_DROP.test(stripBlockComments(sql, mode)));
}
const DB_DROP_PATTERN = 'DB drop inside a DB CLI call (DROP TABLE, DROP DATABASE, DROP SCHEMA, TRUNCATE)';
const DB_FILE_PATTERN = 'DB CLI call that reads a SQL file with a drop, or a file the guard cannot read';
const DB_FILE_MAX = 1_048_576;
// A file flag counts only AFTER its own program word: PowerShell's `-f` format operator, `docker compose -f` and
// `docker exec -i` stand before it. psql reads -f/--file, sqlcmd reads -i/--input-file (case-sensitive: psql -F is a
// field separator, mysql -f is --force).
const DB_FILE_FLAGS: Record<string, RegExp> = {
  // getopt: `-f x`, `-fx`, `-1f x` and `-Xf x` all read a file. `-F` (field separator) stays out: the match is case-sensitive.
  // A quoted flag (`"-f" x`) and a long-option prefix (`--fil=x`) read a file too.
  // Only the psql short options that take no argument may stand before the f: `-Ufrank` is user "frank", not a file flag.
  psql: /\s["']?(?:-[aAbeEHnqsStxXwWlz01]*f|--fil(?:e)?)["']?(?:=|\s*)("[^"]*"|'[^']*'|[^\s;&|<>]+)/g,
  // A sqlcmd list may quote each name: `-i "a.sql","b.sql"`.
  sqlcmd: /\s["']?(?:-[Ii]nput[Ff]ile|--input-file|-i)["']?(?:=|\s*)("[^"]*"(?:,"[^"]*")*|'[^']*'(?:,'[^']*')*|[^\s;&|<>]+)/g,
  sqlite3: /\s["']?-init["']?(?:=|\s+)("[^"]*"|'[^']*'|[^\s;&|<>]+)/g,
  // PowerShell parameters ignore case and take any unique prefix: -InputFile, -INPUTFILE, -Inp.
  'invoke-sqlcmd': /\s["']?-inp(?:u(?:t(?:f(?:i(?:l(?:e)?)?)?)?)?)?["']?(?:=|\s*)("[^"]*"|'[^']*'|[^\s;&|<>]+)/gi,
};
const DB_CLI_ALL = new RegExp(DB_CLI.source, 'gi');
// A < redirect, not a heredoc (<<), a process substitution (<( ) or a descriptor copy (<&). `0<` is stdin: it counts.
const DB_FILE_REDIRECT = /(?<!<)<>?(?![<(&])\s*("[^"]*"|'[^']*'|[^\s;&|<>]+)/g;
// One command may name at most this many files and this many bytes of files: a long list of reads would run the hook out of time.
const DB_FILES_MAX = 8;
interface DbBudget { names: Set<string>; bytes: number; }

/** true when the guard must ask about this file name: unreadable, a variable path, too large, or a drop inside. */
function dbFileAsks(arg: string, afterCd: boolean, budget: DbBudget): boolean {
  const name = arg.replace(/^["']|["']$/g, '').trim();
  if (name === '-') return false; // stdin
  if (name === '') return true; // an empty quote pair (`-f ''drop.sql`): the name cannot be read
  if (/[$%`*?]/.test(name)) return true; // a variable, a command substitution or a glob: the file cannot be named
  if (afterCd && !/^(?:[a-zA-Z]:|[\\/]|~)/.test(name)) return true; // a relative name after a cd: the folder is not the hook's
  // A UNC path (`//host/share/x.sql`) can block in statSync on an unreachable host, and no timer stops a native call.
  if (/^[\\/]{2}/.test(name)) return true;
  // On Windows a `/tmp/x.sql` path from Git Bash is not `C:\tmp\x.sql`: only a `/<drive>/` path can be read here.
  if (process.platform === 'win32' && /^\/(?![a-zA-Z]\/)/.test(name)) return true;
  try {
    let file = name.replace(/^~(?=[\\/])/, homedir());
    if (process.platform === 'win32') file = file.replace(/^\/([a-zA-Z])\//, '$1:/');
    if (budget.names.has(file)) return false; // read before in this call, and it held no drop
    budget.names.add(file);
    if (budget.names.size > DB_FILES_MAX) return true;
    const info = statSync(file);
    budget.bytes += info.size;
    if (!info.isFile() || info.size > DB_FILE_MAX || budget.bytes > 2 * DB_FILE_MAX) return true;
    const bytes = readFileSync(file);
    if (bytes.includes(0)) return true; // a NUL byte: UTF-16 or binary, the drop text cannot be read here
    return hasDbDrop(bytes.toString('utf8'));
  } catch {
    return true; // missing, unreadable or not text: fail closed
  }
}

/**
 * The text with the inside of every quoted string blanked (same length): a `;`, `|` or `<` in SQL splits nothing. An escaped
 * character never opens or closes a string (`\` in Bash, a backtick in PowerShell), and the inside of a Bash `$'...'` string
 * takes `\` escapes too. Comments are NOT read here: the caller passes the text with its comments already cut (`uncommented`)
 * and also the text as typed, so a miss in one reading is covered by the other.
 */
function blankQuoted(text: string, ps: boolean, state?: { unbalanced: boolean }): string {
  const esc = ps ? '`' : '\\';
  let out = '';
  let open = '';
  let ansi = false;
  const done = (): string => {
    if (state) state.unbalanced = open !== '';
    return out;
  };
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (!open) {
      if (c === esc && i + 1 < text.length) {
        out += c + text[i + 1];
        i += 1;
      } else {
        if (c === '"' || c === "'") {
          open = c;
          ansi = !ps && c === "'" && text[i - 1] === '$';
        }
        out += c;
      }
    } else if (c === open) {
      open = '';
      ansi = false;
      out += c;
    } else if (c === esc && (open === '"' || ansi) && i + 1 < text.length) {
      out += '  ';
      i += 1;
    } else {
      out += ' ';
    }
  }
  return done();
}

/**
 * One reading of the text: the statements, each DB program word, and the file flags or redirects after it. `view` and `orig`
 * have the same length; `view` decides where a statement ends, `orig` gives the file name. A word owns the text up to the
 * next DB program word, so the cost is one pass. `redirects`: 'all' reads every `<`, 'path' only one that names a path.
 */
function dbFileScan(view: string, orig: string, redirects: 'all' | 'path', budget: DbBudget, linesOnly = false): boolean {
  const bounds: Array<[number, number]> = [];
  let from = 0;
  // `linesOnly`: a statement is a line. Used when the quotes do not balance (an apostrophe in a heredoc body, say): the text
  // cannot be cut at a `;` that may sit inside a string, so a flag after one is still read. It can only add an ask.
  for (const cut of view.matchAll(linesOnly ? /\r?\n/g : /\r?\n|;|&&|\|\||\|/g)) {
    bounds.push([from, cut.index]);
    from = cut.index + cut[0].length;
  }
  bounds.push([from, view.length]);
  const firstCd = view.search(DB_CD_WORD); // one scan: a per-word prefix scan was quadratic on a line of DB words
  const hit = (m: RegExpMatchArray, at: number, afterCd: boolean, isRedirect: boolean, sqlcmd: boolean): boolean => {
    const stop = at + (m.index ?? 0) + m[0].length;
    const arg = orig.slice(stop - m[1].length, stop);
    // Inside quotes a `<` is a SQL comparison (`< 3`, `< b.ts`, `< 0.5`) unless its target looks like a path, and `<>` is
    // SQL not-equal there (`<> '/tmp/a'`). The unquoted reading still reads `<>file` as a read-write redirect.
    if (isRedirect && redirects === 'path' && (m[0].startsWith('<>') || !/[\\/~$]|\.sql(?!\w)/i.test(arg))) return false;
    // only sqlcmd takes a comma list of files (-i a.sql,b.sql); a comma in another name is part of the name
    return (sqlcmd && !isRedirect ? arg.split(',') : [arg]).some((f) => dbFileAsks(f, afterCd, budget));
  };
  for (const [a, b] of bounds) {
    const seg = view.slice(a, b);
    const words = [...seg.matchAll(DB_CLI_ALL)];
    if (words.length === 0) continue;
    const afterCd = firstCd >= 0 && firstCd < a + (words[0].index ?? 0);
    // A redirect may stand anywhere in the statement, before the program word too (`<drop.sql psql mydb`).
    for (const m of seg.matchAll(DB_FILE_REDIRECT)) if (hit(m, a, afterCd, true, false)) return true;
    // Each program's flags are read from its first word to the statement end, once per program: another DB word inside the
    // arguments (`psql -h mysql -f drop.sql`) must not cut the tail. One pass per distinct program, so the cost stays linear.
    const seen = new Set<string>();
    for (const word of words) {
      const program = word[0].toLowerCase().replace(/\.exe$/, '');
      const re = DB_FILE_FLAGS[program];
      if (!re || seen.has(program)) continue;
      seen.add(program);
      const start = a + (word.index ?? 0);
      for (const m of view.slice(start, b).matchAll(re)) if (hit(m, start, afterCd, false, program.endsWith('sqlcmd'))) return true;
    }
  }
  return false;
}

function namesDbDrop(command: string, tool: string): string | null {
  if (typeof command !== 'string' || !DB_ANY.test(command)) return null;
  const text = tool === 'PowerShell' ? command : blankDocHeredocBody(command);
  // A line continuation (`\` or a backtick, then a newline) puts a flag on its own line: join it with a blank.
  const joinContinuations = (s: string): string => s.replace(/[\\`]\r?\n/g, ' ');
  const joined = joinContinuations(text);
  if (DB_ADMIN_DROP.test(text) || DB_ADMIN_DROP.test(joined)) return DB_DROP_PATTERN;
  if (!DB_CLI.test(text)) return null;
  if (hasDbDrop(text) || hasDbDrop(joined)) return DB_DROP_PATTERN;
  const budget: DbBudget = { names: new Set(), bytes: 0 };
  // Readings, added up. Text: as typed, and with its comments cut (the comments are cut BEFORE the continuations are joined:
  // a `\` at the end of a comment line does not continue it). View: the quoted text blanked (a `;` or `<` inside SQL cuts
  // nothing) and as is (a call inside a `bash -c "..."` payload). A redirect inside quotes counts only when its target looks
  // like a path.
  const ps = tool === 'PowerShell';
  for (const t of new Set([joinContinuations(uncommented(text, tool)), joined])) {
    const state = { unbalanced: false };
    const view = blankQuoted(t, ps, state);
    if (dbFileScan(view, t, 'all', budget) || dbFileScan(t, t, 'path', budget)) return DB_FILE_PATTERN;
    // The quotes do not balance (an apostrophe in a heredoc body or a comment form the readings do not cut): read each line whole.
    if (state.unbalanced && dbFileScan(t, t, 'all', budget, true)) return DB_FILE_PATTERN;
  }
  return null;
}

// A PowerShell here-string opener. PowerShell 7 and Windows PowerShell take any blank before the newline, NEL (U+0085)
// included, which `\s` does not hold. Sticky: it reads at lastIndex only.
const PS_HERE_OPENER = /@['"](?:[^\S\r\n]|\u0085)*\r?\n/y;

/**
 * The text without its comments. parseExecutable does not know comments, so a quote in one (`# it's`) swallowed
 * the next lines. The EAS check reads this as a SECOND view, so it can only add an ask.
 */
function uncommented(text: string, tool = 'Bash'): string {
  const ps = tool === 'PowerShell';
  // PowerShell: a backslash is a path character, the backtick escapes (and not inside single quotes).
  const escape = ps ? '`' : '\\';
  let out = '';
  let open = '';
  // PowerShell only: the index of the last token end (a closing quote, } or ]). A # right after it starts a comment there
  // (`Write-Output "x"# it's` prints x), where Bash joins `"x"#` into one word. Card guard-ps-hash-after-quote.
  let tokenEnd = -2;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (!open && ps) {
      // `<# ... #>` is a block comment. A here-string (`@'` or `@"`, blanks, then a newline, closed by `'@` or `"@` at a
      // line start) is data: both can hold a quote mark that would pair with a later one. Each becomes an empty string.
      if (c === '<' && text[i + 1] === '#') {
        const end = text.indexOf('#>', i + 2);
        i = end < 0 ? text.length : end + 1;
        out += ' ';
        continue;
      }
      PS_HERE_OPENER.lastIndex = i;
      if (c === '@' && PS_HERE_OPENER.test(text)) {
        const quote = text[i + 1];
        const close = text.indexOf(`\n${quote}@`, i + 2);
        i = close < 0 ? text.length : close + 2; // the index of the closing '@
        out += `${quote}${quote}`;
        continue;
      }
    }
    if (!open && c === '#' && (i === 0 || /[\s;&|()]/.test(text[i - 1]) || (ps && tokenEnd === i - 1))) {
      while (i + 1 < text.length && text[i + 1] !== '\n') i += 1;
      continue;
    }
    out += c;
    if (c === escape && open !== "'") out += text[++i] ?? '';
    else if (c === open) { open = ''; tokenEnd = i; }
    else if (!open && (c === '"' || c === "'")) open = c;
    else if (!open && (c === '}' || c === ']')) tokenEnd = i;
  }
  return out;
}

/**
 * Test SEGMENT_PATTERNS against each top-level command segment (quotes kept). Joining continuations
 * first matters: otherwise a multi-line Invoke-RestMethod splits into segments no pattern can see whole.
 */
export function classifySegments(view: string, tool: string, parse = parseExecutable): string | null {
  try {
    for (const seg of parse(normalizeEscapes(view, tool)).segments) {
      // A row whose need word the segment lacks cannot match: skip it before the regex runs (card reaper-apply-guard: a padded line cost a scan per row).
      const lower = seg.toLowerCase();
      for (const p of SEGMENT_PATTERNS) if ((!p.need || lower.includes(p.need)) && p.re.test(seg)) return p.name;
    }
    // PowerShell: `\` never escapes a quote (`cd "C:\app\"; eas build` runs eas). parseExecutable follows bash
    // rules, so a run of backslashes before a quote is doubled here, for this check only. The word stays whole.
    const text = normalizeEscapes(view, tool);
    const evened = (run: string, at: number, all: string): string => (/["']/.test(all[at + run.length] ?? '') ? run + run : run);
    const typed = tool === 'PowerShell' ? text.replace(/\\+/g, evened) : text;
    for (const read of new Set([typed, uncommented(typed, tool)])) {
      for (const seg of parse(read).segments) if (isOutwardEasCommand(seg, tool, splitCommand)) return EAS_PATTERN;
    }
  } catch (err) {
    // Fail closed: a text that names an EAS word asks by that name. Any other throw passes on and becomes a verdict.
    if (EAS_WORD.test(view)) return EAS_PATTERN;
    throw err;
  }
  return null;
}

// Layer 2, fail-closed: an interpreter word (any path prefix, optional .exe) with an exec flag later in
// the segment. The wrapper regexes above miss launchers and option shapes they do not list; this
// does not try to parse them. It deletes every quote char from the raw segment and tests the patterns.
// It runs only on segments the wrapper regexes did NOT match: a matched wrapper's payload is classified
// already. Each interpreter has its own exec flag (H2): POSIX `-c` is lowercase only (git's `-C` is a
// folder), and `/c` `/k` count only for cmd and only before whitespace or a quote (not `/c/Users/...`).
const INTERPRETERS: Array<{ word: RegExp; flag: RegExp }> = [
  { word: /(?<![\w.-])(?:bash|sh|zsh|dash|ksh|ash)(?:\.exe)?\b/i, flag: new RegExp(POSIX_EXEC_FLAG) },
  { word: /(?<![\w.-])(?:pwsh|powershell)(?:\.exe)?\b/i, flag: new RegExp(PWSH_EXEC_FLAG, 'i') },
  { word: /(?<![\w.-])cmd(?:\.exe)?\b/i, flag: /\s\/[ck](?=\s|["']|$)/i },
];

function runsInterpreter(stripped: string): boolean {
  // Any later word of the same family sits after the first one, so testing from the first is enough.
  return INTERPRETERS.some(({ word, flag }) => {
    const at = stripped.search(word);
    return at >= 0 && flag.test(stripped.slice(at));
  });
}

/** The text after the first interpreter's exec flag, or null. SEGMENT_PATTERNS anchor at a command start. */
function afterExecFlag(text: string): string | null {
  for (const { word, flag } of INTERPRETERS) {
    const at = text.search(word);
    const m = at >= 0 ? flag.exec(text.slice(at)) : null;
    if (m) return text.slice(at + m.index + m[0].length);
  }
  return null;
}

function classifyInterpreterSegments(segments: string[], tool: string): string | null {
  for (const seg of segments) {
    if (!runsInterpreter(stripQuotedStrings(seg, tool))) continue;
    const dequoted = normalizeGitGlobalOptions(dropQuotes(seg));
    for (const p of [...DESTRUCTIVE_PATTERNS, ...POWERSHELL_PATTERNS]) if (p.re.test(dequoted)) return p.name;
    // B3: a Fabric call after the exec flag (`nice -n 5 bash -c "az fabric capacity suspend ..."`).
    const payload = afterExecFlag(dequoted);
    if (payload !== null) {
      const lowerPayload = payload.toLowerCase();
      for (const p of SEGMENT_PATTERNS) if ((!p.need || lowerPayload.includes(p.need)) && p.re.test(payload)) return p.name;
    }
    if (payload !== null && splitCommand(payload).some((s) => isOutwardEasCommand(s, tool, splitCommand))) return EAS_PATTERN;
  }
  return null;
}

// Redirect operators that sit BETWEEN a command's words (`rm 2>&1 -rf x`, `git>log reset --hard`,
// `bash -c >log "rm -rf x"`). A redirect does not change the command's argv, but it breaks three things:
// the `[^;&|\n]*` scans stop at the `&` of `2>&1`/`&>`/`>&2` and the `|` of `>|`; the segment anchors
// (Fabric patterns, wrapper regexes) stop at a redirect before or inside the command; and parseExecutable
// cuts a segment at the `&` of `2>&1`.
// stripRedirects blanks each redirect and its target word, outside quotes, so the same patterns see the
// bare command. Ops: &> &>> > >> >| >& < <& <> <<<. NOT `<<` (a heredoc: executableView reads its marker;
// HEREDOC_RES below takes one that sits between words) and NOT `>(`/`<(` (a process substitution, which
// runs a command). An fd number counts only at the start of a word (`build2>log` keeps `build2`; Bash also
// takes `{fd}>`); PowerShell also takes `*>`. Target: one word, quoted parts kept whole, so `>"my log"` goes
// entirely. A target the regex cannot take WHOLE (`$( )` nested twice or over 300 items, `${...}` with a
// space, an unclosed backtick) matches nothing: the redirect stays in the text, so no half of it is blanked
// and the rest never hides the next word. unparsedRedirect reports that case. Every alternative is
// disjoint, so the scan is linear.
const REDIR_OPS = String.raw`&>>?|<<<|>>|>\||>&|<&|<>|>(?!\()|(?<!<)<(?![<(])`;
const redirectRegex = (tool: string): RegExp => {
  const ps = tool === 'PowerShell';
  const quoted = (ps ? PS_QUOTED : BASH_QUOTED).source;
  // One target character. `$` only when no `(` or `{` follows, and no Bash backtick: those open a substitution
  // that `subst` below must take whole.
  const plain = ps ? String.raw`(?:[^\s;&|<>()'"\x60$]|\$(?![({]))` : String.raw`(?:[^\s;&|<>()'"\\\x60$]|\$(?![({]))`;
  const fd = String.raw`(?:(?<![^\s;&|(])${ps ? String.raw`(?:\d+|\*)` : String.raw`(?:\d+|\{\w+\})`})?`;
  // A `$(...)` target (one nesting level, at most 300 items: an unclosed one costs a bounded scan), a Bash
  // backtick pair, or a plain `${name:-x}` goes whole, so `>$(echo log) "rm -rf x"` leaves the payload.
  const subst = String.raw`\$\((?:[^()]|\([^()]*\)){0,300}\)|\$\{[^{}\s]*\}` + (ps ? '' : '|`[^`]{0,300}`');
  // The target group is atomic (lookahead plus backreference): it never backs off to a shorter target. After it
  // no `$`, backtick or `(` may follow, or the target was cut inside `>a$(b $(c $(d)))` and half of it would go.
  return new RegExp(`(${quoted})|${fd}(?:${REDIR_OPS})[ \\t]*(?=((?:${quoted}|${subst}|${plain})+))\\2(?![$\\x60(])`, 'g');
};
const REDIRECT_RES: Record<string, RegExp> = { Bash: redirectRegex('Bash'), PowerShell: redirectRegex('PowerShell') };
// A heredoc marker with another word after it on the same line (`git <<EOF reset --hard`, `bash -c <<EOF "rm -rf x"`).
// The shell reads the body from the next lines and runs the line as `git reset --hard`, so the marker goes.
// A marker with nothing after it (`cat <<EOF`, `bash <<EOF`) stays: executableView reads it. This pass runs
// after the redirect pass, so `<<EOF >log reset --hard` has lost its `>log` first. The body lines stay in the text.
const heredocRegex = (tool: string): RegExp => {
  const quoted = (tool === 'PowerShell' ? PS_QUOTED : BASH_QUOTED).source;
  return new RegExp(String.raw`(${quoted})|(?<!<)<<(?!<)-?[ \t]*(?:\\?\w+|${quoted})(?=[ \t]+[^\s;&|<>])`, 'g');
};
const HEREDOC_RES: Record<string, RegExp> = { Bash: heredocRegex('Bash'), PowerShell: heredocRegex('PowerShell') };

/** `text` with every unquoted redirect (operator and target) replaced by one space. Quotes and escapes stay. */
export function stripRedirects(text: string, tool: string = 'Bash'): string {
  const key = tool === 'PowerShell' ? 'PowerShell' : 'Bash';
  const keepQuoted = (m: string, quoted?: string): string => (quoted !== undefined ? quoted : ' ');
  return text.replace(REDIRECT_RES[key], keepQuoted).replace(HEREDOC_RES[key], keepQuoted);
}

// A redirect operator followed, before the next blank, by the opener of a substitution: stripRedirects left it
// because it could not take the target whole (`>$(a $(b $(c)))`), or it is a process substitution used as a
// target (`> >(cat)`, `< <(echo)`). Whatever follows may hold the next word of the command. Quoted text is skipped.
const UNPARSED_REDIRECT_RE = new RegExp(
  String.raw`(${BASH_QUOTED.source})|[<>][ \t]*(?:[^\s;&|<>()'"\\\x60$]|\$(?![({]))*(?:\$[({]|\x60|[<>]\()`,
  'g',
);
// The words of the destructive patterns, loosely: no order, no flags. A text with an unparsed redirect is
// flagged only when it names a guarded verb, so `ls >$(a $(b $(c)))` stays allowed. Each row is a list of word
// tests, all of which must hit the text, so the check is linear.
const GUARDED_VERBS: RegExp[][] = [
  [/(?<![-\w.])(?:rm|rmdir|rd|del|erase|ri|find|xargs|rsync|dd|shred|wipefs|blkdiscard|truncate|Remove-Item)(?![-\w])|\bmkfs\b/i],
  [/\bgit\b/i, /\b(?:reset|clean|push|checkout|restore|switch|branch|worktree|submodule|rebase|stash|update-ref|reflog|gc|filter-branch|filter-repo)\b/i],
  [/\bdocker(?:-compose)?\b/i, /\b(?:prune|rm|rmi|down)\b/i],
  [/\b(?:az|fab|curl|irm|iwr)(?:\.exe|\.cmd)?\b|\bInvoke-\w+|\b(?:Suspend|Resume|Update|Remove)-AzFabricCapacity\b/i, /capacit|dataAccessRoles/i],
  [EAS_WORD],
  // Card reaper-apply-guard: the worktree reaper applied, a start of its task, and its wrapper script.
  [/reap-worktrees/i, /--apply/i],
  [/\bschtasks\b/i, /CCv3-Worktree-Reaper/i],
  [/Start-ScheduledTask/i, /CCv3-Worktree-Reaper/i],
  [/scheduled-worktree-reaper/i],
];

// The rows of the pattern tables that name no guarded verb: a block-device write and the .NET delete. Both are linear;
// the whole tables are not (an unfinished start scans to the end of the text each time).
const RAW_ONLY = [/(?:>|of=)\s*\/dev\/(?:sd|nvme|disk|hd)/i, /\[(?:System\.)?IO\.Directory\]::Delete/i];

/**
 * Card guard-raw-text-backstop: a guarded verb in the text as typed, or in the text the shell reads after it joins
 * continuations (`git res\<newline>et` runs reset). Two views, so a join can only add an ask. Card guard-split-verb-reset adds the
 * split-word readings of splitViews (`git re''set` runs reset).
 */
function namesGuardedVerb(command: string, tool: string): boolean {
  const joined = normalizeEscapes(command, tool);
  return [command, joined, ...splitViews(command, joined, tool)]
    .some((view) => GUARDED_VERBS.some((words) => words.every((w) => w.test(view)))
      || RAW_ONLY.some((p) => p.test(view)));
}

function unparsedRedirect(bare: string): string | null {
  let found = false;
  bare.replace(UNPARSED_REDIRECT_RE, (m, quoted?: string) => { if (quoted === undefined) found = true; return m; });
  if (!found || !GUARDED_VERBS.some((words) => words.every((w) => w.test(bare)))) return null;
  return 'unparsed redirect target';
}

export function classifyDestructive(command: string, depth = 0, tool: string = 'Bash', heredocs = true): string | null {
  if (depth > 0) return readCommand(command, depth, tool, heredocs);
  return readUnderDeadline(command, () => readCommand(command, depth, tool, heredocs));
}

/**
 * Card guard-classifier-deadline. A hook past its 5 s limit asks nothing, so the command runs. A pattern row that rescans a
 * long text from each start (`\bgit\s+push\b[^&|;]*--mirror`) is one uninterruptible call: no check between calls can stop it.
 * A vm timeout can. A command of DEADLINE_MIN_CHARS or more is read under one deadline; past it the read stops and asks.
 * A shorter command is far under the limit, so it takes no wrapper and pays no vm cost (about 1.6 ms a call), unless the
 * caller forces one (`always`: the guard does for a desktop-commander shell, which is read in two dialects and cost 3 to 4 s
 * under 10,000 characters). The guard wraps its whole decide() read, so the dialects, the quotes-kept reading and the EAS
 * backstop share one deadline. A read already under a deadline takes no second one.
 */
const DEADLINE_MIN_CHARS = 10_000;
let deadlineMs = 3_000;
let underDeadline = false;
export const DEADLINE_PATTERN = 'command too slow to read';
/** Test seam: the deadline in ms. Returns the old value. */
export function setClassifierDeadline(ms: number): number {
  const old = deadlineMs;
  deadlineMs = ms;
  return old;
}
export function readUnderDeadline(command: string, read: () => string | null, always = false): string | null {
  if (underDeadline || typeof command !== 'string' || (command.length < DEADLINE_MIN_CHARS && !always)) return read();
  underDeadline = true;
  try {
    return runWithTimeout(read);
  } finally {
    underDeadline = false;
  }
}
const READ_SLOT = '__ccv3ClassifierRead';
let runReadScript: Script | undefined; // made at the first long read, so a hook that never reads one does not pay for the compile
function runWithTimeout(read: () => string | null): string | null {
  const slots = globalThis as unknown as Record<string, (() => string | null) | undefined>;
  const before = slots[READ_SLOT];
  slots[READ_SLOT] = read;
  runReadScript ??= new Script(`globalThis.${READ_SLOT}()`);
  try {
    return runReadScript.runInThisContext({ timeout: deadlineMs }) as string | null;
  } catch (err) {
    if ((err as { code?: string } | null)?.code !== 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw err;
    return DEADLINE_PATTERN; // the stop leaves no `finally` behind: readCommand sets its own flags again at each depth-0 entry
  } finally {
    slots[READ_SLOT] = before;
  }
}

/**
 * Add-only scans. The text as typed comes first, so every old match stays (including `> /dev/sda`, which needs
 * its `>`). Only when that finds nothing do the others run: the text with its line continuations joined
 * (`git \<newline>push --force`: the patterns and the quote strip read the raw text), then each of those
 * with its redirects blanked, then the fail-closed row for a redirect target nothing could read.
 * A parser that throws is a verdict too (fail closed): the backstops still run, then the parse error is the pattern.
 * It is returned at every depth, so the catch around a wrapper payload cannot swallow it.
 * A throw in the depth-0 backstop readings leaves this function, and the guard's decideOrAsk answers it.
 */
function readCommand(command: string, depth: number, tool: string, heredocs: boolean): string | null {
  let hit: string | null = null;
  let failed: string | null = null;
  if (depth === 0) lineDeadline = 0; // a stop inside the line reading leaves it set: a payload read must not see it
  if (depth === 0) payloadMemo.clear(); // one depth-0 call, one memo (a stop leaves entries behind: the next call starts clean)
  if (depth > 0 && lineDeadline && performance.now() > lineDeadline) return LINE_BUDGET_PATTERN;
  // The size bar reads the WHOLE command, before anything walks it (card guard-size-bar-fix). A payload is never longer than its
  // command, so over the bar the extra reading runs at no depth and a large nested command costs what the other readings cost.
  const overBar = depth === 0 && typeof command === 'string' && command.length > HEREDOC_SIZE_BAR && /<<(?!<)/.test(command);
  if (depth === 0) wholeCommandOverBar = overBar;
  if (depth === 0) wholeCommandStart = performance.now();
  try {
    hit = classifyShell(command, depth, tool, heredocs);
  } catch (err) {
    failed = parseErrorPattern(err);
  }
  if (hit || typeof command !== 'string') return hit ?? failed;
  // A wrapper payload (bash -c, pwsh -Command, a substitution) is read comment-free too: the outer quotes hid its
  // comment from the depth-0 reading. The other backstops read the whole raw text, payload included, at depth 0.
  if (depth > 0) return classifyUncommented(command, tool, failed, depth) ?? (heredocs ? classifyNeutralized(command, tool, failed, depth) : null) ?? failed;
  // The backstops: the raw text, no parser, after every parsed reading found nothing.
  return namesSegmentCall(command, tool) ?? namesDbDrop(command, tool) ?? (namesOutwardEas(command) ? EAS_PATTERN : null)
    ?? classifyUncommented(command, tool, failed) ?? (heredocs ? classifyNeutralized(command, tool, failed) : null)
    // Over the bar the extra reading did not run: a heredoc command that names a guarded verb asks on its raw text.
    ?? failed ?? (overBar && namesGuardedVerb(command, tool) ? BIG_HEREDOC_PATTERN : null)
    ?? namesLineCall(command, tool);
}

/**
 * Card guard-raw-text-backstop: each line of the raw text, and each continuation-joined line, read ALONE by the same
 * patterns. A quote, comment, case or heredoc state that is read wrong on one line cannot hide a row on another, so no
 * test for "is the reading unsure" is needed. Add-only and last: a parse error or another reading answers first. Its one
 * exemption is the literal .md or .txt document of blankDocHeredocBody. It runs for a Bash reading only (a PowerShell
 * here-string line would newly ask; desktop-commander text is read as Bash), and only when the joined text holds a
 * hint of a state the reading has lost its place in (LOST_STATE_HINTS). A multi-line string in such a
 * command is read line by line too, so it can ask without need. Over the size bar a command with a heredoc is not read
 * by line. A hook past its time limit asks nothing, so the
 * reading stops at a deadline for the whole call and asks.
 */
// A heredoc opener; the words case and esac (a case word can hold spaces, quotes and newlines); or an ANSI-C string with
// an escaped quote. All are tested on the continuation-joined text.
const LOST_STATE_HINTS: RegExp[][] = [[/(?<!<)<<(?!<)/], [/\bcase\b/, /\besac\b/], [/\$'(?:[^'\\]|\\[\s\S])*\\'/]];
const lostState = (text: string): boolean => LOST_STATE_HINTS.some((all) => all.every((w) => w.test(text)));
const LINE_DEADLINE_MS = 2_500;
export const LINE_BUDGET_PATTERN = 'command too large to read line by line';
function namesLineCall(command: string, tool: string): string | null {
  // Over the bar namesGuardedVerb already asked on any guarded verb or device write in the raw text, which covers every line.
  if (wholeCommandOverBar || tool === 'PowerShell') return null;
  const joined = normalizeEscapes(command, tool);
  if (!lostState(joined)) return null;
  const text = blankDocHeredocBody(command); // the document exemption of namesSegmentCall: direct callers rely on it
  const whole = normalizeEscapes(text, tool);
  const lines = new Set([...text.split('\n'), ...whole.split('\n')]);
  lines.delete(command); // the whole command, already read
  lines.delete(whole);
  const stopAt = wholeCommandStart + LINE_DEADLINE_MS; // counted from the start: the other readings spend time too
  lineDeadline = stopAt;
  try {
    for (const line of lines) {
      // Some rows rescan one line from each start, and the deadline is not checked inside a row: a long line asks unread.
      if (line.length > HEREDOC_SIZE_BAR) return LINE_BUDGET_PATTERN;
      const hit = classifyDestructive(line, 1, tool, false); // asks LINE_BUDGET_PATTERN itself past the deadline
      if (hit) return hit;
    }
    return null;
  } finally {
    lineDeadline = 0;
  }
}

/**
 * Card guard-heredoc-apostrophe: the command with the quote marks of its heredoc bodies blanked (neutralizeHeredocBodies), read
 * again, with its comments cut out as well. Add-only, like classifyUncommented. Bash only: PowerShell has no heredoc.
 */
function classifyNeutralized(command: string, tool: string, failed: string | null, depth = 0): string | null {
  if (tool === 'PowerShell' || wholeCommandOverBar) return null;
  const bare = neutralizeHeredocBodies(command);
  if (bare === command) return null;
  try {
    // heredocs = false: a payload read from here is not neutralized again, so the readings do not multiply per level.
    return classifyShell(bare, depth, tool, false) ?? classifyUncommented(bare, tool, failed, depth, false);
  } catch (err) {
    return failed ?? parseErrorPattern(err);
  }
}

/**
 * Card guard-split-word: a quote mark in a comment (`# it's`) pairs with a LATER quote, and parseExecutable then reads
 * the lines between them as one string. The segment rows have their own raw-text backstop; the git and delete rows
 * did not. This reads the command with its comments cut out, so the rows after a comment see their own quotes.
 * Add-only: it runs after every other reading found nothing, so it can only add an ask.
 */
function classifyUncommented(command: string, tool: string, failed: string | null, depth = 0, heredocs = true): string | null {
  const bare = uncommented(command, tool);
  if (bare === command) return null;
  try {
    return classifyShell(bare, depth, tool, heredocs);
  } catch (err) {
    return failed ?? parseErrorPattern(err); // a throw here is a verdict too: the same fail-closed answer as above
  }
}

export const PARSE_ERROR_PREFIX = 'parse error';

/** The pattern name for a text the guard could not read. A RegExp error quotes its whole source first, so the cause is at the end. */
export function parseErrorPattern(err: unknown): string {
  const error = err instanceof Error ? err : new Error(String(err));
  const cause = error.message.slice(error.message.lastIndexOf('/: ') + 1).replace(/^: /, '').slice(-60);
  return `${PARSE_ERROR_PREFIX} (${error.name}: ${cause})`;
}

function classifyShell(command: string, depth: number, tool: string, heredocs = true): string | null {
  const hit = classifyText(command, depth, tool, heredocs);
  if (hit || typeof command !== 'string') return hit;
  const joined = normalizeEscapes(command, tool);
  // Card guard-split-verb-reset: the same text with each split word joined (`re''set` as `reset`), also after the continuation join.
  const oldVariants = new Set([command, joined, spaceJoined(command, tool)]);
  const variants = [...new Set([...oldVariants, ...splitViews(command, joined, tool)])];
  for (const text of variants.slice(1)) {
    const joinedHit = classifyText(text, depth, tool, heredocs);
    if (joinedHit) return joinedHit;
  }
  if (!/[<>]/.test(command)) return null;
  let lastBare = command; // the old readings keep their own "last" text, so the fail-closed row asks exactly as before
  const joinBares: string[] = []; // each stripped joined reading is checked too: a join must not replace a text that asked
  for (const text of variants) {
    const bare = stripRedirects(text, tool);
    if (bare === text) continue;
    if (oldVariants.has(text)) lastBare = bare;
    else joinBares.push(bare);
    const bareHit = classifyText(bare, depth, tool, heredocs);
    if (bareHit) return bareHit;
  }
  const unparsed = unparsedRedirect(lastBare);
  if (unparsed) return unparsed;
  for (const bare of joinBares) {
    const hit = unparsedRedirect(bare);
    if (hit) return hit;
  }
  return null;
}

/**
 * Pattern scan with the quotes NOT blanked. Add-only: it runs after the normal scans found nothing.
 * Use it for a shell the guard cannot name (Desktop Commander may run cmd.exe). In cmd.exe a single
 * quote is a plain character and & is a command break, so a quoted delete after & still runs.
 * It reads the top-level pattern table and the segment table (SEGMENT_PATTERNS). No wrapper or
 * interpreter layer, no recursion.
 */
export function classifyQuotesKept(command: string, tool: string = 'Bash'): string | null {
  if (!command || typeof command !== 'string') return null;
  const patterns = tool === 'PowerShell' ? [...DESTRUCTIVE_PATTERNS, ...POWERSHELL_PATTERNS] : DESTRUCTIVE_PATTERNS;
  const joined = normalizeEscapes(command, tool);
  for (const text of new Set([command, joined, spaceJoined(command, tool), ...splitViews(command, joined, tool)])) {
    const scan = normalizeGitGlobalOptions(normalizeGitWrappers(text));
    for (const p of patterns) if (p.re.test(scan)) return p.name;
    // The segment table (Fabric calls) too. Each quote mark becomes a break, so a call inside quotes
    // opens a segment. A parse of the real text would keep the whole quoted string as one word.
    // A second view turns each quote mark into a space instead: a quoted URL then stays in its own segment
    // (`az rest --url "https://..."`), and a quoted program name (`"az" rest`) still reads as a word.
    for (const mark of [';', ' ']) {
      const segHit = classifySegments(text.replace(/["']/g, mark), tool);
      if (segHit) return segHit;
    }
  }
  return null;
}

/**
 * Card guard-split-verb-reset: classifyShell reads one command in up to nine ways (PowerShell; Bash five; card guard-exe-iex-dash adds up to nine more for PowerShell and two for Bash, only for a text that holds `.exe` or a dash lookalike), and most ways hold the same wrapper payload, so
 * each payload was read once per way and once per level (the cost grew with the product). The answer for one payload text at one depth
 * is the same in every way, so it is kept for the length of one depth-0 call. A throw is not kept, so it reaches the caller each time.
 */
const payloadMemo = new Map<string, string | null>();
function readPayload(text: string, depth: number, tool: string, heredocs: boolean): string | null {
  const key = `${depth}\u0000${tool}\u0000${heredocs ? 1 : 0}\u0000${text}`;
  if (payloadMemo.has(key)) return payloadMemo.get(key) ?? null;
  const hit = classifyDestructive(text, depth, tool, heredocs);
  payloadMemo.set(key, hit);
  return hit;
}

function classifyText(command: string, depth: number, tool: string, heredocs = true): string | null {
  if (!command || typeof command !== 'string') return null;
  // R2: the top-level scan reads the RAW command, heredoc bodies included, as on fork/main. A body that
  // `cat > x.sh` writes can run on the next line (`bash x.sh`), so prose that names a destructive command asks.
  if (wrapperForcePush(command)) return 'git push --force';
  let scan = normalizeGitGlobalOptions(normalizeGitWrappers(stripQuotedStrings(command, tool)));
  // PowerShell: `` res`et `` runs as reset. Quotes are already stripped, so the escaped letter can go.
  if (tool === 'PowerShell') scan = scan.replace(/`([A-Za-z0-9])/g, '$1');
  const patterns = tool === 'PowerShell' ? [...DESTRUCTIVE_PATTERNS, ...POWERSHELL_PATTERNS] : DESTRUCTIVE_PATTERNS;
  for (const p of patterns) {
    if (p.re.test(scan)) return p.name;
  }
  const view = executableView(command, tool);
  const segHit = classifySegments(view, tool);
  if (segHit) return segHit;
  // No catch here: a parser throw reaches classifyDestructive and becomes a parse-error verdict.
  if (depth < 4) {
    // parseExecutable follows bash rules, where a backtick starts a command substitution.
    // In PowerShell the backtick is only the escape character, so resolve escapes first
    // (normalizeEscapes), or an escaped quote in a message ("say `"git reset --hard`"")
    // parses as a command.
    const { segments, substitutions } = parseExecutable(normalizeEscapes(view, tool));
    const wrapped = segments.map((s) => matchWrapper(s, tool));
    const interpHit = classifyInterpreterSegments(segments.filter((_, i) => wrapped[i] === null), tool);
    if (interpHit) return interpHit;
    // A powershell/pwsh payload runs as PowerShell, whichever tool launched it.
    const payloads = [
      ...wrapped.flatMap((w) => (w ? [{ text: w.payload, tool: w.shell === 'powershell' ? 'PowerShell' : tool }, ...(w.alt && w.alt !== w.payload ? [{ text: w.alt, tool }] : [])] : [])),
      ...substitutions.map((s) => ({ text: s, tool })),
      ...iexPayloads(segments, tool).map((text) => ({ text, tool })),
    ];
    for (const payload of payloads) {
      const inner = readPayload(payload.text, depth + 1, payload.tool, heredocs);
      if (inner) return inner;
    }
  }
  return null;
}
