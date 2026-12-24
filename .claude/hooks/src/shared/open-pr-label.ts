/**
 * The label of Dave's open-pr tap, in one place (card tap-spend-after-create, counsel E4).
 * The open-pr questions of ship-ask.mjs and app-ask.mjs write the option "Open draft PR"; ship-ask adds " (Recommended)" to the recommended one.
 * pre-pr-gate (does the tap exist before it spends the cli-skip tap) and decision-gate (does the create have its tap) both use this test.
 * Anchored: a label that only starts with the words is not the tap.
 */
export const OPEN_PR_LABEL = /^Open draft PR(?: \(Recommended\))?$/;

export const isOpenPrLabel = (label: string): boolean => typeof label === 'string' && OPEN_PR_LABEL.test(label);
