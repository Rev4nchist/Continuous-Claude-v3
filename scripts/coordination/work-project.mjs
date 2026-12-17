// Card si-project-map: which project a piece of work belongs to, effective-dated (counsel E4).
//
// The map is the project registry. An entry may carry: repos (aliases, any case), handoffFolders, programRules (a
// lane-projects.json file, relative to the entry path), since and until (ISO with an offset; since inclusive, until exclusive).
// A program rule may carry since and until too: the one rules loader (lane-dash-project.mjs) reads them.
// An unknown board, repo, folder or path is 'unassigned', never the default board. Each unassigned stamp names a reason.
//
// Not in lane-board.mjs on purpose: that file has a TypeScript twin, and the hooks do not need this map.
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { requireDep } from '../lib/resolve-deps.mjs';
import { normalizeRoot } from './lane-board.mjs';
import { compileRules, inRange, overlaps, parseBound, projectOf, rangeOf, UNASSIGNED } from './lane-dash-project.mjs';
import { mapDriftFor, mirrorRegistryPath } from './registry-drift.mjs';

const readJson = (file) => JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, ''));
const strings = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x) : []);
const isInactive = (p) => String(p?.status ?? 'active').toLowerCase() === 'inactive';

function entryOf(p, rulesRoot) {
  const key = String(p.key || p.name || '').trim();
  return {
    key,
    board: typeof p.laneBoard === 'string' && p.laneBoard ? p.laneBoard : key,
    root: typeof p.path === 'string' ? normalizeRoot(p.path) : '',
    repos: strings(p.repos).map((r) => r.toLowerCase()),
    handoffFolders: strings(p.handoffFolders),
    rulesFile: typeof p.programRules === 'string' && p.path ? resolve(rulesRoot ?? p.path, p.programRules) : null,
    ...rangeOf(p, `registry entry '${key}'`),
  };
}

/** Refuse two live ranges of one key, and one repo alias or handoff folder on two keys. */
function checkEntries(entries) {
  entries.forEach((a, i) => {
    for (const b of entries.slice(i + 1)) {
      if (!overlaps(a, b)) continue;
      if (a.key === b.key) throw new Error(`project map: the date ranges of '${a.key}' overlap`);
      for (const field of ['repos', 'handoffFolders']) {
        const shared = a[field].find((v) => b[field].includes(v));
        if (shared) throw new Error(`project map: ${field} '${shared}' is on both '${a.key}' and '${b.key}'`);
      }
    }
  });
}

/** The local registry file: the lane-board.mjs chain (kept here so lane-board.mjs and its TypeScript twin export nothing new). */
function localRegistryPath({ registryPath, localPath }, env) {
  if (localPath) return localPath;
  if (env.LANE_REGISTRY_LOCAL) return env.LANE_REGISTRY_LOCAL;
  if (registryPath || env.LANE_REGISTRY_PATH) return '';
  return join(env.USERPROFILE || env.HOME || homedir(), '.claude', 'state', 'project-registry.local.json');
}

