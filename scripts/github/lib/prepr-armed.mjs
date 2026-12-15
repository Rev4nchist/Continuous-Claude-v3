// The armed pre-pr run (card prepr-wait-queue, `pre-pr.mjs --queue`): a builder arms a ready head and the run does the steps
// at the grant by hand today: merge fork/main, the V7.10 check, the START and END lines. The script never pushes.
// Only the refusals, the head's cause and the lane lines live here. pre-pr.mjs passes in what it already reads.
import { spawn } from 'node:child_process';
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
export function queueRefusal({ band, goRow, v710Exit, capFlag, run2, base }) {
  // V7.10 and the grant merge always use fork/main: a run armed for another base would be checked against the wrong tree.
  if (base !== undefined && base !== 'main') return `the base ${base} is not main: --queue merges fork/main`;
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
// A name that starts with a dash would read as a flag of the lane command.
export const laneOfBranch = (branch) => (/^card\/([A-Za-z0-9._][A-Za-z0-9._-]*)$/.exec(String(branch))?.[1] ?? null);

const clock = (now) => now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short' });

/** A lane command that never blocks the run: Windows ends node about 5 s after a terminal closes, and a spawnSync of up to 30 s would hold the END row and the lock release. */
export const startDetached = (cmd, args, spawnFn = spawn) => spawnFn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true });

/**
 * The lane note and the seat line of an armed run. The words PRE-PR START and PRE-PR END are the ones land-wrap and the seat read.
 * Both commands are only started here: the run goes on at once. A line that cannot be written never stops the run: it is printed when
 * its command ends, so the builder sends it by hand.
 */
export function laneReporter({ lane, say, start = startDetached, now = () => new Date(), cli = path.join(os.homedir(), '.claude', 'scripts', 'lane.mjs') }) {
  const send = (args) => {
    const failed = () => say(`pre-pr: this lane line was not written, send it by hand: ${args.join(' ')}`);
    try {
      const child = start(process.execPath, [cli, ...args]);
      child.on('error', failed);
      child.on('exit', (code) => { if (code !== 0) failed(); });
      child.unref?.();
    } catch { failed(); }
  };
  return ({ word, head, result }) => {
    const text = word === 'START'
      ? `${clock(now())} PRE-PR START ${head} (armed run). WAITS ON: the run. NEXT: END, then push the merged head.`
      : `${clock(now())} PRE-PR END ${result} ${head} (armed run). NEXT: push the head, then Open PR.`;
    send(['note', lane, text]);
    send(['say', `lane ${lane}: ${text}`, '--to', SEAT]);
    // The process can end before a failed command reports back: the END text is always printed, so the builder can send it by hand.
    if (word === 'END') say(`pre-pr: the END lane line, send it by hand if it was not written: ${text}`);
  };
}

/**
 * Why the grant must not merge: the branch or the head is no longer the one that was armed (a commit, a checkout or a rebase during the wait),
 * or it cannot be read. The GO, the V7.10 check and the preflight were all made for the armed head.
 */
export function grantRefusal({ armed, now }) {
  if (!now?.branch || !now?.head) return 'the branch and head could not be read at the grant';
  if (now.branch !== armed.branch) return `the branch is ${now.branch} now, it was ${armed.branch} when armed`;
  if (now.head !== armed.head) return `the head moved during the wait (${String(armed.head).slice(0, 8)} to ${String(now.head).slice(0, 8)}); the GO and the checks were for the armed head`;
  return null;
}

const TRUST_FILES = new Set(['review-router.config.json']);
// Folders whose files run as scripts or gates. Compared in lower case: Windows keeps one folder under two spellings.
const TRUST_DIRS = ['scripts/', '.claude/scripts/'];

/**
 * Why main may not be merged at the grant: what main changed since the merge base touches scripts/**, the router config, a guard, a gate or a
 * critical file (the gate list, the band and the GO row were read before the wait, and a merge would stamp the merged head). `paths` is null
 * when the read failed, and then nothing is merged: a failed read is never "main changed nothing". Seat ruling B, 12-15.
 */
export function mergeRefusal({ paths, band }) {
  if (!Array.isArray(paths)) return 'the files that main changed could not be read';
  if (paths.length === 0) return null;
  // A path that git printed in quotes (a non-ASCII name) is never read as safe.
  const trust = paths.find((p) => p.startsWith('"') || TRUST_DIRS.some((d) => p.toLowerCase().startsWith(d)) || TRUST_FILES.has(p.toLowerCase()));
  if (trust) return `main changed ${trust} (scripts/**, .claude/scripts/** and the router config are never merged at the grant)`;
  if (!band?.band) return 'the risk band of what main changed is not known';
  if (band.band === 'HIGH' || band.band === 'CRITICAL') return `what main changed is risk band ${band.band}`;
  for (const [key, label] of [['tapFiles', 'a guard'], ['gateFiles', 'a gate file'], ['trustFiles', 'a trust file'], ['forceHighFiles', 'a forced-high file']]) {
    if (Array.isArray(band[key]) && band[key].length > 0) return `main changed ${label} (${band[key][0]})`;
  }
  return null;
}

/**
 * The merge at the grant, behind both checks. A refusal merges nothing and says why; the builder runs pre-pr the usual way (git:behind
 * decides there). Every read is a seam for a test.
 */
export async function guardedMerge({ armed, readNow, incoming, bandOf, merge }) {
  const stop = (reason) => ({ ok: false, merged: false, lines: [`pre-pr: main is not merged: ${reason}. The slot is freed; run pre-pr the usual way.`] });
  let now = null;
  try { now = readNow(); } catch { /* unread: grantRefusal says so */ }
  const moved = grantRefusal({ armed, now });
  if (moved) return stop(moved);
  let paths = null;
  try { paths = incoming(); } catch { /* unread: mergeRefusal says so */ }
  let band = null;
  if (Array.isArray(paths) && paths.length > 0) { try { band = bandOf(paths); } catch { /* an unknown band refuses */ } }
  const touched = mergeRefusal({ paths, band });
  if (touched) return stop(touched);
  return merge();
}

/**
 * What fork/main changed since the merge base of HEAD, read ONCE, and the commit it was read at: { paths, tip }, or null when any read fails.
 * The full ref name (a local branch called fork/main would win over the bare name), no path quoting and NUL-split output (a non-ASCII name stays one
 * plain path). The caller merges that same commit, so a main commit that lands after this read is never merged unread.
 */
export function incomingPaths({ git, fork, base, fetch }) {
  if (fetch({ base })?.state !== 'ok') return null;
  const tipRun = git(['rev-parse', '--verify', `refs/remotes/${fork}/${base}`]);
  const tip = tipRun.status === 0 ? tipRun.stdout.trim() : '';
  if (!/^[0-9a-f]{7,40}$/.test(tip)) return null;
  const mb = git(['merge-base', 'HEAD', tip]);
  const from = mb.status === 0 ? mb.stdout.trim() : '';
  if (!from) return null;
  const diff = git(['-c', 'core.quotepath=false', 'diff', '--name-only', '--no-renames', '-z', `${from}..${tip}`]);
  if (diff.status !== 0) return null;
  return { paths: diff.stdout.split('\0').filter(Boolean), tip };
}
