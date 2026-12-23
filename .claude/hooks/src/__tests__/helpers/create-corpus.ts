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
// narrow design: the accepted form needs base=main, so every api row carries `-f base=main` (before this change the api rows had no base and read).
export const API = `gh api repos/${REPO}/pulls -X POST -f base=main`;
export const BF = `-F body=@${BODY}`;
export const T = '\t';
export const DC = 'mcp__plugin_desktop-commander_desktop-commander__start_process';

export type Field = 'command' | 'shell' | 'repo' | 'head' | 'body';
export type Want = { verdict: 'read'; head: string | null } | { verdict: 'unread'; field: Field };
export const R = (head: string | null): Want => ({ verdict: 'read', head });
export const U = (field: Field): Want => ({ verdict: 'unread', field });

/** [command, expected in Bash, expected in PowerShell]. */
export const CORPUS: [string, Want, Want][] = [
  [`gh pr create --draft --head feat/x ${B}`, U('command'), U('command')], // narrow design: gh pr create and gh pr new are unread (field command); only the gh api form reads
  [`gh pr create --draft --head=feat/x ${B}`, U('command'), U('command')], // narrow design: gh pr create and gh pr new are unread (field command); only the gh api form reads
  [`gh pr create --draft -H feat/x ${B}`, U('command'), U('command')], // narrow design: gh pr create and gh pr new are unread (field command); only the gh api form reads
  [`gh pr create --draft -Hfeat/x ${B}`, U('command'), U('command')], // narrow design: gh pr create and gh pr new are unread (field command); only the gh api form reads
  [`gh pr create --draft -dH feat/x ${B}`, U('command'), U('command')], // narrow design: gh pr create and gh pr new are unread (field command); only the gh api form reads
  [`gh pr create --draft --head "feat/x" ${B}`, U('command'), U('command')], // narrow design: gh pr create and gh pr new are unread (field command); only the gh api form reads
  [`gh pr create --draft --head 'feat/x' ${B}`, U('command'), U('command')], // narrow design: gh pr create and gh pr new are unread (field command); only the gh api form reads
  [`gh pr create --draft --head feat/x"-2" ${B}`, U('command'), U('command')], // narrow design: gh pr create and gh pr new are unread (field command); only the gh api form reads
  [`gh pr create --draft --head 'feat/x'-2 ${B}`, U('command'), U('command')], // narrow design: gh pr create and gh pr new are unread (field command); only the gh api form reads
  [`gh pr create --draft --head "feat/x"'-2' ${B}`, U('command'), U('command')], // narrow design: gh pr create and gh pr new are unread (field command); only the gh api form reads
  [`gh pr create --draft --head Rev4nchist:feat/x ${B}`, U('command'), U('command')], // narrow design: gh pr create and gh pr new are unread (field command); only the gh api form reads
  [`gh pr create --draft --head feat/x --head Rev4nchist:feat/x ${B}`, U('command'), U('command')], // narrow design: gh pr create and gh pr new are unread (field command); only the gh api form reads
  [`gh pr create --draft --head feat/x --head feat/y ${B}`, U('command'), U('command')], // narrow design: gh pr create and gh pr new are unread (field command); only the gh api form reads
  [`gh pr create --draft --title "--head feat/z" --head feat/x ${B}`, U('command'), U('command')], // narrow design: gh pr create and gh pr new are unread (field command); only the gh api form reads
  [`gh pr create --draft --title "--head=feat/z" --head feat/x ${B}`, U('command'), U('command')], // narrow design: gh pr create and gh pr new are unread (field command); only the gh api form reads
  [`gh pr create --draft --head${T}feat/x ${B}`, U('command'), U('command')], // narrow design: gh pr create and gh pr new are unread (field command); only the gh api form reads
  [`gh pr create --draft --title 'Fix --head parsing' --head feat/x ${B}`, U('command'), U('command')], // narrow design: gh pr create and gh pr new are unread (field command); only the gh api form reads
  // Critic: the old row mixed an inline --body with --body-file (two body flags, unread before the head matters). The decoy text is in --title now.
  [`gh pr create --draft --title "text -f head=feat/z" --head feat/x ${B}`, U('command'), U('command')], // narrow design: gh pr create and gh pr new are unread (field command); only the gh api form reads
  [`gh pr new --draft -H feat/x ${B}`, U('command'), U('command')], // narrow design: gh pr create and gh pr new are unread (field command); only the gh api form reads
  [`echo Starting pr create && gh pr create --draft --head feat/y ${B}`, U('command'), U('command')], // narrow design: the command holds a character the reader does not model ("&")
  [`gh pr list --head feat/z && gh pr create --draft --head feat/x ${B}`, U('command'), U('command')], // narrow design: the command holds a character the reader does not model ("&")
  [`GH_REPO=${REPO} gh pr create --draft --head feat/x ${B}`, U('command'), U('command')], // narrow design: something comes before gh, or the create is not the only command
  [`${API} -f head=feat/x -f title=t ${BF}`, R('feat/x'), R('feat/x')],
  [`${API} -F head=feat/x -f title=t ${BF}`, R('feat/x'), R('feat/x')],
  [`${API} --field head=feat/x -f title=t ${BF}`, R('feat/x'), R('feat/x')],
  [`${API} --raw-field=head=feat/x -f title=t ${BF}`, R('feat/x'), R('feat/x')],
  [`${API} -fhead=feat/x -f title=t ${BF}`, R('feat/x'), R('feat/x')],
  [`${API} -f head=feat/x -f head=feat/y ${BF}`, U('head'), U('head')],
  [`${API} -f title="fix -f head=feat/z" -f head=feat/x ${BF}`, R('feat/x'), R('feat/x')],
  [`${API} -H "Accept: application/json" -f head=feat/x ${BF}`, R('feat/x'), R('feat/x')],
  [`gh pr create --draft --head 'feat''x' ${B}`, U('command'), U('command')], // narrow design: gh pr create and gh pr new are unread (field command); only the gh api form reads
  [`${API} -f head='feat''x' ${BF}`, R('featx'), U('head')],
  [`gh pr create --draft --head "feat""x" ${B}`, U('command'), U('command')], // narrow design: gh pr create and gh pr new are unread (field command); only the gh api form reads
  [`${API} -f head="feat""x" ${BF}`, R('featx'), U('head')],
  // No head named: the caller uses the checkout branch.
  [`gh pr create --draft ${B}`, U('command'), U('command')], // narrow design: gh pr create and gh pr new are unread (field command); only the gh api form reads
  [`${API} -f title=t ${BF}`, U('head'), U('head')], // narrow design: the command names no head
];