/** The projects of the local registry (app boards, outside the repo). Absent or unreadable gives none, as lane-board.mjs does. */
function localProjects(file) {
  if (!file) return [];
  try {
    const list = readJson(file).projects;
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

/**
 * The active entries of the registry file (default: the mirror lane.mjs reads), then the local keys it does not hold.
 * With an explicit registry file there is no local file unless one is named. Throws on a map that is not usable.
 * `trackedProjects` is the one read of the tracked file: the stale-mirror check compares exactly what the map was built from.
 * `rulesRoot` (a test seam) resolves programRules against a folder in place of the entry path.
 */
export function loadProjectMap({ registryPath, localPath, rulesRoot, env = process.env } = {}) {
  const file = registryPath ?? mirrorRegistryPath(env);
  const tracked = readJson(file).projects;
  if (!Array.isArray(tracked)) throw new Error(`${file}: no projects array`);
  // As loadRegistry: an inactive tracked entry is a tombstone, so a local entry of the same key replaces it.
  const held = new Set(tracked.filter((p) => !isInactive(p)).map((p) => p?.key));
  const local = localProjects(localRegistryPath({ registryPath, localPath }, env)).filter((p) => !held.has(p?.key));
  const localKeys = new Set(local.map((p) => p?.key));
  const projects = [...tracked.filter((p) => held.has(p?.key) || !localKeys.has(p?.key)), ...local];
  // Inactive entries go first: a bad date on a dead entry must not disable the map (counsel T8).
  const entries = projects.filter((p) => p && typeof p === 'object' && !isInactive(p)).map((p) => entryOf(p, rulesRoot)).filter((e) => e.key);
  checkEntries(entries);
  return { entries, trackedProjects: tracked, warned: new Set() };
}

const msOf = (at) => (at === undefined ? Date.now() : at instanceof Date ? at.getTime() : parseBound(at, Date.now(), 'at'));

/** The project and, for unassigned, the reason. Throws on a broken rules file. */
function resolveStamp({ lane, board, at }, map) {
  const ms = msOf(at);
  const entry = map.entries.find((e) => e.key === board && inRange(e, ms));
  if (!entry) return { project: UNASSIGNED, reason: 'no-board' };
  if (!entry.rulesFile) return { project: entry.key };
  const raw = readJson(entry.rulesFile);
  if (!Array.isArray(raw?.projects)) throw new Error(`${entry.rulesFile}: no projects array`);
  const project = projectOf(lane, compileRules(raw), ms);
  return project === UNASSIGNED ? { project, reason: 'no-rule-match' } : { project };
}

/**
 * The work project to stamp on a claim: the program rule match; a board with no rules gives its registry key; else unassigned.
 * Never throws: a broken rules file gives unassigned and one warning, so a claim cannot fail on it.
 */
export function workProjectOf(args, map, { warn = (w) => process.stderr.write(`[work-project] warn: ${w}\n`) } = {}) {
  try {
    return resolveStamp(args, map).project;
  } catch (err) {
    if (!map.warned.has(err.message)) warn(err.message);
    map.warned.add(err.message);
    return UNASSIGNED;
  }
}

/** The registry copy in this checkout. lane.mjs runs from the primary, so this is the canonical file there. */
const REPO_REGISTRY = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '.claude', 'project-registry.json');

/** The repo copy a mirror is compared with: a named file, LANE_REGISTRY_REPO (a probe seam), else this checkout's. None with an explicit registry. */
function repoRegistryFor({ registryPath, repoRegistryPath, env }) {
  return repoRegistryPath ?? env.LANE_REGISTRY_REPO ?? (registryPath || env.LANE_REGISTRY_PATH ? null : REPO_REGISTRY);
}

const stampOf = (project, reason) => (reason ? { work_project: project, work_project_reason: reason } : { work_project: project });

/**
 * The stamp lane.mjs puts on a claim: { work_project, work_project_reason? }. Never throws: a claim must not fail on the project map.
 * `at` is the claim time from the database. A mirror that lags the repo copy for the board stamps unassigned, because a stamp is never
 * corrected later. The lag check reads the same snapshot the map was built from, so a sync between two reads cannot slip through.
 */
export function stampForClaim(lane, board, { warn, repoRegistryPath, at, env = process.env, ...where } = {}) {
  const say = warn ?? ((w) => process.stderr.write(`[work-project] warn: ${w}\n`));
  try {
    const map = loadProjectMap({ ...where, env });
    const repoFile = repoRegistryFor({ registryPath: where.registryPath, repoRegistryPath, env });
    if (repoFile && existsSync(repoFile) && mapDriftFor(board, readJson(repoFile).projects ?? [], map.trackedProjects).length > 0) {
      say(`the registry mirror differs from the repo copy for '${board}'; run the sync. Stamped unassigned.`);
      return stampOf(UNASSIGNED, 'mirror-lag');
    }
    try {
      const { project, reason } = resolveStamp({ lane, board, at }, map);
      return stampOf(project, reason);
    } catch (err) {
      say(err.message);
      return stampOf(UNASSIGNED, 'rules-error');
    }
  } catch (err) {
    say(err.message);
    return stampOf(UNASSIGNED, 'map-error');
  }
}

const liveAt = (map, at) => {
  const ms = msOf(at);
  return map.entries.filter((e) => inRange(e, ms));
};

export function projectOfRepo(repo, map, at) {
  const want = String(repo ?? '').toLowerCase();
  return liveAt(map, at).find((e) => e.repos.includes(want))?.key ?? UNASSIGNED;
}

/** The longest root that holds the path wins. A removed worktree is still under its primary root. */
export function projectOfPath(path, map, at) {
  const here = normalizeRoot(path);
  const under = liveAt(map, at).filter((e) => e.root && (here === e.root || here.startsWith(`${e.root}/`)));
  return under.sort((a, b) => b.root.length - a.root.length)[0]?.key ?? UNASSIGNED;
}

/** The board a --repo filter means: '' for a repo the map does not know. */
function boardOfRepo(repo, map, at) {
  const key = projectOfRepo(repo, map, at);
  return liveAt(map, at).find((e) => e.key === key)?.board ?? '';
}

/**
 * The read filter over claim events ({ lane_id, board, detail }, oldest first). One row per lane and fence: a re-claim keeps the
 * stamp of its own fence, and a late event of a lower fence never replaces a higher one (counsel T9, E3).
 * It reads the stored stamp, never the rules, so a later rule edit changes no old answer. `unassigned` counts the rows in the
 * board scope with no stamp or the stamp 'unassigned': any of them could belong to a work_project answer.
 */
export function filterClaims(rows, { workProject, board, repo } = {}, map = null, at = undefined) {
  if (board !== undefined && repo !== undefined) throw new Error('--board and --repo cannot be combined');
  const scope = repo === undefined ? board ?? null : boardOfRepo(repo, map, at);
  const byFence = new Map(rows.map((r) => [`${r.lane_id}#${Number(r.detail?.fence ?? -1)}`, r]));
  const inScope = [...byFence.values()].filter((r) => scope === null || r.board === scope);
  const stampOfRow = (r) => r.detail?.work_project ?? UNASSIGNED;
  const lanes = inScope.filter((r) => workProject === undefined || stampOfRow(r) === workProject).map((r) => r.lane_id);
  return {
    lanes: [...new Set(lanes)],
    unassigned: inScope.filter((r) => stampOfRow(r) === UNASSIGNED).length,
    rowsRead: rows.length,
  };
}

export const summarizeClaims = (rows, workProject) => ({ workProject, ...filterClaims(rows, { workProject }) });

/** The read verb's text. The unassigned count and the rows read print always, so an empty answer is never a silent "none". */
export const renderAnswer = ({ lanes, unassigned, rowsRead }) =>
  [`lanes: ${lanes.length ? lanes.join(', ') : 'none'}`, `unassigned: ${unassigned}`, `claim events read: ${rowsRead}`].join('\n');

const USAGE = 'usage: node work-project.mjs claims [--work-project <key>] [--board <key> | --repo <owner/name>] [--json]';
const FILTERS = { '--work-project': 'workProject', '--board': 'board', '--repo': 'repo' };

function parseFilters(argv) {
  const out = { filters: {}, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--json') out.json = true;
    else if (FILTERS[argv[i]] && argv[i + 1]) out.filters[FILTERS[argv[i]]] = argv[(i += 1)];
    else return null;
  }
  return out.filters.board !== undefined && out.filters.repo !== undefined ? null : out;
}

/** Every claim event, oldest first. The database URL chain is lane.mjs's. */
async function claimRows(env = process.env) {
  const { Client } = requireDep('pg', { from: import.meta.url });
  const connectionString = env.CONTINUOUS_CLAUDE_DB_URL || env.DATABASE_URL || env.OPC_POSTGRES_URL
    || 'postgresql://claude:claude_dev@localhost:5432/continuous_claude';
  const db = new Client({ connectionString });
  await db.connect();
  try {
    return (await db.query("SELECT lane_id, project_key AS board, detail FROM agentic_os.lane_event WHERE kind = 'claimed' ORDER BY id")).rows;
  } finally {
    await db.end();
  }
}

async function main(argv) {
  const parsed = argv[0] === 'claims' ? parseFilters(argv.slice(1)) : null;
  if (!parsed) { console.error(USAGE); return 2; }
  const answer = filterClaims(await claimRows(), parsed.filters, parsed.filters.repo === undefined ? null : loadProjectMap());
  console.log(parsed.json ? JSON.stringify(answer) : renderAnswer(answer));
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (err) => { console.error(`work-project: ${err.message}`); process.exitCode = 1; });
}
