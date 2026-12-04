#!/usr/bin/env node
// land-cascade.mjs (card coord-seat-cascade). Read-only. After a land, which open branches must take main now, and how often did they in the last days.
//   affected <MERGE_SHA> [--repo dir] [--prs open-prs.json] [--waits waits.json] [--landed-lane id] [--json]
//   stats [--since 7d|36h] [--repo dir] [--ledger land-outcomes.jsonl] [--prs open-prs.json] [--json]
// It reads fork refs as they are on disk. It runs no fetch, no merge, no push and writes no file or ref. `git merge-tree --write-tree` writes loose objects to the object store, nothing else.
// Verdicts: NOW (the branch must take main: a conflict, a file overlap, or the lane waits on the landed lane), LATER (it can wait),
// NONE (the branch has the merge already), NOT-CHECKED (a read failed: never shown as LATER).
// A Land tap on record for the head holds a clean branch: a push voids the tap, so the line says "do not merge main: it voids the tap".
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const WINDOW_MIN = 30;
const MIN = 60_000;
const DAY = 24 * 60 * MIN;

/** Run git in repo. Returns { code, out }. Never throws. */
function git(repo, args) {
  try {
    const out = execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
    return { code: 0, out: out.trim() };
  } catch (e) {
    return { code: typeof e.status === 'number' ? e.status : 128, out: String(e.stdout ?? '').trim() };
  }
}
const lines = (s) => (s ? s.split(/\r?\n/).filter(Boolean) : []);

/**
 * Pure verdicts for the open branches after one merge. rows come from open-prs.json (pr, headRef, head, lastTap).
 * waits maps a headRef to the lane ids its lane waits on. Returns [{ pr, headRef, verdict, reason }].
 */
export function affectedOf({ repo, mergeSha, rows, waits = {}, landedLane = null }) {
  const first = git(repo, ['rev-parse', '--verify', '-q', `${mergeSha}^1`]);
  const rowsOut = (verdict, reason) => rows.map((r) => ({ pr: r.pr, headRef: r.headRef, verdict, reason }));
  if (first.code !== 0 || !first.out) return rowsOut('NOT-CHECKED', 'merge sha not in the repo (or not a merge)');
  const merged = lines(git(repo, ['diff', '--name-only', first.out, mergeSha]).out);
  return rows.map((r) => {
    const v = (verdict, reason) => ({ pr: r.pr, headRef: r.headRef, verdict, reason });
    if (!r.head || git(repo, ['cat-file', '-e', `${r.head}^{commit}`]).code !== 0) return v('NOT-CHECKED', 'head not in the repo');
    if (git(repo, ['merge-base', '--is-ancestor', mergeSha, r.head]).code === 0) return v('NONE', 'the branch already has the merge');
    const base = git(repo, ['merge-base', r.head, first.out]);
    if (base.code !== 0 || !base.out) return v('NOT-CHECKED', 'no merge base with the merge parent');
    const own = new Set(lines(git(repo, ['diff', '--name-only', base.out, r.head]).out));
    const overlap = merged.filter((f) => own.has(f));
    const tree = git(repo, ['merge-tree', '--write-tree', '--no-messages', r.head, mergeSha]);
    if (tree.code > 1) return v('NOT-CHECKED', 'merge-tree failed');
    if (tree.code === 1) return v('NOW', 'merge conflict with the merge (merge-tree)');
    // Only a Land tap bound to this head holds the branch. Every open PR has an Open PR tap, and an older head's tap is void already.
    if (r.lastTap?.step === 'land' && r.lastTap.headMatches === true) return v('LATER', 'do not merge main: it voids the tap');
    if (landedLane && (waits[r.headRef] ?? []).includes(landedLane)) return v('NOW', `the lane waits on ${landedLane}`);
    if (overlap.length) return v('NOW', `file overlap: ${overlap.slice(0, 3).join(', ')}${overlap.length > 3 ? ` (+${overlap.length - 3})` : ''}`);
    return v('LATER', 'no file overlap, merges clean');
  });
}

