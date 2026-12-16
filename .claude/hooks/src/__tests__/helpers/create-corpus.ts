/**
 * Shared corpus of the stamp-check-in-decision-gate rows: the 36 commands of the PR 1126 review rounds, each with the expected
 * outcome of the strict create reader in Bash and in PowerShell. Used by create-reader.test.ts and create-reader-oracle.test.ts.
 */
export const REPO = 'Rev4nchist/Continuous-Claude-v3';
export const B = '--body-file /work/body.md';
export const API = `gh api repos/${REPO}/pulls -X POST`;
export const T = '\t';
export const DC = 'mcp__plugin_desktop-commander_desktop-commander__start_process';

export type Want = { verdict: 'read'; head: string | null } | { verdict: 'unread'; field: 'head' | 'body' | 'shell' | 'command' };
export const R = (head: string | null): Want => ({ verdict: 'read', head });
export const U = (field: 'head' | 'body' | 'shell' | 'command'): Want => ({ verdict: 'unread', field });

/** [command, expected in Bash, expected in PowerShell]. A doubled quote and a glued token are unread in PowerShell: it parses them differently from bash. */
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
  [`gh pr create --draft --body "text -f head=feat/z" --head feat/x ${B}`, U('body'), U('body')],
  [`gh pr new --draft -H feat/x ${B}`, R('feat/x'), R('feat/x')],
  [`echo Starting pr create && gh pr create --draft --head feat/y ${B}`, R('feat/y'), R('feat/y')],
  [`gh pr list --head feat/z && gh pr create --draft --head feat/x ${B}`, R('feat/x'), R('feat/x')],
  [`GH_REPO=${REPO} gh pr create --draft --head feat/x ${B}`, R('feat/x'), U('command')],
  [`${API} -f head=feat/x -f title=t -F body=@/work/body.md`, R('feat/x'), R('feat/x')],
  [`${API} -F head=feat/x -f title=t -F body=@/work/body.md`, R('feat/x'), R('feat/x')],
  [`${API} --field head=feat/x -f title=t -F body=@/work/body.md`, R('feat/x'), R('feat/x')],
  [`${API} --raw-field=head=feat/x -f title=t -F body=@/work/body.md`, R('feat/x'), R('feat/x')],
  [`${API} -fhead=feat/x -f title=t -F body=@/work/body.md`, R('feat/x'), R('feat/x')],
  [`${API} -f head=feat/x -f head=feat/y -F body=@/work/body.md`, U('head'), U('head')],
  [`${API} -f title="fix -f head=feat/z" -f head=feat/x -F body=@/work/body.md`, R('feat/x'), R('feat/x')],
  [`${API} -H "Accept: application/json" -f head=feat/x -F body=@/work/body.md`, R('feat/x'), R('feat/x')],
  // A doubled quote: bash joins the pieces (featx); PowerShell reads it as one quote inside the word. Both shells refuse to guess: unread in PowerShell.
  [`gh pr create --draft --head 'feat''x' ${B}`, R('featx'), U('head')],
  [`${API} -f head='feat''x' -F body=@/work/body.md`, R('featx'), U('head')],
  [`gh pr create --draft --head "feat""x" ${B}`, R('featx'), U('head')],
  [`${API} -f head="feat""x" -F body=@/work/body.md`, R('featx'), U('head')],
  // No head named: the caller uses the checkout branch.
  [`gh pr create --draft ${B}`, R(null), R(null)],
  [`${API} -f title=t -F body=@/work/body.md`, R(null), R(null)],
];

