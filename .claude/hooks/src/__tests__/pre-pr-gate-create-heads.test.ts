/**
 * Card tap-used-on-refused-create, counsel HOLD at d7f1c9e9 (T2, T3, T4): the heads a create names must be read the way decision-gate reads them,
 * from the words of the create call only. A title that holds the text "--head" is not a head; two spellings that decision-gate counts must count here.
 *
 *   - a quoted title or body that holds "--head" counts as a head          -> H1
 *   - the same head named twice counts as two                              -> H2
 *   - a head option of an earlier command (gh pr list) counts              -> H3
 *   - a second head in any spelling is missed (-dH, --field=head=, ...)    -> H4
 *   - the owner prefix stays on the head                                    -> H5
 *   - headBranchOf misses --field=head=, --raw-field=head= or -dH           -> H6
 *   - the api form with one head counts as none or two                      -> H7
 *   - a create with no head counts a head                                   -> H8
 */
import { describe, expect, it } from 'vitest';
import { createFactsOf, createHeadsOf, headBranchOf } from '../pre-pr-gate.js';

// decision-gate's own reader (shared/create-read.ts) now reads the create (Dave's pick 12-15 19:05): the old hand lexer and headCountOf are gone.
const headCountOf = (c: string): number => createHeadsOf(c).length;

const REPO = 'Rev4nchist/Continuous-Claude-v3';
const TAIL = '--body-file /work/body.md';

