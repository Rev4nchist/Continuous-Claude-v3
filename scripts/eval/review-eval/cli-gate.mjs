// CLI gate rows 1 to 4 of the re-retire-prepr-cli bar (re-label-two-family). STUB: phase 1 (RED). Every function throws until phase 2.
// Contract (the tests in cli-gate.test.mjs pin it):
//   pair: { pr, head, mergedAt (ISO text), cliOnlyMajors: [findingId], engineFindings: [findingId], escapes: number }
//   label row: { findingId, by, verdict, judgeVersion, labeledAt }
//   bands: the frozen band set { head: band } (Dave 2026-11-28). The live bandOf is never called.
//   judgeCalibration: { n, byFamily: { family: { tpr, tnr } } } or null.
//   A row is { row: 1..4, status: 'PASS' | 'FAIL' | 'NOTE', n, byBand, source }.

const notYet = () => { throw new Error('not implemented'); };

/** True only for a pass line of audit version 2 or later, with runOk true and at least one result event. */
export function countsPair(auditLine) { return notYet(auditLine); }

/** A replay row counts only when its status is ok and its audit line has symlinkCheck pass. */
export function replayRowOk(row, line) { return notYet(row, line); }

/** The newest read-audit line per runId over many files. deps.readLines(file) reads one file. */
export function newestLines(files, deps) { return notYet(files, deps); }

/** Rows 1 to 4. now is epoch ms. lastMergeAt is ISO text. */
export function rowsOneToFour({ pairs, labels, bands, now, linkWriterRan, lastMergeAt, judgeCalibration }) {
  return notYet(pairs, labels, bands, now, linkWriterRan, lastMergeAt, judgeCalibration);
}

/** The band of a head from the frozen set. An unknown head gives null. */
export function frozenBandOf(head, frozenSet) { return notYet(head, frozenSet); }

/** Print rows 1 to 4. deps: { out, loadInputs(argv), now }. Returns the exit code (0). */
export function main(argv, deps) { return notYet(argv, deps); }
