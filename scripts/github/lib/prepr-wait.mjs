// pre-pr --wait-lock (card prepr-wait-queue, round 4: Dave 12-15 "Simpler design", counsel HOLD at f39b8171).
// The run keeps its four slots. Before the wait the head must contain fork/main. After the grant fork/main is read again: a moved main stops
// the run before any gate (VOID: nothing ran). The script writes the START, END and VOID lane lines and the seat line itself, so a builder
// no longer types them. The script never merges and never pushes. pre-pr.mjs passes in what it already reads.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SEAT = 'RE Program Seat';

/** The lane of a card branch ("card/x" is lane "x"), or null. A name that starts with a dash would read as a flag of the lane command. */
export const laneOfBranch = (branch) => (/^card\/([A-Za-z0-9._][A-Za-z0-9._-]*)$/.exec(String(branch))?.[1] ?? null);

const clock = (now) => now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short' });
const short = (h) => (h ? String(h).slice(0, 8) : 'none');

/**
 * The text of one lane note and seat line. START and END are the words land-wrap and the seat read; VOID says nothing ran.
 * Only END PASS tells the builder to push. A FAIL, an ERROR or a VOID never does (counsel T7).
 */
export function noteText({ word, head, result, failing, reason, free, load, now = new Date() }) {
  const at = clock(now);
  // The clock stands right after START: the wrap table counts a START only with a time or a pid after the word (wrap-all-table.mjs noteSignals).
  // V7.2: the START names free memory and load as read at the grant. A value that was not read is left out, never typed.
  const reads = `${Number.isFinite(Number(free)) && free !== null && free !== undefined ? ` free ${free} GB` : ''}${Number.isFinite(Number(load)) && load !== null && load !== undefined ? ` load ${load}` : ''}`;
  if (word === 'START') return `PRE-PR START ${at} head ${short(head)} (--wait-lock run)${reads}. WAITS ON: the run. NEXT: the END line.`;
  if (word === 'VOID') return `${at} PRE-PR VOID ${short(head)} (${reason ?? 'no reason given'}): nothing ran. NEXT: merge fork/main if it moved, then run pre-pr --wait-lock again.`;
  const failed = failing ? ` (${failing})` : '';
  if (result === 'PASS') return `${at} PRE-PR END PASS ${short(head)}. NEXT: push the head, then Open PR.`;
  if (result === 'FAIL') return `${at} PRE-PR END FAIL ${short(head)}${failed}. Nothing was stamped. NEXT: read the log, fix the failing step, run pre-pr again.`;
  return `${at} PRE-PR END ${result ?? 'ERROR'} ${short(head)}${failed}. Nothing was stamped. NEXT: read the log, then run pre-pr again.`;
}

/** A lane command that never blocks the run: Windows ends node about 5 s after a terminal closes, and a spawnSync of up to 30 s would hold the END row and the lock release. */
export const startDetached = (cmd, args, spawnFn = spawn) => spawnFn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true });

/**
 * The reporter of one run: ({ word, head, result, failing, reason, note }) appends one seat line (a lane event). It never writes the lane note: `lane note` replaces
 * the whole note of the builder (V7.10 proof, MS: links) and two detached writers have no order (counsel T4, round 5). The command is only started: the run
 * goes on at once. A line that cannot be written never stops the run: it is printed when its command ends, so the builder sends it by hand.
 * The END and VOID text is always printed too, because the process can end before a failed command reports back.
 * Without a lane (a branch that is not card/x) the text is printed only.
 */
export function laneReporter({ lane, say, start = startDetached, now = () => new Date(), cli = path.join(os.homedir(), '.claude', 'scripts', 'lane.mjs') }) {
  const send = (args) => {
    const failed = () => say(`pre-pr: this lane line was not written, send it by hand: node ${JSON.stringify(cli)} ${args.map((a) => JSON.stringify(a)).join(' ')}`);
    try {
      const child = start(process.execPath, [cli, ...args]);
      child.on('error', failed);
      child.on('exit', (code) => { if (code !== 0) failed(); });
      child.unref?.();
    } catch { failed(); }
  };
  return (event) => {
    const text = `${noteText({ ...event, now: now() })}${event.note ? ` (${event.note})` : ''}`;
    if (lane) send(['say', `lane ${lane}: ${text}`, '--to', SEAT]);
    if (event.word !== 'START') say(`pre-pr: the ${event.word} lane line${lane ? ', send it by hand if it was not written' : ' (this branch is no card lane: nothing was written)'}: ${text}`);
  };
}