describe('H: the heads of a create call', () => {
  it('H1: a quoted title or body that holds the text --head is not a head', () => {
    // Breaks when: the count reads the raw command text (counsel T2).
    expect(createHeadsOf(`gh pr create --draft --head feat/x --title "Fix --head parsing" ${TAIL}`)).toEqual(['feat/x']);
    expect(createHeadsOf(`gh pr create --draft --head feat/x --title 'deny --head a and -H b' ${TAIL}`)).toEqual(['feat/x']);
    expect(createHeadsOf(`gh pr create --draft --head feat/x --body "text -f head=feat/y" ${TAIL}`)).toEqual(['feat/x']);
    expect(headCountOf(`gh pr create --head feat/x --title "Fix --head parsing" ${TAIL}`)).toBe(1);
  });

  it('H2: the same head named twice is one head (decision-gate counts distinct heads)', () => {
    // Breaks when: a repeated identical head is read as two.
    expect(createHeadsOf(`gh pr create --draft --head feat/x --head feat/x ${TAIL}`)).toEqual(['feat/x']);
    expect(headCountOf(`gh pr create --draft --head feat/x --head feat/x ${TAIL}`)).toBe(1);
  });

  it('H3: a head option of an earlier command in the same line is not a head of the create', () => {
    // Breaks when: the whole command text is read, not the create segment.
    expect(createHeadsOf(`gh pr list --head feat/x && gh pr create --draft --head feat/y ${TAIL}`)).toEqual(['feat/y']);
    expect(createHeadsOf(`gh pr list --head feat/x ; gh pr create --draft ${TAIL}`)).toEqual([]);
    expect(headCountOf(`gh pr list --head feat/x && gh pr create --draft --head feat/x ${TAIL}`)).toBe(1);
  });

  it('H4: two different heads are two heads in every spelling', () => {
    // Breaks when: any of these spellings is missed (counsel T3 and T4: -dH, --field=head=, --raw-field=head=).
    const pairs = [
      `gh pr create --draft --head feat/x --head feat/y ${TAIL}`,
      `gh pr create --draft -H feat/x -H feat/y ${TAIL}`,
      `gh pr create --draft --head=feat/x --head=feat/y ${TAIL}`,
      `gh pr create --draft --head feat/x -dH feat/y ${TAIL}`,
      `gh pr create --draft -Hfeat/x -Hfeat/y ${TAIL}`,
      `gh pr create --draft --head feat/x -Hfeat/y ${TAIL}`,
      `gh api repos/${REPO}/pulls -X POST -f head=feat/x --field=head=feat/y -F body=@/work/body.md`,
      `gh api repos/${REPO}/pulls -X POST --field=head=feat/x --raw-field=head=feat/y -F body=@/work/body.md`,
      `gh api repos/${REPO}/pulls -X POST -f head=feat/x -fhead=feat/y -F body=@/work/body.md`,
      `gh api repos/${REPO}/pulls -X POST --field head=feat/x --raw-field head=feat/y -F body=@/work/body.md`,
    ];
    for (const c of pairs) {
      expect(new Set(createHeadsOf(c)), c).toEqual(new Set(['feat/x', 'feat/y']));
      expect(headCountOf(c), c).toBe(2);
    }
  });

  it('H5: quotes are stripped from the head; the owner prefix stays in the values (decision-gate counts raw values) and is dropped for the branch', () => {
    // Breaks when: someone:feat/x and feat/x are counted as one head here while decision-gate counts two (counsel 1851 T3).
    expect(createHeadsOf(`gh pr create --head someone:feat/x ${TAIL}`)).toEqual(['someone:feat/x']);
    expect(headBranchOf(`gh pr create --head someone:feat/x ${TAIL}`)).toBe('feat/x');
    expect(createHeadsOf(`gh pr create --head "feat/x" ${TAIL}`)).toEqual(['feat/x']);
    expect(headBranchOf(`gh pr create --head 'owner:feat/x' ${TAIL}`)).toBe('feat/x');
  });

  it('H6: headBranchOf reads --field=head=, --raw-field=head= and a clustered -dH', () => {
    // Breaks when: --field=head=feat/y is read as "no head", so the gate checks the checkout branch while decision-gate checks feat/y (counsel T3).
    expect(headBranchOf(`gh api repos/${REPO}/pulls -X POST --field=head=feat/y -F body=@/work/body.md`)).toBe('feat/y');
    expect(headBranchOf(`gh api repos/${REPO}/pulls -X POST --raw-field=head=feat/y -F body=@/work/body.md`)).toBe('feat/y');
    expect(headBranchOf(`gh pr create --draft -dH feat/y ${TAIL}`)).toBe('feat/y');
    expect(headBranchOf(`gh pr create --draft --head feat/x ${TAIL}`)).toBe('feat/x');
    expect(headBranchOf(`gh pr create --draft ${TAIL}`)).toBeNull();
  });

  it('H7: the api form with one head counts one', () => {
    // Breaks when: -f head= is not read or is read twice.
    const c = `gh api repos/${REPO}/pulls -X POST -f head=feat/x -f base=main -F body=@/work/body.md`;
    expect(createHeadsOf(c)).toEqual(['feat/x']);
    expect(headCountOf(c)).toBe(1);
  });

  it('H9 (critic, closing review): a command that holds no create the shared reader can find reports noRead, so the tap path treats it as unreadable', () => {
    // Breaks when: a create that pre-pr-gate sees but the shared reader does not (no read at all) leaves `unreadable` null and the tap path checks the checkout branch.
    expect(createFactsOf('echo hello').noRead).toBe(true);
    expect(createFactsOf(`gh pr create --draft --head feat/x ${TAIL}`).noRead).toBe(false);
  });

  it('H10 (aegis F2): a PowerShell doubled single quote makes the create unreadable; bash keeps reading it', () => {
    // Breaks when: pairedWords joins 'feat''x' into featx while the parser reads feat'x.
    expect(createFactsOf(`gh pr create --head 'feat''x' ${TAIL}`, 'PowerShell').unreadable).not.toBeNull();
    expect(createFactsOf(`gh pr create --head 'feat''x' ${TAIL}`, 'Bash').unreadable).toBeNull();
  });

  it('H8: a create with no head names none', () => {
    // Breaks when: a text in the title is counted as the head of a create with no head option.
    expect(createHeadsOf(`gh pr create --draft --title "use --head later" ${TAIL}`)).toEqual([]);
    expect(headCountOf(`gh pr create --draft ${TAIL}`)).toBe(0);
  });
});
