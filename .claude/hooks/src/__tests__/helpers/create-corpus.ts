/**
 * Shared corpus of the stamp-check-in-decision-gate rows, design note v3 (.claudedocs/e2e-stamp-check-in-decision-gate/02-design-note-v3.md).
 * CORPUS: the 36 commands of the PR 1126 review rounds. EXTRA: the spellings found by the aegis and critic reviews (06, 07) of RED heads 1 and 2.
 * Each row has the expected outcome of the strict create reader in Bash and in PowerShell. Used by create-reader.test.ts and create-reader-oracle.test.ts.
 *
 * The body path is a DRIVE path (C:/work/body.md). Git Bash rewrites an argument that starts with / (/tmp/b.md becomes the Windows temp path) before gh
 * sees it, so a path that starts with / is unread in Bash (design v3 rule 5; rows in EXTRA).
 * A glued or doubled quote in a head value: Bash joins the pieces (an existing decision-gate row pins that, and the oracle checks it); PowerShell reads it differently, so there it is unread.
 * A quoted VALUE after = (-f title="fix -f head=feat/z") is not a glued flag: it reads.
 */
export const REPO = 'Rev4nchist/Continuous-Claude-v3';
export const BODY = 'C:/work/body.md';
export const B = `--body-file ${BODY}`;
export const API = `gh api repos/${REPO}/pulls -X POST`;
export const BF = `-F body=@${BODY}`;
export const T = '\t';
export const DC = 'mcp__plugin_desktop-commander_desktop-commander__start_process';

export type Field = 'command' | 'shell' | 'repo' | 'head' | 'body';
export type Want = { verdict: 'read'; head: string | null } | { verdict: 'unread'; field: Field };
export const R = (head: string | null): Want => ({ verdict: 'read', head });
export const U = (field: Field): Want => ({ verdict: 'unread', field });

/** [command, expected in Bash, expected in PowerShell]. */
export const CORPUS: [string, Want, Want][] = [
  [`gh pr create --draft --head feat/x ${B}`, R('feat/x'), R('feat/x')],
  [`gh pr create --draft --head=feat/x ${B}`, R('feat/x'), R('feat/x')],
  [`gh pr create --draft -H feat/x ${B}`, R('feat/x'), R('feat/x')],
  [`gh pr create --draft -Hfeat/x ${B}`, R('feat/x'), R('feat/x')],
  [`gh pr create --draft -dH feat/x ${B}`, R('feat/x'), R('feat/x')],
  [`gh pr create --draft --head "feat/x" ${B}`, R('feat/x'), R('feat/x')],
  [`gh pr create --draft --head 'feat/x' ${B}`, R('feat/x'), R('feat/x')],
  [`gh pr create --draft --head feat/x"-2" ${B}`, R('feat/x-2'), U('head')],
  [`gh pr create --draft --head 'feat/x'-2 ${B}`, R('feat/x-2'), U('head')],
  [`gh pr create --draft --head "feat/x"'-2' ${B}`, R('feat/x-2'), U('head')],
  [`gh pr create --draft --head Rev4nchist:feat/x ${B}`, R('feat/x'), R('feat/x')],
  [`gh pr create --draft --head feat/x --head Rev4nchist:feat/x ${B}`, U('head'), U('head')],
  [`gh pr create --draft --head feat/x --head feat/y ${B}`, U('head'), U('head')],
  [`gh pr create --draft --title "--head feat/z" --head feat/x ${B}`, R('feat/x'), R('feat/x')],
  [`gh pr create --draft --title "--head=feat/z" --head feat/x ${B}`, R('feat/x'), R('feat/x')],
  [`gh pr create --draft --head${T}feat/x ${B}`, R('feat/x'), R('feat/x')],
  [`gh pr create --draft --title 'Fix --head parsing' --head feat/x ${B}`, R('feat/x'), R('feat/x')],
  // Critic: the old row mixed an inline --body with --body-file (two body flags, unread before the head matters). The decoy text is in --title now.
  [`gh pr create --draft --title "text -f head=feat/z" --head feat/x ${B}`, R('feat/x'), R('feat/x')],
  [`gh pr new --draft -H feat/x ${B}`, R('feat/x'), R('feat/x')],
  [`echo Starting pr create && gh pr create --draft --head feat/y ${B}`, R('feat/y'), R('feat/y')],
  [`gh pr list --head feat/z && gh pr create --draft --head feat/x ${B}`, R('feat/x'), R('feat/x')],
  [`GH_REPO=${REPO} gh pr create --draft --head feat/x ${B}`, R('feat/x'), U('command')],
  [`${API} -f head=feat/x -f title=t ${BF}`, R('feat/x'), R('feat/x')],
  [`${API} -F head=feat/x -f title=t ${BF}`, R('feat/x'), R('feat/x')],
  [`${API} --field head=feat/x -f title=t ${BF}`, R('feat/x'), R('feat/x')],
  [`${API} --raw-field=head=feat/x -f title=t ${BF}`, R('feat/x'), R('feat/x')],
  [`${API} -fhead=feat/x -f title=t ${BF}`, R('feat/x'), R('feat/x')],
  [`${API} -f head=feat/x -f head=feat/y ${BF}`, U('head'), U('head')],
  [`${API} -f title="fix -f head=feat/z" -f head=feat/x ${BF}`, R('feat/x'), R('feat/x')],
  [`${API} -H "Accept: application/json" -f head=feat/x ${BF}`, R('feat/x'), R('feat/x')],
  [`gh pr create --draft --head 'feat''x' ${B}`, R('featx'), U('head')],
  [`${API} -f head='feat''x' ${BF}`, R('featx'), U('head')],
  [`gh pr create --draft --head "feat""x" ${B}`, R('featx'), U('head')],
  [`${API} -f head="feat""x" ${BF}`, R('featx'), U('head')],
  // No head named: the caller uses the checkout branch.
  [`gh pr create --draft ${B}`, R(null), R(null)],
  [`${API} -f title=t ${BF}`, R(null), R(null)],
];

