/**
 * One open-pr label matcher for both hooks (card tap-spend-after-create, counsel E4, seat ruling 12-15 17:45).
 * pre-pr-gate had an anchored OPEN_PR_LABEL, decision-gate a prefix test (/^Open draft PR\b/). They could drift.
 *
 *   E4a the shared matcher is the one pre-pr-gate exports and decision-gate uses
 *   E4b the labels that ship-ask.mjs and app-ask.mjs write for the open option match; the other options do not
 *   E4c a label that only starts with the words does not match ("Open draft PR now")
 */
import { describe, expect, it } from 'vitest';
import { isOpenPrLabel as gateIsOpenPrLabel } from '../decision-gate.js';
import { OPEN_PR_LABEL } from '../pre-pr-gate.js';
import { isOpenPrLabel, OPEN_PR_LABEL as SHARED } from '../shared/open-pr-label.js';
// @ts-ignore TS7016: the .mjs files have no declaration file.
import { openPrSpec as appOpenPrSpec } from '../../../../scripts/github/app-ask.mjs';
// @ts-ignore TS7016
import { openPrSpec as shipOpenPrSpec } from '../../../../scripts/github/ship-ask.mjs';

const labelsOf = (spec: { options: { label: string }[] }): string[] => spec.options.map((o) => o.label);
const ship = shipOpenPrSpec({ branch: 'feat/x', head: 'a'.repeat(40), stampHead: 'a'.repeat(40), stampAt: '2026-12-15T12:00:00Z', now: '2026-12-15T12:30:00Z', rows: 3, fails: 0, change: null, cliDetail: null, costUsd: 0 });
const app = appOpenPrSpec({ repo: 'o/r', branch: 'feat/x', base: 'main', head: 'a'.repeat(40) });

describe('E4: one open-pr label matcher', () => {
  it('E4a: pre-pr-gate exports the shared matcher and decision-gate uses the same function', () => {
    // Breaks when: either hook keeps its own copy of the test.
    expect(OPEN_PR_LABEL).toBe(SHARED);
    expect(gateIsOpenPrLabel).toBe(isOpenPrLabel);
  });

  it('E4b: the open option of both ask scripts matches, with and without the recommended suffix; no other option does', () => {
    // Breaks when: a script renames its open option and the matcher is not updated (the tap would then never count).
    for (const spec of [ship, app]) {
      const [open, ...others] = labelsOf(spec);
      // opt() already adds " (Recommended)" to the first option.
      expect(isOpenPrLabel(open)).toBe(true);
      expect(isOpenPrLabel(open.replace(/ \(Recommended\)$/, ''))).toBe(true);
      for (const other of others) expect(isOpenPrLabel(other), other).toBe(false);
    }
  });

  it('E4c: a label that only starts with the words does not match', () => {
    // Breaks when: the matcher is a prefix test again (the stricter pre-pr-gate reading and the looser decision-gate reading would differ).
    for (const label of ['Open draft PR now', 'Open draft PRs', 'open draft pr', ' Open draft PR', 'Open draft PR (Recommended) x', '']) expect(isOpenPrLabel(label), label).toBe(false);
  });
});
