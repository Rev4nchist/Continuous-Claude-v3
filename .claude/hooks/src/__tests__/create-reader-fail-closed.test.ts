/**
 * The fail-closed trigger (seat ruling 12-17, review round 3 on b926b20c5): "Any doubt says yes".
 * The payloads come from the aegis probes of the round (trig.mjs and extra.mjs). Each row is a way to open a PR for another branch that an earlier
 * trigger missed, or a call the trigger must still leave alone. Failure list:
 *   - a create the trigger misses passes both hooks with no check (the RED rows),
 *   - an ordinary gh call is refused because it holds an expansion (the guard rows),
 *   - a spelling is accepted that the narrow reader used to refuse (the READS lists).
 * Every `fires` row must be may-open AND give one entry in Bash and PowerShell, so the hooks see an entry to judge. The entry is `unread`
 * unless the row is in a READS list, and then it names the head of the command.
 */
import { describe, expect, it } from 'vitest';
import { mayOpenPr, readCreates } from '../shared/create-reader.js';

const R = 'Rev4nchist/Continuous-Claude-v3';
const T = '-f head=feat/y -f base=main -f title=t -F draft=true -F body=@b.md';

const FIRES: Array<[string, string]> = [
  ['control, the accepted form', `gh api repos/${R}/pulls -X POST ${T}`],
  ['env endpoint, quoted', `E=repos/${R}/pulls; gh api "$E" -X POST ${T}`],
  ['env endpoint after &&', `E=repos/${R}/pulls && gh api $E ${T}`],
  ['env repos word', `r=repos; gh api $r/${R}/pulls ${T}`],
  ['xargs with a placeholder', `echo repos/${R}/pulls | xargs -I{} gh api {} -X POST ${T}`],
  ['xargs with no endpoint word', `echo repos/${R}/pulls | xargs gh api -X POST ${T}`],
  ['a variable as the program', `g=gh; $g api repos/${R}/pulls ${T}`],
  ['repositories id path', `gh api repositories/123456/pulls -X POST ${T}`],
  ['double slash after the repo', `gh api repos/${R}//pulls -X POST ${T}`],
  ['double slash before the owner', `gh api repos//${R}/pulls -X POST ${T}`],
  ['a dot segment', `gh api repos/${R}/./pulls -X POST ${T}`],
  ['percent in repos', `gh api repo%73/${R}/pulls -X POST ${T}`],
  ['percent slash', `gh api repos%2F${R}/pulls -X POST ${T}`],
  ['-X GET inside a title', `gh api repos/${R}/pulls -f head=feat/y -f base=main -f title="a -X GET" -F body=@b.md`],
  ['-XGET inside a title', `gh api repos/${R}/pulls -f head=feat/y -f base=main -f "title=x -XGET"`],
  ['a brace list of flags', `gh api repos/${R}/pulls {-X,POST} {-f,head=feat/y} {-f,base=main}`],
  ['a brace list after pr', 'gh pr {create,--fill}'],
  ['a brace list after gh', 'gh {pr,create} --fill'],
  ['an ANSI-C word as create', "gh pr $'create' --fill"],
  ['an ANSI-C word as pr', "gh $'pr' create --fill"],
  ['an ANSI-C word as the path', `gh api $'repos/${R}/pu\\x6cls' -X POST ${T}`],
  ['an ANSI-C word, no method', `gh api $'repos/${R}/pu\\x6cls' ${T}`],
  ['a substitution inside create', 'gh pr cre$(echo ate) --fill'],
  ['a variable inside create', 'u=; gh pr cre${u}ate --fill'],
  ['a variable in a double-quoted GraphQL query', 'gh api graphql -f query="mutation{createPull${u}Request(input:{})}"'],
  ['a substitution in a GraphQL query', 'gh api graphql -f query="mutation{createPull$(echo Request)(input:{})}"'],
  ['a GraphQL query from a file', 'gh api graphql -F query=@q.graphql -f repositoryId=X -f head=feat/y'],
  ['a GraphQL request body from a file', 'gh api graphql --input q.json'],
  ['a GraphQL query in a variable', 'gh api graphql -f query="$Q"'],
  ['a PowerShell concatenated path', `gh api ("repos/${R}/" + "pulls") -X POST ${T}`],
  ['a PowerShell variable path', `$p = 'repos/${R}/pulls'; gh api $p -X POST ${T}`],
  ['a PowerShell splat', `$a = @('api','repos/${R}/pulls','-X','POST','-f','head=feat/y'); gh @a`],
  ['a bash array', `a=(api repos/${R}/pulls -X POST -f head=feat/y -f base=main); gh "\${a[@]}"`],
  ['cmd /c wrapper', `cmd /c "gh api repos/${R}/pulls -X POST ${T}"`],
  ['bash -c wrapper', `bash -c 'gh api repos/${R}/pulls -X POST ${T}'`],
  ['a pwsh -Command wrapper with a concatenated path', `pwsh -Command "gh api ('repos/${R}/' + 'pulls') -X POST ${T}"`],
  ['env prefix', `env GH_HOST=github.com gh api repos/${R}/pulls -X POST ${T}`],
  ['a --hostname', `gh api --hostname github.com repos/${R}/pulls -X POST ${T}`],
  ['a backslash-newline inside the path', `gh api repos/${R}/pu\\\nlls -X POST ${T}`],
  ['upper case path', `gh api REPOS/${R}/PULLS -X POST ${T}`],
  ['a query string', `gh api "repos/${R}/pulls?x=1" -X POST ${T}`],
  ['a trailing slash', `gh api repos/${R}/pulls/ -X POST ${T}`],
  ['a full URL', `gh api https://api.github.com/repos/${R}/pulls -X POST ${T}`],
  ['a repositories URL', `gh api https://api.github.com/repositories/123/pulls -X POST ${T}`],
  ['a lower-case method', `gh api repos/${R}/pulls --method post ${T}`],
  ['--field= and --raw-field=', `gh api repos/${R}/pulls --field=head=feat/y --raw-field=base=main`],
  ['--raw-field only', `gh api repos/${R}/pulls --raw-field head=feat/y --raw-field base=main`],
  ['-F attached only', `gh api repos/${R}/pulls -Fhead=feat/y -Fbase=main`],
  ['gh flags first', `gh -R ${R} api repos/${R}/pulls -X POST ${T}`],
  ['an env prefix for the pager', `GH_PAGER= gh api repos/${R}/pulls -X POST ${T}`],
  ['tabs between words', `gh\tapi\trepos/${R}/pulls\t-X\tPOST\t-f\thead=feat/y`],
  ['a PowerShell backtick escape in the path', `gh api repos/${R}/pu\`lls -X POST ${T}`],
  ['a glob ? in the path', `gh api repos/${R}/pull? -X POST ${T}`],
  ['a glob * in the path', `gh api repos/${R}/pul* -X POST ${T}`],
  ['a glob [] in the path', `gh api repos/${R}/pull[s] -X POST ${T}`],
  ['a heredoc body', `gh api repos/${R}/pulls --input - <<EOF\n{"head":"feat/y","base":"main","title":"t"}\nEOF`],
  ['--input= only', `gh api repos/${R}/pulls --input=p.json`],
  ['stdin by a pipe', `cat p.json | gh api repos/${R}/pulls --input -`],
  ['a quoted path to gh.exe', `"/c/Program Files/GitHub CLI/gh.exe" api repos/${R}/pulls -X POST ${T}`],
  ['a call operator', `& gh api repos/${R}/pulls -X POST ${T}`],
  ['a call operator with a quoted gh', `& 'gh' api repos/${R}/pulls -X POST ${T}`],
  ['a relative gh.exe', `.\\gh.exe api repos/${R}/pulls -X POST ${T}`],
  ['the gh placeholders on the pull list', 'gh api repos/{owner}/{repo}/pulls -X POST -f head=feat/y -f base=main -f title=t'],
  ['a variable as the last path word below pulls', `gh api repos/${R}/pulls/$PR -X PATCH -f state=closed`],
  ['round 2: a substitution in the path', `gh api repos/${R}/pul$(echo l)s -X POST ${T}`],
  ['round 2: a percent code in the path', `gh api repos/${R}/pul%6cs -X POST ${T}`],
  ['round 2: an unknown field', `gh api repos/${R}/pulls -X POST -f head=feat/x -f base=main -f title=t -F draft=true -F body=@b.md -F issue=1`],
  ['round 2: a quote split in pulls', `gh api repos/${R}/pu''lls -X POST ${T}`],
  ['round 2: a glued quoted path', `gh api "repos/${R}/"pulls -X POST ${T}`],
  ['round 2: a quote split in api', `gh a''pi repos/${R}/pulls -X POST ${T}`],
  ['round 2: a quote split in gh', `g''h api repos/${R}/pulls -X POST ${T}`],
  ['round 2: percent in two words', `gh api repo%73/${R}/pul%6cs -X POST ${T}`],
  ['round 2: a PowerShell full splat', `$a = @('api','repos/${R}/pulls','-X','POST','-f','head=feat/y','-f','base=main','-f','title=t','-F','draft=true','-F','body=@b.md'); gh @a`],
  ['round 2: a bash array of the full call', `a=(api repos/${R}/pulls -X POST ${T}); gh "\${a[@]}"`],
  ['round 2: a brace list of every flag', `gh api repos/${R}/pulls {-X,POST} {-f,head=feat/y} {-f,base=main} {-f,title=t} {-F,draft=true} {-F,body=@b.md}`],
  ['round 2: an ANSI-C repos word', `gh api $'repos'/${R}/pulls -X POST ${T}`],
  ['round 2: an ANSI-C word before the path', `gh api $'re\\x70os/${R}/pulls' -X POST ${T}`],
  // Review of 79f86beb2 (critic 2, aegis 3): a query or a fragment behind `pulls` on a variable repo is still the pull list.
  ['a query on a variable repo', `gh api "repos/$R/pulls?x=1" -X POST ${T}`],
  ['a slash and a query on a variable repo', `gh api "repos/$R/pulls/?x=1" -X POST ${T}`],
  ['a fragment on a variable repo', `gh api "repos/$O/pulls#x" -X POST ${T}`],
  ['a dot-dot after a variable', `gh api "repos/${R}/issues/$N/../../pulls#x" -X POST ${T}`],
  // A redirect is skipped with its target only: the flags and words after it still count (critic 3).
  ['a field after a redirect', `gh api repos/${R}/pulls 2>$null -f head=feat/y`],
  ['a method after a redirect to a variable', `gh api repos/${R}/pulls > "$OUT" -X POST -f head=feat/y`],
  ['an expanded word after a redirect target', `gh api repos/${R}/pulls > out.txt $F`],
  // aegis on the first version of the redirect skip: a > or < inside quotes is text, and what follows it may be flags.
  ['a quoted > before a variable, in a subshell', `(gh api repos/${R}/pulls -H 'X-A: >' $M)`],
  ['a quoted > before a variable, in a substitution', `echo "$(gh api repos/${R}/pulls -H 'X-A: >' $M)"`],
  ['a quoted < before a splat, in a subshell', `(gh api repos/${R}/pulls -H 'X-A: <' @p)`],
  ['an escaped quote before a quoted >', `(gh api repos/${R}/pulls -H "X-A: \\" > " $M)`],
  // The full run on ae669c167 (MR2, MR3): a wrapped merge is no create. Every gh pr call of the wrapped text is judged, so one bad one keeps the refusal.
  ['a wrapped merge beside a create', "bash -c 'gh pr merge 12; gh pr create --fill'"],
  ['a wrapped merge beside a variable subcommand', "bash -c 'gh pr merge 12; gh pr $X'"],
  ['a wrapped substitution as the subcommand', "bash -c 'gh pr $(echo create) --fill'"],
  ['a wrapped merge beside an api call', `bash -c 'gh pr merge 12 && gh api repos/${R}/pulls -X POST ${T}'`],
  ['a wrapped PowerShell variable subcommand', 'pwsh -Command "gh pr checks 12; gh pr $sub --fill"'],
  // aegis on the first version of that fix: a harmless view in front must not cover a create that the wrapped shell builds.
  ['a view before a wrapped create with an expanded pr', "bash -c 'gh pr view 1; gh p${U}r create --fill --draft'"],
  ['a view before a wrapped create in PowerShell', 'pwsh -Command "gh pr view 1; gh p$()r create --fill --draft"'],
  ['a view before a wrapped create with two expanded words', "bash -c 'gh pr view 1; g${U}h p${U}r create'"],
  ['a view before a PowerShell joined word', 'pwsh -Command "gh pr view 1; gh (\'p\'+\'r\') create --fill"'],
  ['a view before a word from a pipe', "bash -c 'gh pr view 1; echo rp | rev | xargs -I x gh x create'"],
  // The closed form takes only a space or a tab between words, so a bare new line inside the quotes is no part of it.
  ['a view before a second line', "bash -c 'gh pr view 1\nsource ./open.sh'"],
  // aegis on the closed form: a caret or a backslash before a line end is joined away by the reader, but the wrapped shell keeps it and runs a second
  // command. These two rows hold the rule that the exemption needs a command with no line end.
  ['a second call after a caret line end', `bash -c 'gh pr view 1 ^\ngh api repos/${R}/pulls/. -X POST -f head=feat/y -f base=main'`],
  ['a second call after a backslash line end', `pwsh -c 'gh pr view 1 \\\ngh api repos/${R}/pulls/. -X POST -f head=feat/y -f base=main'`],
  // A GraphQL field with a variable stays a doubt, quoted or not: a quoted variable can still split into more words (`-F query=@file`).
  ['a GraphQL variable without quotes', "gh api graphql -f query='query { viewer { login } }' -f id=$ID"],
  ['a GraphQL variable from a substitution', 'gh api graphql -f query=\'query { viewer { login } }\' -f id="$(cat id.txt)"'],
  ['a GraphQL variable in quotes', "gh api graphql -f query='query($id:ID!){node(id:$id){id}}' -f id=\"$ID\""],
  ['a quoted array in a GraphQL field', 'A=(1 -F query=@m.graphql); gh api graphql -f x="${A[@]}"'],
  ['a quoted nameref in a GraphQL field', 'declare -n r="A[@]"; gh api graphql -f x="$r"'],
  // CLI run 2: the override pre-pr-gate accepts without quotes is no part of the command.
  ['an unquoted PowerShell override', `$env:SKIP_PRE_PR_GATE=1; gh api repos/${R}/pulls -X POST ${T}`],
  // critic on the second fix: PowerShell reads the env drive in any case, and pre-pr-gate accepts it.
  ['a PowerShell override spelled $Env:', `$Env:SKIP_PRE_PR_GATE='1'; gh api repos/${R}/pulls -X POST ${T}`],
  // critic on the second fix: gh takes the file flag glued to its value, also behind its one boolean flag -i.
  ['a GraphQL query file glued to -F', 'gh api graphql -Fquery=@m.graphql'],
  ['a GraphQL query file glued to --field=', 'gh api graphql --field=query=@m.graphql'],
  ['a GraphQL query file behind -iF=', 'gh api graphql -iF=query=@m.graphql'],
];

