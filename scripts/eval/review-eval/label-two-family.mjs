// Two-family labels (re-label-two-family). STUB: phase 1 (RED). Every function throws until phase 2.
// Contract (the tests in label-two-family.test.mjs pin it):
//   finding: { id, pr, file, line, text, hunk, source: 'cli-only' | 'engine-only' | 'both' }
//   label row: { findingId, by, verdict: 'real' | 'noise' | 'unclear', judgeVersion, labeledAt }
//   Every outside call is a dependency: deps.append(file, text), deps.readLines(file), deps.ledger(), deps.judge(req),
//   deps.runCursor(req), deps.now(), deps.setOf. Nothing here reads a path, a model or the network by itself.
//   A batch request is { family, batch: [{ findingId, prompt }] }; the answer is [{ findingId, verdict }].

const notYet = () => { throw new Error('not implemented'); };

/** Throw when the PR is a holdout or reserve PR. Only a dev PR passes. setOf has the semantics of dataset.setOf. */
export function assertDevPr(pr, cfg, setOf) { return notYet(pr, cfg, setOf); }

/** The labeller list for a finding. cli-only: opus and grok-4.7. engine-only and both: opus and composer-2.5. */
export function familiesFor(finding) { return notYet(finding); }

/** The blind prompt. It holds file, line, text and hunk. It never names the source, the engine, CodeRabbit, the CLI or a label. */
export function buildPrompt(finding) { return notYet(finding); }

/** The tie rule over two labels: [{ by, verdict }] and the finding source. */
export function verdictOf(labels, source) { return notYet(labels, source); }

/** Append one row to the lane's own label file. judgeVersion must be a non-empty string. It never writes an escape file. */
export function writeLabel(file, row, deps) { return notYet(file, row, deps); }

/** Every row of the label file. */
export function readLabels(file, deps) { return notYet(file, deps); }

/** { n, agreement, kappa, engine: { n, agreement, kappa } } over findings that have two labels. */
export function report(rows) { return notYet(rows); }

/** The number of ledger start lines of one session id. */
export function labelRunsUsed(ledgerEntries, sessionId) { return notYet(ledgerEntries, sessionId); }

/** Throw when used reaches the cap (default 20). */
export function refuseAtCap(used, cap) { return notYet(used, cap); }

/** Groups of up to `size` (default 10) findings that this family labels. One family only per group. */
export function planBatches(findings, family, size) { return notYet(findings, family, size); }

/** Label every finding with every family of familiesFor. Resolves { written, cursorRuns, stopped: 'cap' | null }. */
export async function runLabels({ findings, deps }) { return notYet(findings, deps); }