/** Spellings from the aegis and critic reviews. Same row shape. Each is a live gap on built main or a rule of design note v3. */
export const EXTRA: [string, Want, Want][] = [
  // Quote-glued flags (design lines 30 and 50): PowerShell splits "t"--head=feat/y into the words t and --head=feat/y (probe, aegis 9); bash keeps one word.
  [`gh pr create --draft --title "t"--head=feat/y ${B}`, U('command'), U('command')], // narrow design: gh pr create and gh pr new are unread (field command); only the gh api form reads
  [`gh pr create --draft --title 't'-Hfeat/y ${B}`, U('command'), U('command')], // narrow design: gh pr create and gh pr new are unread (field command); only the gh api form reads
  // The live main gaps (aegis 1, 2): gh pr new reads --head, --field=head= and --raw-field=head= are heads, an owner prefix is never stripped silently, head main is a head.
  [`gh pr new --draft --head feat/y ${B}`, U('command'), U('command')], // narrow design: gh pr create and gh pr new are unread (field command); only the gh api form reads
  [`${API} --field=head=feat/y -F draft=true ${BF}`, R('feat/y'), R('feat/y')],
  [`${API} --raw-field=head=feat/y -F draft=true ${BF}`, R('feat/y'), R('feat/y')],
  [`gh pr new --draft --head parcadei:main ${B}`, U('command'), U('command')], // narrow design: gh pr create and gh pr new are unread (field command); only the gh api form reads
  [`gh pr create --draft --head main ${B}`, U('command'), U('command')], // narrow design: gh pr create and gh pr new are unread (field command); only the gh api form reads
  // A PowerShell glued short-flag value that holds a dot splits at the dot (probe, aegis 9).
  [`gh pr create --draft -Hfeat/x.y ${B}`, U('command'), U('command')], // narrow design: gh pr create and gh pr new are unread (field command); only the gh api form reads
  [`${API} -fhead=feat/x.y ${BF}`, R('feat/x.y'), U('head')],
  [`gh pr create --draft -dHfeat/c.d ${B}`, U('command'), U('command')], // narrow design: gh pr create and gh pr new are unread (field command); only the gh api form reads
  // A head the reader cannot see (T4/T5): a file, a placeholder, --input.
  [`${API} -F head=@C:/work/head.txt ${BF}`, U('head'), U('head')],
  [`gh pr create --draft --head {branch} ${B}`, U('command'), U('command')], // narrow design: gh pr create and gh pr new are unread (field command); only the gh api form reads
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
  [`export GH_REPO=${REPO}; gh pr create --draft --head feat/x ${B}`, U('command'), U('command')], // narrow design: the command holds a character the reader does not model (";")
  [`$env:GH_REPO='${REPO}'; gh pr create --draft --head feat/x ${B}`, U('command'), U('command')], // narrow design: the command holds a character the reader does not model ("$")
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
  [`gh pr create --draft --head feat/x --body-file /tmp/b.md`, U('command'), U('command')], // narrow design: gh pr create and gh pr new are unread (field command); only the gh api form reads
  [`${API} -f head=feat/x -F body=@/tmp/b.md`, process.platform === 'win32' ? U('body') : R('feat/x'), R('feat/x')],
  [`gh pr create --draft --head feat/x --body-file /c/work/b.md`, U('command'), U('command')], // narrow design: gh pr create and gh pr new are unread (field command); only the gh api form reads
  [`MSYS_NO_PATHCONV=1 gh pr create --draft --head feat/x ${B}`, U('command'), U('command')], // narrow design: something comes before gh, or the create is not the only command
  [`gh pr create --draft --head feat/x --body-file fork/x:y.md`, U('command'), U('command')], // narrow design: gh pr create and gh pr new are unread (field command); only the gh api form reads
  // Reviews of the wired source (13 aegis, 14 critic): spellings the first reader read other than what gh receives.
  [`gh pr create --draft ${B} --title t \`\n --head feat/x \`\n`, U('command'), U('command')], // narrow design: the command holds a line end or a backtick
  // Second look: two backtick pairs hide the draft flag from gh in Bash; a quoted piece hides a brace list; named parameters and other env writes.
  [`gh pr create --title t \`\n--draft \`\n${B}`, U('command'), U('command')], // narrow design: the command holds a line end or a backtick
  [`gh pr create --draft ${B} \`\n --title t; echo --head=feat/y \`\n`, U('command'), U('command')], // narrow design: the command holds a line end or a backtick
  [`gh pr create --draft -t {"a",--head=feat/y} ${B}`, U('command'), U('command')],
  [`Set-Alias -Name gh -Value other.exe; gh pr create --draft --head feat/x ${B}`, U('command'), U('command')],
  [`New-Item -Path Env:\\GH_REPO -Value parcadei/other; gh pr create --draft --head feat/x ${B}`, U('command'), U('command')],
  [`printf -v GH_REPO %s parcadei/other; export GH_REPO; gh pr create --draft --head feat/x ${B}`, U('command'), U('command')],
  [`gh pr create --draft -t {a,--head=main} ${B}`, U('command'), U('command')],
  [`gh pr create --draft -t @a ${B}`, U('command'), U('command')], // narrow design: gh pr create and gh pr new are unread (field command); only the gh api form reads
  [`gh pr create --draft -t x,--head,main ${B}`, U('command'), U('command')], // narrow design: gh pr create and gh pr new are unread (field command); only the gh api form reads
  [`${API} -f "$H=feat/y" ${BF}`, U('command'), U('command')], // narrow design: the command holds a variable or a substitution
  [`gh pr create --draft --head feat/x ${B} > ${BODY}`, U('command'), U('command')], // narrow design: the command writes to a file
  [`gh pr create --draft --title "$(git switch other)" ${B}`, U('command'), U('command')], // narrow design: the command holds a variable or a substitution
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
  [`gh api repos/${REPO}/pulls -X GET -X=POST -f base=main -f head=feat/y ${BF}`, U('command'), U('command')],
  [`gh api repos/${REPO}/pulls# -X POST -f base=main -f head=feat/y ${BF}`, U('command'), U('command')],
  [`gh api https://api.github.com/repos/${REPO}/pulls#x -f base=main -f head=feat/y ${BF}`, U('command'), U('command')],
  [`${API} -f base=main \`\n -f head=feat/y \`\n ${BF}`, U('command'), U('command')], // narrow design: the command holds a line end or a backtick
  [`gh pr create --draft ${B} \`\n --title x \`\n`, U('command'), U('command')], // narrow design: the command holds a line end or a backtick
  [`export "GH_REPO"=parcadei/other && gh pr create --draft --head feat/x ${B}`, U('command'), U('command')],
  [`export GH''_REPO=parcadei/other; gh pr create --draft --head feat/x ${B}`, U('command'), U('command')],
  [`Set-Alias "gh" x; gh pr create --draft --head feat/x ${B}`, U('command'), U('command')],
  [`Set-Alias -Name 'gh' -Value x; gh pr create --draft --head feat/x ${B}`, U('command'), U('command')],
  [`gh pr create --draft --head feat/x ${B} --recover r.json`, U('command'), U('command')],
  [`gh pr create --draft --head feat/x ${B} --title "docs: gh pr create forms"`, U('command'), U('command')], // narrow design: gh pr create and gh pr new are unread (field command); only the gh api form reads
  [`gh pr create --draft --head feat/x ${B} --title='gh pr new and gh pr create'`, U('command'), U('command')], // narrow design: gh pr create and gh pr new are unread (field command); only the gh api form reads
  [`gh pr create --draft --head feat/x ${B} -t 'gh pr create'`, U('command'), U('command')], // narrow design: gh pr create and gh pr new are unread (field command); only the gh api form reads
  [`gh pr create --draft --head feat/x ${B} --title "$(gh pr create --head feat/y)"`, U('command'), U('command')],
  // An option the reader does not know is unread, field command (an allowlist, not a deny list).
  [`gh pr create --draft --head feat/x ${B} --unknown-flag`, U('command'), U('command')],
  // narrow design: the accepted gh api forms. These rows keep the oracle non-vacuous: the real shells must pass the same head, owner and body file the reader returned.
  [`gh api repos/${REPO}/pulls -f head=feat/a -f base=main -F body=@${BODY}`, R('feat/a'), R('feat/a')],
  [`gh api repos/${REPO}/pulls -f base=main -f head=feat/b-1 -f title=t -F draft=true -F body=@${BODY}`, R('feat/b-1'), R('feat/b-1')],
  [`${API} -f head=feat/c_d ${BF}`, R('feat/c_d'), R('feat/c_d')],
  [`${API} -f head=fix/E2E.v2 -F draft=true ${BF}`, R('fix/E2E.v2'), R('fix/E2E.v2')],
  [`${API} -f head=release/1.2.3 ${BF}`, R('release/1.2.3'), R('release/1.2.3')],
  [`${API} -f head=Rev4nchist:feat/o ${BF}`, R('feat/o'), R('feat/o')],
  [`${API} -f head=rev4nchist:feat/o2 ${BF}`, R('feat/o2'), R('feat/o2')],
  [`${API} -f head="feat/q" ${BF}`, R('feat/q'), R('feat/q')],
  [`${API} -f head='feat/q2' ${BF}`, R('feat/q2'), R('feat/q2')],
  [`${API} -f "head=feat/q3" ${BF}`, R('feat/q3'), R('feat/q3')],
  [`${API} -F head=feat/t -F draft=false ${BF}`, R('feat/t'), R('feat/t')],
  [`${API} --field head=feat/s2 ${BF}`, R('feat/s2'), R('feat/s2')],
  [`${API} --field=head=feat/s3 ${BF}`, R('feat/s3'), R('feat/s3')],
  [`gh api repos/${REPO}/pulls --method POST -f base=main -f head=feat/m1 ${BF}`, R('feat/m1'), R('feat/m1')],
  [`gh api repos/${REPO}/pulls --method=POST -f base=main -f head=feat/m2 ${BF}`, R('feat/m2'), R('feat/m2')],
  [`gh api repos/${REPO}/pulls -XPOST -f base=main -f head=feat/m3 ${BF}`, R('feat/m3'), R('feat/m3')],
  [`${API} -H "Accept: application/vnd.github+json" -f head=feat/h1 ${BF}`, R('feat/h1'), R('feat/h1')],
  [`${API} -f title="fix the thing" -f head=feat/h2 ${BF}`, R('feat/h2'), R('feat/h2')],
  [`${API} -f head=feat/e1 ${BF} 2>&1`, R('feat/e1'), R('feat/e1')],
  [`cd . && ${API} -f head=feat/cd1 ${BF}`, R('feat/cd1'), R('feat/cd1')],
  [`cd . && ${API} -f head=feat/cd2 ${BF} 2>&1`, R('feat/cd2'), R('feat/cd2')],
  [`${API} -f head=feat/p1 -F body=@/c/work/b.md`, R('feat/p1'), R('feat/p1')],
  [`${API} -f head=feat/p2 -F body=@C:\\work\\body.md`, U('command'), R('feat/p2')], // a backslash is a bash escape the reader does not model; PowerShell keeps it
  [`gh api repos/parcadei/other/pulls -X POST -f base=main -f head=feat/r1 ${BF}`, R('feat/r1'), R('feat/r1')],
  [`${API} -f head=feat/n1 -f title=t -f body_extra=x ${BF}`, U('command'), U('command')], // CLI round 2 (aegis P2, seat ruling 12-17): a field other than head, base, title, body, draft is unread
  [`${API} -F draft=true -f head=feat/n2 ${BF}`, R('feat/n2'), R('feat/n2')],
  [`${API} -f head=feat/n3 -f title="docs: gh pr create forms" ${BF}`, R('feat/n3'), R('feat/n3')],
  [`${API} -f head=feat/n4 -f title='fix -f head=feat/z' ${BF}`, R('feat/n4'), R('feat/n4')],
  [`${API} -f head=feat/n5 -f maintainer_can_modify=true ${BF}`, U('command'), U('command')], // CLI round 2 (aegis P2, seat ruling 12-17): a field other than head, base, title, body, draft is unread
  [`${API} -f head=feat/n6 -f title=t -F draft=true ${BF}`, R('feat/n6'), R('feat/n6')],
];