/** The rows the narrow reader accepts. Every other FIRES row is unread. */
const READS = new Set(['control, the accepted form', '-X GET inside a title', 'a lower-case method', 'an unquoted PowerShell override', 'a PowerShell override spelled $Env:']);
/** Accepted in Bash only: PowerShell splits a word where a quote is glued to it. */
const READS_BASH_ONLY = new Set(['round 2: a quote split in pulls', 'round 2: a glued quoted path']);

// Calls the rule must leave alone (the false-deny guard), and two aegis rows that are not a create at all.
const QUIET: Array<[string, string]> = [
  ['a pr view with a variable number', 'gh pr view $N --json title'],
  ['pr checks with a substitution', 'gh pr checks $(echo 5)'],
  ['an issue comment with a variable path', `gh api repos/${R}/issues/$N/comments -f body=x`],
  ['a reply below one pull request (critic)', `gh api repos/${R}/pulls/$PR/comments/$ID/replies -f body=x`],
  ['an issue write on a literal repo with a variable after it', `gh api repos/${R}/issues/$N -X PATCH -f state=closed`],
  ['a literal GraphQL query', "gh api graphql -f query='query { viewer { login } }'"],
  ['a jq filter with braces in single quotes', "gh pr list --json number --jq '.[] | {n: .number}'"],
  ['a plain api GET', 'gh api user'],
  ['a gh api GET with a variable path and no fields', `gh api repos/${R}/pulls/$PR`],
  ['a merge call with the gh placeholders', 'gh api repos/{owner}/{repo}/pulls/5/merge -X PUT -f merge_method=squash'],
  ['a comment call with the gh placeholders', 'gh api repos/{owner}/{repo}/issues/5/comments -f body=x'],
  ['an echo that holds a variable', 'echo $HOME'],
  ['a config set (not a create here)', `gh config set aliases.x "api repos/${R}/pulls"`],
  ['a repeated word', 'gh api api'],
  // Review of 79f86beb2, critic 3: a redirect is no flag, so a read of the pull list stays a read.
  ['a read of the pull list, stderr to $null', `gh api repos/${R}/pulls --jq '.[].number' 2>$null`],
  ['a read of the pull list, stdout to $null', `gh api repos/${R}/pulls >$null`],
  ['a read of the pull list, all streams to $null', `gh api repos/${R}/pulls *>$null`],
  ['a literal GraphQL query, stderr to $null', "gh api graphql -f query='query { viewer { login } }' 2>$null"],
  ['a comment below a pull request named by a parameter expansion', `gh api repos/${R}/pulls/\${url##*/}/comments -f body=x`],
  ['a read of the pull list into a variable path', `gh api repos/${R}/pulls > "$OUT"`],
  ['a read of the pull list, appended below a variable folder', `gh api repos/${R}/pulls >> $env:TEMP/p.json`],
  // The full run on ae669c167: a wrapped call whose subcommand cannot create.
  ['a wrapped merge', `bash -c 'gh pr merge 12 --match-head-commit ${'a'.repeat(40)}'`],
  ['a wrapped view', 'bash -c "gh pr view 12 --json title"'],
  ['a wrapped checks call in PowerShell', 'pwsh -Command "gh pr checks 12"'],
  ['a wrapped list under cmd', 'cmd /c "gh pr list"'],
  ['two wrapped calls that cannot create', "bash -c 'gh pr ready 12; gh -R o/r pr diff 12'"],
  ['a wrapped call with a stderr redirect', "bash -c 'gh pr view 12' 2>&1"],
  ['a wrapped call behind a shell flag', 'pwsh -NoProfile -Command "gh pr checks 12"'],
  ['two wrapped calls joined by &&', 'bash -c "gh pr ready 12 && gh pr view 12"'],
];

describe('the fail-closed trigger fires', () => {
  it.each(FIRES)('%s', (name, command) => {
    // Breaks when: the trigger reads the squashed text only, so an expansion, a glob, a brace list, a splat or a percent code hides the create;
    // or accept() starts to read a spelling it refused, or names another head than the command does.
    expect(mayOpenPr(command)).toBe(true);
    for (const tool of ['Bash', 'PowerShell']) {
      const reads = READS.has(name) || (tool === 'Bash' && READS_BASH_ONLY.has(name));
      const seen = readCreates(command, tool).map((e) => (e.verdict === 'read' ? `read ${e.head}` : e.verdict));
      expect(seen, `${tool} entries`).toEqual([reads ? 'read feat/y' : 'unread']);
    }
  });
});

describe('the fail-closed trigger leaves ordinary calls alone', () => {
  it.each(QUIET)('%s', (_name, command) => {
    // Breaks when: any expansion beside gh counts as a create (an ordinary gh call is then refused).
    expect(mayOpenPr(command)).toBe(false);
  });
});
