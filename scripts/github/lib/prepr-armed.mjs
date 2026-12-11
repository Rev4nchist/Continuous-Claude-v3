// The armed pre-pr run (card prepr-wait-queue, `pre-pr.mjs --queue`): a builder arms a ready head and the run does the steps
// at the grant by hand today: merge fork/main, the V7.10 check, the START and END lines. The script never pushes.
// Only the refusals, the head's cause and the lane lines live here. pre-pr.mjs passes in what it already reads.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** How long an armed run waits for its place. The plain --wait-lock limit is 60 minutes, and a queue of seven needs more. */
export const QUEUE_WAIT_MS = 4 * 60 * 60_000;
const SEAT = 'RE Program Seat';

/**
 * Why this head may not be armed, or null. A refused head keeps today's flow. A merge on grant makes a new head, so a head whose
 * tap or review keys on the head is refused, and so are guard and gate files. An unknown band is refused (fail closed).
 */
export function queueRefusal({ band, goRow, v710Exit, capFlag, run2 }) {
  if (!band?.band) return 'the risk band of the change set is not known';
  if (band.band === 'HIGH' || band.band === 'CRITICAL') return `risk band ${band.band}: a merge after the grant is not allowed for it`;
  if (!Array.isArray(band.tapFiles) || band.tapFiles.length > 0) return `a guard or gate file changes (${band.tapFiles?.[0] ?? 'list unknown'})`;
  if (!goRow) return 'no seat GO row for this lane: ask the seat for a GO first';
  if (v710Exit !== 0) return 'the V7.10 check of this head fails against the GO head: the seat must read it';
  if (capFlag) return 'a cap override tap keys on the head, and the merge makes a new head';
  if (run2) return 'CLI review run 2 is in play, and its tap keys on the head';
  return null;
}

/** Why `head` is new since `lastHead`, the head of the newest gate-log row of this branch. A read that fails never says "only a merge". */
export function whyNewHead({ lastHead, head, git }) {
  if (!lastHead) return 'first';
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

/** The lane of a card branch ("card/x" is lane "x"), or null. */
export const laneOfBranch = (branch) => (/^card\/([A-Za-z0-9._-]+)$/.exec(String(branch))?.[1] ?? null);

const clock = (now) => now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short' });

/**
 * The lane note and the seat line of an armed run. The words PRE-PR START and PRE-PR END are the ones land-wrap and the seat read.
 * A line that cannot be written never stops the run: it is printed so the builder sends it by hand.
 */
export function laneReporter({ lane, say, run = spawnSync, now = () => new Date(), cli = path.join(os.homedir(), '.claude', 'scripts', 'lane.mjs') }) {
  const send = (args) => {
    const r = run(process.execPath, [cli, ...args], { encoding: 'utf8', windowsHide: true, timeout: 30_000 });
    if (r.error || r.status !== 0) say(`pre-pr: this lane line was not written, send it by hand: ${args.join(' ')}`);
  };
  return ({ word, head, result }) => {
    const text = word === 'START'
      ? `${clock(now())} PRE-PR START ${head} (armed run). WAITS ON: the run. NEXT: END, then push the merged head.`
      : `${clock(now())} PRE-PR END ${result} ${head} (armed run). NEXT: push the head, then Open PR.`;
    send(['note', lane, text]);
    send(['say', `lane ${lane}: ${text}`, '--to', SEAT]);
  };
}