/**
 * Per land of the ledger inside [sinceMs, nowMs]: the take-main merges made in the WINDOW_MIN minutes after it. A take-main merge is a merge commit
 * made inside the window, that is not the land itself, whose parents hold the landed merge on one side only (the first parent does not).
 * A merge is counted once, though it sits in many logs (a branch that landed keeps its merge in main, and every later branch holds main).
 * It is named by the "into <branch>" end of its subject, else by its short sha. refs are scanned for merges: pass the open branches and main.
 * Returns { lands: [{ pr, mergeSha, ts, count, branches }], badLines, outsideWindow }.
 */
export function statsOf({ repo, ledgerLines, nowMs, sinceMs, branches, windowMin = WINDOW_MIN }) {
  let badLines = 0;
  let outsideWindow = 0;
  let readFailures = 0; // a git read that failed (not "no"): the counts below are then low, so the CLI says not checked
  const lands = [];
  const merges = new Map(); // sha -> { sha, at, p1, name }, every merge of every ref, read once
  for (const ref of branches) {
    const log = git(repo, ['log', '--merges', `--since=${new Date(sinceMs).toISOString()}`, '--format=%H %ct %P%x09%s', ref]);
    if (log.code !== 0) readFailures++;
    for (const l of lines(log.out)) {
      const [head, subject = ''] = l.split('\t');
      const [sha, ct, p1] = head.split(' ');
      if (merges.has(sha)) continue;
      const into = /\binto (\S+)$/.exec(subject);
      merges.set(sha, { sha, at: Number(ct) * 1000, p1, name: into ? into[1] : sha.slice(0, 8) });
    }
  }
  const seen = new Map(); // "ancestor descendant" -> bool: each pair is asked once
  const has = (ancestor, sha) => {
    const k = `${ancestor} ${sha}`;
    if (!seen.has(k)) {
      const code = git(repo, ['merge-base', '--is-ancestor', ancestor, sha]).code;
      if (code > 1) readFailures++; // 1 is "not an ancestor"; anything above is a failed read
      seen.set(k, code === 0);
    }
    return seen.get(k);
  };
  for (const line of ledgerLines) {
    if (!String(line).trim()) continue;
    let rec;
    try { rec = JSON.parse(line); } catch { badLines++; continue; }
    const ts = Date.parse(rec?.ts);
    if (!rec || !Number.isFinite(ts) || typeof rec.mergeSha !== 'string') { badLines++; continue; }
    if (ts < sinceMs || ts > nowMs) { outsideWindow++; continue; }
    const hit = [];
    for (const m of merges.values()) {
      if (m.sha === rec.mergeSha) continue; // the land itself
      if (m.at < ts || m.at > ts + windowMin * MIN) continue;
      if (!has(rec.mergeSha, m.sha)) continue;
      if (has(rec.mergeSha, m.p1)) continue;
      hit.push(m.name);
    }
    hit.sort();
    lands.push({ pr: rec.pr ?? null, mergeSha: rec.mergeSha, ts: rec.ts, count: hit.length, branches: hit });
  }
  return { lands, badLines, outsideWindow, readFailures };
}

const readJson = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
const home = (...p) => path.join(homedir(), '.claude', 'state', ...p);

function sinceOf(text, nowMs) {
  const m = /^(\d+)([dh])$/.exec(text);
  if (!m) return null;
  return nowMs - Number(m[1]) * (m[2] === 'd' ? DAY : 60 * MIN);
}

const USAGE = 'usage: land-cascade.mjs affected <MERGE_SHA> [--repo dir] [--prs file] [--waits file] [--landed-lane id] [--json] | stats [--since 7d|36h] [--repo dir] [--ledger file] [--json]';