/** Why fork/main must not be read as unchanged at the grant, or null. A tip that was never read before the wait, or cannot be read now, is a reason: fail closed. */
export function mainMovedReason({ before, now }) {
  if (!before) return 'the fork/main tip was not read before the wait';
  if (!now) return 'the fork/main tip could not be read after the grant';
  if (before === now) return null;
  return `fork/main moved while the run waited (${short(before)} to ${short(now)})`;
}

/**
 * Why the run is no longer the run that waited, or null: the branch or HEAD changed while it waited (counsel T6). A START or END would go to the lane of the old branch,
 * and the merge-base check was made for the old HEAD. `before` and `now` are { head, branch }. A value that was not read is a reason: fail closed.
 */
export function selfChangedReason({ before, now }) {
  if (!before) return 'the branch and HEAD were not read before the wait';
  if (!now) return 'the branch and HEAD could not be read after the grant';
  if (before.branch !== now.branch) return `the branch changed from ${before.branch || 'none'} to ${now.branch || 'none'} while the run waited`;
  if (before.head !== now.head) return `HEAD moved from ${short(before.head)} to ${short(now.head)} while the run waited`;
  return null;
}

/** Why the run must not start to wait, or null: the head has not merged fork/main (git:behind would refuse it after the wait), or the tip is unread. */
export function beforeWaitRefusal({ tip, contains }) {
  if (!tip || contains === null || contains === undefined) return 'the fork/main tip could not be read: nothing waited';
  if (contains !== true) return 'the head does not contain fork/main: merge fork/main into the branch (V7.10), then run pre-pr --wait-lock again';
  return null;
}

/**
 * The tip of fork/<base> after one fetch, or null. The full ref name (a local branch called fork/main would win over the bare name).
 * `fetch({ base })` returns { state: 'ok' } on success.
 */
export function readMainTip({ git, fork = 'fork', base = 'main', fetch }) {
  try {
    if (fetch({ base })?.state !== 'ok') return null;
    const run = git(['rev-parse', '--verify', `refs/remotes/${fork}/${base}`]);
    const tip = run.status === 0 ? run.stdout.trim() : '';
    return /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(tip) ? tip : null; // SHA-1 or SHA-256 object names
  } catch { return null; }
}

/**
 * The check before the wait, with its lane line. Reads the fork/main tip, asks whether the head contains it, and on a refusal reports VOID to the lane and the
 * seat (nothing waited, nothing ran): the builder reads stderr, the seat reads the lane. A git error from the ancestor check (status other than 0 or 1) reads
 * as "could not be read", never as "does not contain". Returns { refused, watch }: `watch` is what takeRunLock reads at the grant.
 */
export function prepareWait({ git, fetch, readTip = readMainTip, head, report, fork = 'fork', base = 'main', self = null }) {
  const read = () => readTip({ git, fork, base, fetch });
  const tip = read();
  let contains = null;
  if (tip) {
    const status = git(['merge-base', '--is-ancestor', tip, 'HEAD']).status;
    contains = status === 0 ? true : (status === 1 ? false : null);
  }
  const refused = beforeWaitRefusal({ tip, contains });
  if (refused) {
    try { report({ word: 'VOID', head, reason: refused }); } catch { /* a lane line never stops the run */ }
    return { refused, watch: null };
  }
  // `self` ({ before, read }) is the branch and HEAD of this run: takeRunLock compares them at each retry and at the grant (selfChangedReason).
  return { refused: null, watch: { report, tip: { before: tip, read }, ...(self ? { self } : {}) } };
}

/** Why `head` is new since `lastHead`, the head of the newest gate-log row of this branch. A read that fails never says "only a merge". */
export function whyNewHead({ lastHead, head, git }) {
  if (!lastHead || !/^[0-9a-f]{40,64}$/.test(String(lastHead))) return 'first'; // a log value that is no object name never reaches git
  if (lastHead === head) return 'same-head';
  if (git(['merge-base', '--is-ancestor', lastHead, head]).status !== 0) return 'rewritten';
  const own = git(['log', '--first-parent', '--no-merges', '--format=%H', `${lastHead}..${head}`]);
  if (own.status !== 0) return 'new-commits';
  return own.stdout.trim() ? 'new-commits' : 'merge-main';
}

/** The head of the newest gate-log row of this branch, or null. A torn line is skipped. */
export function lastGateHead(file, branch) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch { return null; }
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (!lines[i].includes(branch)) continue;
    try {
      const row = JSON.parse(lines[i]);
      if (row.branch === branch && row.head) return row.head;
    } catch { /* a torn line */ }
  }
  return null;
}
