/**
 * Where BOTH readers read a create, do they name the same head? (seat question 20:26, PR 1126 round 5; counsel 1851 F1.)
 * The two readers: the shared hand createRead that pre-pr-gate uses (createFactsOf), and the parser read that decision-gate takes in production (withParsed, then astCreates).
 * A command both read with different heads would be the original stamp bypass: pre-pr-gate would check one branch and decision-gate would allow another.
 * The corpus holds the spellings of a head that the reviews found (quotes, glue, clusters, api fields, a tab, a decoy title, an owner prefix, PowerShell) and plain forms.
 * Every command is run under Bash and PowerShell. When both read (hand: no `unreadable`; parser: no `bad`), the sets of raw head values must be equal.
 * A command the hand reader cannot read is not compared: pre-pr-gate refuses it (judge, head-unresolved), whatever the parser says (rows P1 to P14 of pre-pr-gate-create-parity.test.ts).
 */
import { describe, expect, it, vi } from 'vitest';
import { astCreates, withParsed, type Deps } from '../decision-gate.js';
import { createFactsOf } from '../pre-pr-gate.js';

vi.setConfig({ testTimeout: 60000 });
const REPO = 'Rev4nchist/Continuous-Claude-v3';
const B = '--body-file /work/body.md';
const API = `gh api repos/${REPO}/pulls -X POST`;
const T = '\t';

function deps(): Deps {
  return {
    env: { ...process.env },
    home: '/home/nobody',
    readFile: () => null,
    git: () => ({ status: 1, stdout: '' }),
  } as unknown as Deps;
}

const CORPUS: string[] = [
  `gh pr create --draft --head feat/x ${B}`,
  `gh pr create --draft --head=feat/x ${B}`,
  `gh pr create --draft -H feat/x ${B}`,
  `gh pr create --draft -Hfeat/x ${B}`,
  `gh pr create --draft -dH feat/x ${B}`,
  `gh pr create --draft --head "feat/x" ${B}`,
  `gh pr create --draft --head 'feat/x' ${B}`,
  `gh pr create --draft --head feat/x"-2" ${B}`,
  `gh pr create --draft --head 'feat/x'-2 ${B}`,
  `gh pr create --draft --head "feat/x"'-2' ${B}`,
  `gh pr create --draft --head Rev4nchist:feat/x ${B}`,
  `gh pr create --draft --head feat/x --head Rev4nchist:feat/x ${B}`,
  `gh pr create --draft --head feat/x --head feat/y ${B}`,
  `gh pr create --draft --title "--head feat/z" --head feat/x ${B}`,
  `gh pr create --draft --title "--head=feat/z" --head feat/x ${B}`,
  `gh pr create --draft --head${T}feat/x ${B}`,
  `gh pr create --draft --title 'Fix --head parsing' --head feat/x ${B}`,
  `gh pr create --draft --body "text -f head=feat/z" --head feat/x ${B}`,
  `gh pr new --draft -H feat/x ${B}`,
  `echo Starting pr create && gh pr create --draft --head feat/y ${B}`,
  `gh pr list --head feat/z && gh pr create --draft --head feat/x ${B}`,
  `GH_REPO=${REPO} gh pr create --draft --head feat/x ${B}`,
  `${API} -f head=feat/x -f title=t -F body=@/work/body.md`,
  `${API} -F head=feat/x -f title=t -F body=@/work/body.md`,
  `${API} --field head=feat/x -f title=t -F body=@/work/body.md`,
  `${API} --raw-field=head=feat/x -f title=t -F body=@/work/body.md`,
  `${API} -fhead=feat/x -f title=t -F body=@/work/body.md`,
  `${API} -f head=feat/x -f head=feat/y -F body=@/work/body.md`,
  `${API} -f title="fix -f head=feat/z" -f head=feat/x -F body=@/work/body.md`,
  `${API} -H "Accept: application/json" -f head=feat/x -F body=@/work/body.md`,
  // A doubled single quote: the shell joins the pieces (bash: featx), PowerShell reads '' as one quote (feat'x). The hand reader joins; createFactsOf marks the PowerShell form unreadable.
  `gh pr create --draft --head 'feat''x' ${B}`,
  `${API} -f head='feat''x' -F body=@/work/body.md`,
  // A doubled DOUBLE quote: bash joins the pieces (featx); PowerShell reads "" inside "..." as one quote (feat"x). createFactsOf marks the PowerShell form unreadable (final critic read).
  `gh pr create --draft --head "feat""x" ${B}`,
  `${API} -f head="feat""x" -F body=@/work/body.md`,
  `gh pr create --draft ${B}`,
  `${API} -f title=t -F body=@/work/body.md`,
];

describe('A: where the shared hand reader and the decision-gate parser both read a create, they name the same heads', () => {
  for (const tool of ['Bash', 'PowerShell']) {
    it(`A1 (${tool}): every command both read gives equal head sets`, async () => {
      // Breaks when: the hand reader and the parser disagree on a head they both accept (the original stamp bypass: one hook checks one branch, the other allows another).
      let compared = 0;
      for (const command of CORPUS) {
        const hand = createFactsOf(command, tool);
        const parsed = await withParsed(JSON.stringify({ tool_name: tool, tool_input: { command }, cwd: '/repo', session_id: 'agree' }), deps());
        const reads = astCreates(parsed.parsed).map((f) => f.read);
        if (hand.unreadable !== null || hand.noRead || reads.length === 0 || reads.some((r) => r.bad !== null)) continue;
        compared += 1;
        const handHeads = [...hand.heads].sort();
        const parserHeads = [...new Set(reads.flatMap((r) => r.heads))].sort();
        expect(handHeads, `${tool}: ${command}`).toEqual(parserHeads);
      }
      // The corpus must really compare something: most of it is readable by both.
      expect(compared, `${tool}: commands compared`).toBeGreaterThanOrEqual(20);
    });
  }
});