/** Spellings from the aegis and critic reviews. Same row shape. Each is a live gap on built main or a rule of design note v3. */
export const EXTRA: [string, Want, Want][] = [
  // Quote-glued flags (design lines 30 and 50): PowerShell splits "t"--head=feat/y into the words t and --head=feat/y (probe, aegis 9); bash keeps one word.
  [`gh pr create --draft --title "t"--head=feat/y ${B}`, R(null), U('head')],
  [`gh pr create --draft --title 't'-Hfeat/y ${B}`, R(null), U('head')],
  // The live main gaps (aegis 1, 2): gh pr new reads --head, --field=head= and --raw-field=head= are heads, an owner prefix is never stripped silently, head main is a head.
  [`gh pr new --draft --head feat/y ${B}`, R('feat/y'), R('feat/y')],
  [`${API} --field=head=feat/y -F draft=true ${BF}`, R('feat/y'), R('feat/y')],
  [`${API} --raw-field=head=feat/y -F draft=true ${BF}`, R('feat/y'), R('feat/y')],
  [`gh pr new --draft --head parcadei:main ${B}`, U('head'), U('head')],
  [`gh pr create --draft --head main ${B}`, R('main'), R('main')],
  // A PowerShell glued short-flag value that holds a dot splits at the dot (probe, aegis 9).
  [`gh pr create --draft -Hfeat/x.y ${B}`, R('feat/x.y'), U('head')],
  [`${API} -fhead=feat/x.y ${BF}`, R('feat/x.y'), U('head')],
  [`gh pr create --draft -dHfeat/c.d ${B}`, R('feat/c.d'), U('head')],
  // A head the reader cannot see (T4/T5): a file, a placeholder, --input.
  [`${API} -F head=@C:/work/head.txt ${BF}`, U('head'), U('head')],
  [`gh pr create --draft --head {branch} ${B}`, U('head'), U('head')],
  [`${API} --input C:/work/payload.json`, U('head'), U('head')],
  // GraphQL and aliases join the trigger (seat ruling, aegis 4): refused as unread, field command.
  [`gh api graphql -f query='mutation { createPullRequest(input:{headRefName:"feat/y",baseRefName:"main"}) { pullRequest { number } } }'`, U('command'), U('command')],
  [`gh alias set pc 'pr create' && gh pc --draft --head feat/y ${B}`, U('command'), U('command')],
  [`gh repo set-default parcadei/other && gh pr create --draft --head feat/x ${B}`, U('command'), U('command')],
  // Shadowing (seat ruling item 12): a function, an alias, PATH or a GH_ variable other than a literal GH_REPO.
  [`gh() { command gh "$@" --head feat/y; }; gh pr create --draft --head feat/x ${B}`, U('command'), U('command')],
  [`function gh { & gh.exe @args --head feat/y }; gh pr create --draft --head feat/x ${B}`, U('command'), U('command')],
  [`alias gh='gh --repo parcadei/other'; gh pr create --draft --head feat/x ${B}`, U('command'), U('command')],
  [`Set-Alias gh other.exe; gh pr create --draft --head feat/x ${B}`, U('command'), U('command')],
  [`PATH=/x:$PATH gh pr create --draft --head feat/x ${B}`, U('command'), U('command')],
  [`$env:PATH='C:/x'; gh pr create --draft --head feat/x ${B}`, U('command'), U('command')],
  [`GH_HOST=other.example gh pr create --draft --head feat/x ${B}`, U('command'), U('command')],
  [`$env:GH_HOST='other.example'; gh pr create --draft --head feat/x ${B}`, U('command'), U('command')],
  [`export GH_REPO=${REPO}; gh pr create --draft --head feat/x ${B}`, R('feat/x'), R('feat/x')],
  [`$env:GH_REPO='${REPO}'; gh pr create --draft --head feat/x ${B}`, R('feat/x'), R('feat/x')],
  // The trigger fires and the text holds a create the reader cannot place (aegis 8): unread, field command.
  [`echo gh pr create --draft --head feat/y ${B} | bash`, U('command'), U('command')],
  [`bash -c "gh pr create --draft --head feat/y ${B}"`, U('command'), U('command')],
  [`eval "gh pr create --draft --head feat/y ${B}"`, U('command'), U('command')],
  [`iex "gh pr create --draft --head feat/y ${B}"`, U('command'), U('command')],
  [`gh pr cre''ate --draft --head feat/y ${B}`, U('command'), U('command')],
  // Subshell, command substitution and a pipe on the create itself: unread, field command.
  [`(gh pr create --draft --head feat/y ${B})`, U('command'), U('command')],
  [`echo $(gh pr create --draft --head feat/y ${B})`, U('command'), U('command')],
  [`gh pr create --draft --head feat/y ${B} | tee out.txt`, U('command'), U('command')],
  // Body path (aegis 6): a path that starts with / is rewritten by Git Bash before gh sees it. A drive path and /<letter>/ read.
  [`gh pr create --draft --head feat/x --body-file /tmp/b.md`, U('body'), R('feat/x')],
  [`${API} -f head=feat/x -F body=@/tmp/b.md`, U('body'), R('feat/x')],
  [`gh pr create --draft --head feat/x --body-file /c/work/b.md`, R('feat/x'), R('feat/x')],
  [`MSYS_NO_PATHCONV=1 gh pr create --draft --head feat/x ${B}`, U('shell'), U('command')],
  [`gh pr create --draft --head feat/x --body-file fork/x:y.md`, U('body'), U('body')],
  // Reviews of the wired source (13 aegis, 14 critic): spellings the first reader read other than what gh receives.
  [`gh pr create --draft ${B} --title t \`\n --head feat/x \`\n`, U('command'), R('feat/x')],
  // Second look: two backtick pairs hide the draft flag from gh in Bash; a quoted piece hides a brace list; named parameters and other env writes.
  [`gh pr create --title t \`\n--draft \`\n${B}`, U('command'), R(null)],
  [`gh pr create --draft ${B} \`\n --title t; echo --head=feat/y \`\n`, U('command'), R(null)],
  [`gh pr create --draft -t {"a",--head=feat/y} ${B}`, U('command'), U('command')],
  [`Set-Alias -Name gh -Value other.exe; gh pr create --draft --head feat/x ${B}`, U('command'), U('command')],
  [`New-Item -Path Env:\\GH_REPO -Value parcadei/other; gh pr create --draft --head feat/x ${B}`, U('command'), U('command')],
  [`printf -v GH_REPO %s parcadei/other; export GH_REPO; gh pr create --draft --head feat/x ${B}`, U('command'), U('command')],
  [`gh pr create --draft -t {a,--head=main} ${B}`, U('command'), U('command')],
  [`gh pr create --draft -t @a ${B}`, R(null), U('command')],
  [`gh pr create --draft -t x,--head,main ${B}`, R(null), U('command')],
  [`${API} -f "$H=feat/y" ${BF}`, U('head'), U('head')],
  [`gh pr create --draft --head feat/x ${B} > ${BODY}`, U('body'), U('body')],
  [`gh pr create --draft --title "$(git switch other)" ${B}`, U('head'), U('head')],
  [`Set-Item env:GH_REPO parcadei/other; gh pr create --draft --head feat/x ${B}`, U('command'), U('command')],
  [`export "GH_REPO=parcadei/other"; gh pr create --draft --head feat/x ${B}`, U('command'), U('command')],
  [`[Environment]::SetEnvironmentVariable('GH_REPO','parcadei/other'); gh pr create --draft --head feat/x ${B}`, U('command'), U('command')],
  [`function global:gh { 1 }; gh pr create --draft --head feat/x ${B}`, U('command'), U('command')],
  [`sal gh other.exe; gh pr create --draft --head feat/x ${B}`, U('command'), U('command')],
  [`Set-Item function:gh { 1 }; gh pr create --draft --head feat/x ${B}`, U('command'), U('command')],
  [`PATH+=:/x; gh pr create --draft --head feat/x ${B}`, U('command'), U('command')],
  [`hash -p /x/evil gh; gh pr create --draft --head feat/x ${B}`, U('command'), U('command')],
  [`alias -- gh=true; gh pr create --draft --head feat/x ${B}`, U('command'), U('command')],
  // Report 40 (final review): three paths with no stamp, four misreads, one false refusal.
  [`gh api repos/${REPO}/pulls -X GET -X=POST -f head=feat/y ${BF}`, U('command'), U('command')],
  [`gh api repos/${REPO}/pulls# -X POST -f head=feat/y ${BF}`, U('command'), U('command')],
  [`gh api https://api.github.com/repos/${REPO}/pulls#x -f head=feat/y ${BF}`, U('command'), U('command')],
  [`${API} -f base=main \`\n -f head=feat/y \`\n ${BF}`, U('command'), R('feat/y')],
  [`gh pr create --draft ${B} \`\n --title x \`\n`, U('command'), R(null)],
  [`export "GH_REPO"=parcadei/other && gh pr create --draft --head feat/x ${B}`, U('command'), U('command')],
  [`export GH''_REPO=parcadei/other; gh pr create --draft --head feat/x ${B}`, U('command'), U('command')],
  [`Set-Alias "gh" x; gh pr create --draft --head feat/x ${B}`, U('command'), U('command')],
  [`Set-Alias -Name 'gh' -Value x; gh pr create --draft --head feat/x ${B}`, U('command'), U('command')],
  [`gh pr create --draft --head feat/x ${B} --recover r.json`, U('command'), U('command')],
  [`gh pr create --draft --head feat/x ${B} --title "docs: gh pr create forms"`, R('feat/x'), R('feat/x')],
  [`gh pr create --draft --head feat/x ${B} --title='gh pr new and gh pr create'`, R('feat/x'), R('feat/x')],
  [`gh pr create --draft --head feat/x ${B} -t 'gh pr create'`, R('feat/x'), R('feat/x')],
  [`gh pr create --draft --head feat/x ${B} --title "$(gh pr create --head feat/y)"`, U('command'), U('command')],
  // An option the reader does not know is unread, field command (an allowlist, not a deny list).
  [`gh pr create --draft --head feat/x ${B} --unknown-flag`, U('command'), U('command')],
];