/** CLI core: returns the exit code (0 read, 2 usage, 3 an input cannot be read). emit prints one line. */
export function run(argv, env = process.env, emit = (l) => process.stdout.write(`${l}\n`)) {
  const [cmd, ...rest] = argv;
  const opt = { repo: process.cwd(), prs: home('lane-dash', 'open-prs.json'), ledger: home('land-outcomes.jsonl'), waits: null, landedLane: null, since: '7d', json: false };
  const pos = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '--json') opt.json = true;
    else if (['--repo', '--prs', '--ledger', '--waits', '--landed-lane', '--since'].includes(a) && i + 1 < rest.length) opt[a.slice(2).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = rest[++i];
    else if (a.startsWith('--')) { emit(`unexpected argument "${a.slice(0, 20)}"\n${USAGE}`); return 2; }
    else pos.push(a);
  }
  if (cmd === 'affected') {
    if (pos.length !== 1 || !/^[0-9a-f]{7,40}$/i.test(pos[0])) { emit(USAGE); return 2; }
    const prs = readJson(opt.prs);
    if (!prs || !Array.isArray(prs.rows)) { emit(`not checked: ${opt.prs} cannot be read`); return 3; }
    let waits = {};
    if (opt.waits) {
      waits = readJson(opt.waits);
      if (!waits || typeof waits !== 'object') { emit(`not checked: ${opt.waits} cannot be read`); return 3; }
    }
    const res = affectedOf({ repo: opt.repo, mergeSha: pos[0], rows: prs.rows, waits, landedLane: opt.landedLane });
    if (opt.json) { emit(JSON.stringify({ read: prs.rows.length, mergeSha: pos[0], results: res })); return 0; }
    emit(`read: ${prs.rows.length} open PR(s) from ${opt.prs}, merge ${pos[0].slice(0, 8)}`);
    for (const r of res) emit(`PR ${r.pr} ${r.headRef}: ${r.verdict} - ${r.reason}`);
    return 0;
  }
  if (cmd === 'stats') {
    if (pos.length) { emit(USAGE); return 2; }
    const nowMs = Date.now();
    const sinceMs = sinceOf(opt.since, nowMs);
    if (sinceMs === null) { emit(`bad --since "${String(opt.since).slice(0, 20)}": use 7d or 36h\n${USAGE}`); return 2; }
    let text;
    try { text = readFileSync(opt.ledger, 'utf8'); } catch { emit(`not checked: ${opt.ledger} cannot be read`); return 3; }
    // every fork ref, main included: a branch that landed keeps its take-main merge in main, and each merge is counted once
    const refs = git(opt.repo, ['for-each-ref', '--format=%(refname)', 'refs/remotes/fork']);
    if (refs.code !== 0) { emit('not checked: the fork refs cannot be read'); return 3; }
    const branches = lines(refs.out).filter((r) => !/\/HEAD$/.test(r));
    const s = statsOf({ repo: opt.repo, ledgerLines: text.split(/\r?\n/), nowMs, sinceMs, branches });
    if (s.readFailures > 0) { emit(`not checked: ${s.readFailures} git read(s) failed, so the counts would be low`); return 3; }
    if (opt.json) { emit(JSON.stringify({ since: opt.since, branchesRead: branches.length, ...s })); return 0; }
    emit(`stats: ${s.lands.length} land(s) in the last ${opt.since}, ${branches.length} branch ref(s) read, ${s.badLines} bad ledger line(s), ${s.outsideWindow} older`);
    for (const l of s.lands) emit(`PR ${l.pr} merge ${l.mergeSha.slice(0, 8)}: ${l.count} branch(es) took main within ${WINDOW_MIN} minutes after it${l.count ? `: ${l.branches.join(', ')}` : ''}`);
    emit(`total: ${s.lands.reduce((n, l) => n + l.count, 0)} take-main merge(s) after ${s.lands.length} land(s)`);
    return 0;
  }
  emit(USAGE);
  return 2;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exit(run(process.argv.slice(2)));
