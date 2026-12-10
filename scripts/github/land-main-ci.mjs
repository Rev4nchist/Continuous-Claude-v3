#!/usr/bin/env node
/**
 * land-main-ci.mjs - the land step waits for green CI on the new main commit before it syncs ~/.claude (card land-combined-check, P0b).
 *
 * Why: land-pr.ps1 synced main into the live ~/.claude before ccv3-checks had finished on the merge commit, so a red main
 * went live first. The sync now waits for this helper. On red or on a timeout the land keeps the old sync cursor and alerts.
 *
 * Usage: node scripts/github/land-main-ci.mjs --repo <owner/name> --sha <merge-commit> [--workflow ccv3-checks] [--timeout-sec 1200] [--poll-sec 20]
 * Green: the workflow run of that name on the sha is complete with success, skipped or neutral, and no check-run on the sha failed.
 * Red:   a failed check-run at any time, or the workflow run ended with anything else (cancelled counts: a push to main cancels the run of
 *        the commit before it, and a cancelled run proves nothing). Pending: no run yet, or a run still going. Pending is polled.
 *
 * Exit: 0 green. 1 red. 3 timeout (still pending). 2 unreadable (gh failed, or fewer items read than total_count): the caller treats 2 like red and holds the sync.
 * Both lists are read page by page (100 per page, at most 10 pages).
 */
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const GREEN_CONCLUSIONS = ['success', 'skipped', 'neutral'];
const RED_CHECK = ['failure', 'timed_out', 'startup_failure', 'action_required', 'cancelled'];

/** One reading of the CI facts of a commit. Pure. `runs` are workflow runs, `checkRuns` are check-runs of the commit. */
export function decideMainCi({ runs, checkRuns }, workflow = 'ccv3-checks') {
  const redChecks = checkRuns.filter((c) => c.status === 'completed' && RED_CHECK.includes(c.conclusion));
  if (redChecks.length) return { state: 'red', message: `check-run ${redChecks.map((c) => `${c.name} ${c.conclusion}`).join(', ')}` };
  const mine = runs.filter((r) => r.name === workflow);
  if (!mine.length) return { state: 'pending', message: `workflow ${workflow} has no run on the commit yet` };
  const notDone = mine.filter((r) => r.status !== 'completed');
  if (notDone.length) return { state: 'pending', message: `workflow ${workflow} is still ${notDone[0].status}` };
  const bad = mine.filter((r) => !GREEN_CONCLUSIONS.includes(r.conclusion));
  if (bad.length) return { state: 'red', message: `workflow ${workflow} concluded ${bad[0].conclusion}` };
  return { state: 'green', message: `workflow ${workflow} succeeded (${checkRuns.length} check-run(s), none failed)` };
}

const MAX_PAGES = 10;

/**
 * Every item of one list endpoint. One page holds at most 100, so a commit with more check-runs hid a red one past page 1.
 * Reads page by page until the items reach total_count. Fewer items than total_count (an empty page, or MAX_PAGES reached)
 * throws: the caller reports exit 2 and never counts a partial list as green. A body with no total_count counts as complete.
 */
function readAll(gh, base, key) {
  const items = [];
  let total = 0;
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const body = gh(`${base}${base.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
    const got = body[key] ?? [];
    items.push(...got);
    total = Number.isInteger(body.total_count) ? body.total_count : items.length;
    if (items.length >= total || !got.length) break;
  }
  if (items.length < total) throw new Error(`read ${items.length} of ${total} ${key}`);
  return items;
}

/** Poll until green, red or the time limit. `gh(path)` returns parsed JSON and throws when it cannot; `sleep(ms)` waits. */
export function waitForMainCi({ repo, sha, workflow = 'ccv3-checks', timeoutSec = 1200, pollSec = 20 }, { gh, sleep, now = () => Date.now() }) {
  const deadline = now() + timeoutSec * 1000;
  for (;;) {
    let facts;
    try {
      facts = {
        runs: readAll(gh, `repos/${repo}/actions/runs?head_sha=${sha}`, 'workflow_runs'),
        checkRuns: readAll(gh, `repos/${repo}/commits/${sha}/check-runs`, 'check_runs'),
      };
    } catch (err) {
      return { state: 'error', code: 2, message: `main CI: cannot read the CI of ${sha.slice(0, 7)}: ${String(err.message).split('\n')[0]}` };
    }
    const d = decideMainCi(facts, workflow);
    if (d.state === 'green') return { state: 'green', code: 0, message: `main CI: green on ${sha.slice(0, 7)} (${d.message})` };
    if (d.state === 'red') return { state: 'red', code: 1, message: `main CI: RED on ${sha.slice(0, 7)} (${d.message})` };
    if (now() + pollSec * 1000 > deadline) return { state: 'timeout', code: 3, message: `main CI: not finished on ${sha.slice(0, 7)} after ${timeoutSec} s (${d.message})` };
    sleep(pollSec * 1000);
  }
}

const realGh = (path) => {
  const r = spawnSync('gh', ['api', path], { encoding: 'utf8', timeout: 60_000, windowsHide: true });
  if (r.error || r.status !== 0) throw new Error((r.stderr || r.error?.message || `gh exit ${r.status}`).trim());
  return JSON.parse(r.stdout);
};
const realSleep = (ms) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const value = () => { i += 1; return argv[i]; };
    if (a === '--repo') o.repo = value();
    else if (a === '--sha') o.sha = value();
    else if (a === '--workflow') o.workflow = value();
    else if (a === '--timeout-sec') o.timeoutSec = Number(value());
    else if (a === '--poll-sec') o.pollSec = Number(value());
    else throw new Error(`unknown argument ${a}`);
  }
  if (!/^[\w.-]+\/[\w.-]+$/.test(o.repo ?? '')) throw new Error('--repo owner/name is required');
  if (!/^[0-9a-f]{7,40}$/i.test(o.sha ?? '')) throw new Error('--sha <commit> is required');
  for (const k of ['timeoutSec', 'pollSec']) if (o[k] !== undefined && !(o[k] > 0)) throw new Error(`--${k === 'timeoutSec' ? 'timeout-sec' : 'poll-sec'} takes a positive number`);
  return o;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  let opts;
  try { opts = parseArgs(process.argv.slice(2)); } catch (err) {
    console.error(`land-main-ci: ${err.message}\nusage: node scripts/github/land-main-ci.mjs --repo <owner/name> --sha <commit> [--workflow ccv3-checks] [--timeout-sec 1200] [--poll-sec 20]`);
    process.exit(2);
  }
  const out = waitForMainCi(opts, { gh: realGh, sleep: realSleep });
  console.log(out.message);
  process.exit(out.code);
}
