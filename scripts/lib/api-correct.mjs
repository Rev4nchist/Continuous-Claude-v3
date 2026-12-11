// The correction of one `unknown` ledger row to the Console figure (card bg-api-seam; Dave's tap in the seat session, 2026-12-11).
// It changes nothing without Dave's tap. The first call writes an offer and returns the question for AskUserQuestion; the next call
// claims that tap once, writes an audit line and corrects the row.
// The tap uses the store step `cli-skip` (seat ruling: no new step) with its own key. A ':' is in the key, and no branch name can hold
// one, so a correction tap can never read as a flag skip, a cap lift or a run-2 tap, and none of those reads as a correction.
// The `head` of the decision is a hash of the ledger row, not a git head: a row that changed needs a new tap.
import { createHash } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import path from 'node:path';
import { POOLS, correctRow, snapshot, stateFile } from './api-ledger.mjs';
import { decisionKey, decisionRead, decisionUse, offerWrite } from '../github/lib/decisions.mjs';

const STEP = 'cli-skip';
const KEEP_LABEL = 'Keep the row';
const dollars = (micro) => `$${(micro / 1e6).toFixed(2)}`;

function findRow(stateDir, id) {
  for (const pool of Object.keys(POOLS)) {
    const row = snapshot(stateFile(stateDir, pool)).rows.find((r) => r.id === id && r.status === 'unknown');
    if (row) return { pool, row };
  }
  return null;
}

const questionOf = (pool, row, microUsd) => ({
  header: 'API ledger',
  question: `Correct one unknown row of API pool ${pool}? Row ${row.id.slice(0, 8)} of ${row.at.slice(0, 10)} is booked at ${dollars(row.microUsd)}. The Console figure for it is ${dollars(microUsd)}.`,
  options: [
    { label: `Set the row to ${dollars(microUsd)}`, description: 'The ledger takes the Console figure. An audit line is written. The tap works once.' },
    { label: KEEP_LABEL, description: 'The row stays at its worst case.' },
  ],
});

/** { ok: true } or { ok: false, reason: 'amount' | 'no-unknown-row' | 'needs-tap' | 'declined' | ... , ask? }. */
export function correct({ stateDir, id, usd, now = Date.now(), io }) {
  const microUsd = Math.round(usd * 1e6);
  if (!Number.isFinite(usd) || usd < 0) return { ok: false, reason: 'amount' };
  const found = findRow(stateDir, id);
  if (!found) return { ok: false, reason: 'no-unknown-row' };
  const { pool, row } = found;
  const t = { step: STEP, key: `${decisionKey({ branch: 'api-credits' })}!correct:${pool}:${id}:${microUsd}`, head: createHash('sha256').update(JSON.stringify(row)).digest('hex') };
  const spec = questionOf(pool, row, microUsd);
  const tap = decisionRead(t);
  if (!tap) {
    const offered = offerWrite({ ...t, spec });
    return offered.ok ? { ok: false, reason: 'needs-tap', ask: spec } : { ok: false, reason: offered.reason };
  }
  if (tap.label.replace(/ \(Recommended\)$/, '') !== spec.options[0].label) {
    decisionUse({ ...t, label: tap.label, at: tap.at }); // a "keep" tap is spent too: the next run asks again
    return { ok: false, reason: 'declined' };
  }
  const used = decisionUse({ ...t, label: tap.label, at: tap.at });
  if (!used.ok) return { ok: false, reason: used.reason };
  // The intent line goes first, so a correction with no line cannot happen. A second line says when the write failed.
  const audit = (result) => appendFileSync(path.join(stateDir, 'api-credits-audit.jsonl'), `${JSON.stringify({ at: new Date(now).toISOString(), result, pool, id, fromMicroUsd: row.microUsd, toMicroUsd: microUsd, tapAt: tap.at })}\n`);
  audit('intent');
  let done;
  try { done = correctRow(stateFile(stateDir, pool), id, microUsd, io); } catch (err) { audit('failed'); throw err; }
  if (!done.ok) audit('failed');
  return done;
}
