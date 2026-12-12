// The two ledger changes that can lift a refusal, each only with Dave's tap (card bg-api-seam; seat session, 2026-12-11):
// one `unknown` row set to the Console figure, and the stored Console figure itself.
// It changes nothing without Dave's tap. The first call writes an offer and returns the question for AskUserQuestion; the next call
// claims that tap once, writes an audit line and corrects the row.
// The tap uses the store step `cli-skip` (seat ruling: no new step) with its own key. A ':' is in the key, and no branch name can hold
// one, so a correction tap can never read as a flag skip, a cap lift or a run-2 tap, and none of those reads as a correction.
// The `head` of the decision is a hash of the ledger row, not a git head: a row that changed needs a new tap.
import { createHash } from 'node:crypto';
import { appendFileSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { POOLS, correctRow, periodOf, setConsole, snapshot, stateFile } from './api-ledger.mjs';
import { DECISIONS_ENV, DECISION_LOG_ENV, decisionKey, decisionRead, decisionUse, offerRead, offerWrite } from '../github/lib/decisions.mjs';

const STEP = 'cli-skip';
const KEEP_ROW = 'Keep the row';
const KEEP_FIGURE = 'Keep the figure';
const dollars = (micro) => `$${(micro / 1e6).toFixed(2)}`;
const hashOf = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const keyOf = (rest) => `${decisionKey({ branch: 'api-credits' })}!${rest}`;

const realName = (p) => { try { return realpathSync.native(p).toLowerCase(); } catch { return path.resolve(p).toLowerCase(); } };

/**
 * A moved decision store may hold a self-made tap. It never reaches the ledger of the real account, whoever imports this
 * file; a test gives its own ledger folder.
 */
const movedStore = (stateDir) => Boolean(process.env[DECISIONS_ENV] || process.env[DECISION_LOG_ENV])
  && realName(stateDir) === realName(path.join(os.userInfo().homedir, '.claude', 'state'));

/**
 * Claims Dave's tap for one change: { ok: true, tapAt }, or the refusal. With no tap it writes the offer and returns the question.
 * The first option of the spec is the yes.
 */
function claim(t, spec) {
  const tap = decisionRead(t);
  if (!tap) {
    const offered = offerWrite({ ...t, spec });
    return offered.ok ? { ok: false, reason: 'needs-tap', ask: spec } : { ok: false, reason: offered.reason };
  }
  const offeredAt = offerRead(t)?.at; // read before the use drops the offer
  const used = decisionUse({ ...t, label: tap.label, at: tap.at }); // a "keep" tap is spent too: the next run asks again
  if (tap.label.replace(/ \(Recommended\)$/, '') !== spec.options[0].label) return { ok: false, reason: 'declined' };
  return used.ok ? { ok: true, tapAt: tap.at, offeredAt } : { ok: false, reason: used.reason };
}

const auditLine = (stateDir, line, result) => appendFileSync(path.join(stateDir, 'api-credits-audit.jsonl'), `${JSON.stringify({ ...line, result })}\n`);

/** The intent line goes first, so a change with no line cannot happen. A second line says when the write failed. */
function audited(stateDir, line, write) {
  const audit = (result) => auditLine(stateDir, line, result);
  audit('intent');
  let done;
  try { done = write(); } catch (err) { audit('failed'); throw err; }
  if (!done.ok) audit('failed');
  else { try { audit('done'); } catch { /* the change is made; the intent line stands */ } }
  return done;
}

function findRow(stateDir, id) {
  for (const pool of Object.keys(POOLS)) {
    const row = snapshot(stateFile(stateDir, pool)).rows.find((r) => r.id === id && r.status === 'unknown');
    if (row) return { pool, row };
  }
  return null;
}

const rowQuestion = (pool, row, microUsd) => ({
  header: 'API ledger',
  question: `Correct one unknown row of API pool ${pool}? Row ${row.id.slice(0, 8)} of ${row.at.slice(0, 10)} is booked at ${dollars(row.microUsd)}. The Console figure for it is ${dollars(microUsd)}.`,
  options: [
    { label: `Set the row to ${dollars(microUsd)}`, description: 'The ledger takes the Console figure. An audit line is written. The tap works once.' },
    { label: KEEP_ROW, description: 'The row stays at its worst case.' },
  ],
});

const figureQuestion = (pool, figure, microUsd) => ({
  header: 'API Console',
  question: `Store ${dollars(microUsd)} as the Console figure of API pool ${pool}? Stored now: ${figure ? `${dollars(figure.usd * 1e6)} of ${figure.at.slice(0, 10)}` : 'none'}. Live calls compare the ledger with this figure.`,
  options: [
    { label: `Store ${dollars(microUsd)} for pool ${pool}`, description: 'You read this figure in the Console of this pool. The tap works once.' },
    { label: KEEP_FIGURE, description: 'The stored figure stays.' },
  ],
});

/** { ok: true } or { ok: false, reason: 'amount' | 'no-unknown-row' | 'needs-tap' | 'declined' | ... , ask? }. */
export function correct({ stateDir, id, usd, now = Date.now(), io }) {
  if (movedStore(stateDir)) return { ok: false, reason: 'moved-store' };
  const microUsd = Math.round(usd * 1e6);
  if (!Number.isFinite(usd) || usd < 0 || !Number.isSafeInteger(microUsd)) return { ok: false, reason: 'amount' };
  const found = findRow(stateDir, id);
  if (!found) return { ok: false, reason: 'no-unknown-row' };
  const { pool, row } = found;
  const tap = claim({ step: STEP, key: keyOf(`correct:${pool}:${id}:${microUsd}`), head: hashOf(row) }, rowQuestion(pool, row, microUsd));
  if (!tap.ok) return tap;
  const line = { at: new Date(now).toISOString(), what: 'correct', pool, id, fromMicroUsd: row.microUsd, toMicroUsd: microUsd, tapAt: tap.tapAt };
  return audited(stateDir, line, () => correctRow(stateFile(stateDir, pool), id, microUsd, io));
}

/** Stores the Console figure of a pool, after Dave's tap: it can lift a refusal of live calls. Same results as correct. */
export function storeConsole({ stateDir, pool, usd, now = Date.now(), io }) {
  if (movedStore(stateDir)) return { ok: false, reason: 'moved-store' };
  if (!Object.hasOwn(POOLS, pool ?? '')) return { ok: false, reason: 'pool' };
  const microUsd = Math.round(usd * 1e6);
  if (!Number.isFinite(usd) || usd < 0 || !Number.isSafeInteger(microUsd)) return { ok: false, reason: 'amount' };
  const file = stateFile(stateDir, pool);
  const { console: figure } = snapshot(file);
  const tap = claim({ step: STEP, key: keyOf(`console:${pool}:${microUsd}`), head: hashOf(figure) }, figureQuestion(pool, figure, microUsd));
  if (!tap.ok) return tap;
  // The figure was read when it was offered. It never takes the time of this run, and it cannot cross into a new period.
  const readAt = Date.parse(tap.offeredAt ?? '');
  const { anchorDay } = POOLS[pool];
  const line = { at: new Date(now).toISOString(), what: 'console', pool, fromUsd: figure?.usd ?? null, toUsd: usd, readAt: tap.offeredAt, tapAt: tap.tapAt };
  if (!Number.isFinite(readAt) || periodOf(readAt, anchorDay) !== periodOf(now, anchorDay)) {
    // The tap is spent and nothing is stored: that leaves a line, so a tap never disappears without a trace.
    try { auditLine(stateDir, line, 'refused: old-period'); } catch { /* the refusal stands without the line */ }
    return { ok: false, reason: 'old-period' };
  }
  // The figure is written only while the stored one is still the one that was shown to Dave.
  return audited(stateDir, line, () => setConsole(file, pool, usd, readAt, io, { expect: figure ?? null }));
}
