// Card si-project-map: which project a piece of work belongs to, effective-dated (counsel E4).
//
// The map is the project registry. An entry may carry: repos (aliases, any case), handoffFolders, programRules (a
// lane-projects.json file, relative to the entry path), since and until (ISO with an offset; since inclusive, until exclusive).
// A program rule may carry since and until too: a rule change records its start time.
// An unknown board, repo, folder or path is 'unassigned', never the default board.
//
// Not in lane-board.mjs on purpose: that file has a TypeScript twin, and the hooks do not need this map.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { requireDep } from '../lib/resolve-deps.mjs';
import { localRegistryFile, normalizeRoot } from './lane-board.mjs';
import { compileRules, projectOf, UNASSIGNED } from './lane-dash-project.mjs';
import { mapDiffs, mirrorRegistryPath } from './registry-drift.mjs';

const OFFSET_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, ''));
const strings = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x) : []);

/** Epoch ms of a range bound, or `open` when the field is absent. A date with no offset would be read as local time: refused. */
function bound(value, open, where) {
  if (value === undefined || value === null) return open;
  if (typeof value !== 'string' || !OFFSET_DATE.test(value) || Number.isNaN(Date.parse(value))) {
    throw new Error(`${where}: '${value}' is not an ISO date with an offset`);
  }
  return Date.parse(value);
}

function rangeOf(item, where) {
  return { from: bound(item.since, -Infinity, `${where} since`), to: bound(item.until, Infinity, `${where} until`) };
}

const inRange = (r, ms) => ms >= r.from && ms < r.to;
const overlaps = (a, b) => a.from < b.to && b.from < a.to;

function entryOf(p) {
  const key = String(p.key || p.name || '').trim();
  return {
    key,
    board: typeof p.laneBoard === 'string' && p.laneBoard ? p.laneBoard : key,
    active: String(p.status ?? 'active').toLowerCase() !== 'inactive',
    root: typeof p.path === 'string' ? normalizeRoot(p.path) : '',
    repos: strings(p.repos).map((r) => r.toLowerCase()),
    handoffFolders: strings(p.handoffFolders),
    rulesFile: typeof p.programRules === 'string' && p.path ? resolve(p.path, p.programRules) : null,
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
 */
export function loadProjectMap({ registryPath, localPath, env = process.env } = {}) {
  const file = registryPath ?? mirrorRegistryPath(env);
  const tracked = readJson(file).projects;
  if (!Array.isArray(tracked)) throw new Error(`${file}: no projects array`);
  // As loadRegistry: an inactive tracked entry is a tombstone, so a local entry of the same key replaces it.
  const held = new Set(tracked.filter((p) => String(p?.status ?? '').toLowerCase() !== 'inactive').map((p) => p?.key));
  const local = localProjects(localRegistryFile({ registryPath, localPath }, env)).filter((p) => !held.has(p?.key));
  const localKeys = new Set(local.map((p) => p?.key));
  const projects = [...tracked.filter((p) => held.has(p?.key) || !localKeys.has(p?.key)), ...local];
  const entries = projects.filter((p) => p && typeof p === 'object').map(entryOf).filter((e) => e.key && e.active);
  checkEntries(entries);
  return { entries, warned: new Set() };
}

const msOf = (at) => (at === undefined ? Date.now() : bound(at, Date.now(), 'at'));

/** The program of a lane by the rules in force at `ms`. */
function programOf(lane, file, ms) {
  const raw = readJson(file);
  if (!Array.isArray(raw?.projects)) throw new Error(`${file}: no projects array`);
  const inForce = raw.projects.filter((p) => inRange(rangeOf(p ?? {}, `rule '${p?.key}'`), ms));
  return projectOf(lane, compileRules({ ...raw, projects: inForce }));
}

/**
 * The work project to stamp on a claim: the program rule match; a board with no rules gives its registry key; else unassigned.
 * Never throws: a broken rules file gives unassigned and one warning, so a claim cannot fail on it.
 */
export function workProjectOf({ lane, board, at }, map, { warn = (w) => process.stderr.write(`[work-project] warn: ${w}\n`) } = {}) {
  try {
    const ms = msOf(at);
    const entry = map.entries.find((e) => e.key === board && inRange(e, ms));
    if (!entry) return UNASSIGNED;
    return entry.rulesFile ? programOf(lane, entry.rulesFile, ms) : entry.key;
  } catch (err) {
    if (!map.warned.has(err.message)) warn(err.message);
    map.warned.add(err.message);
    return UNASSIGNED;
  }
}

/** The registry copy in this checkout. lane.mjs runs from the primary, so this is the canonical file there. */
const REPO_REGISTRY = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '.claude', 'project-registry.json');

/**
 * True when the mirror the claim reads lags the repo copy in a field that decides this board's stamp (after a merge, before the sync).
 * A stamp is never corrected later, so such a claim is stamped unassigned, not the board key.
 * With an explicit registry file (a test, a probe) there is no repo copy unless one is named.
 */
function mirrorLags(board, { registryPath, repoRegistryPath, env = process.env }) {
  const repo = repoRegistryPath ?? (registryPath || env.LANE_REGISTRY_PATH ? null : REPO_REGISTRY);
  if (!repo || !existsSync(repo)) return false;
  const decides = ['programRules', 'since', 'until'].map((field) => `${board}: ${field} `);
  return mapDiffs(repo, registryPath ?? mirrorRegistryPath(env)).some((line) => decides.some((start) => line.startsWith(start)));
}

/** The stamp lane.mjs puts on a claim. Never throws: a claim must not fail on the project map. */
export function stampForClaim(lane, board, { warn, repoRegistryPath, ...where } = {}) {
  const say = warn ?? ((w) => process.stderr.write(`[work-project] warn: ${w}\n`));
  try {
    const map = loadProjectMap(where);
    if (mirrorLags(board, { ...where, repoRegistryPath })) {
      say(`the registry mirror differs from the repo copy for '${board}'; run the sync. Stamped unassigned.`);
      return UNASSIGNED;
    }
    return workProjectOf({ lane, board }, map, { warn: say });
  } catch (err) {
    say(err.message);
    return UNASSIGNED;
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

/** The board a --repo or --board filter means: null for no filter, '' for a repo the map does not know. */
function boardFilter({ board, repo }, map, at) {
  if (repo === undefined) return board ?? null;
  const key = projectOfRepo(repo, map, at);
  return liveAt(map, at).find((e) => e.key === key)?.board ?? '';
}

/**
 * The read filter over claim events ({ lane_id, board, detail }, oldest first). The last claim of a lane counts.
 * It reads the stored stamp, never the rules, so a later rule edit changes no old answer. `unassigned` counts the lanes
 * in the board scope with no stamp or the stamp 'unassigned': any of them could belong to a work_project answer.
 */
export function filterClaims(rows, { workProject, board, repo } = {}, map = null, at = undefined) {
  const scope = repo === undefined ? board ?? null : boardFilter({ board, repo }, map, at);
  const last = new Map(rows.map((r) => [r.lane_id, r]));
  const inScope = [...last.values()].filter((r) => scope === null || r.board === scope);
  const stampOf = (r) => r.detail?.work_project ?? UNASSIGNED;
  return {
    lanes: inScope.filter((r) => workProject === undefined || stampOf(r) === workProject).map((r) => r.lane_id),
    unassigned: inScope.filter((r) => stampOf(r) === UNASSIGNED).length,
    rowsRead: rows.length,
  };
}

export const summarizeClaims = (rows, workProject) => ({ workProject, ...filterClaims(rows, { workProject }) });

/** The read verb's text. The unassigned count and the rows read print always, so an empty answer is never a silent "none". */
export const renderAnswer = ({ lanes, unassigned, rowsRead }) =>
  [`lanes: ${lanes.length ? lanes.join(', ') : 'none'}`, `unassigned: ${unassigned}`, `claim events read: ${rowsRead}`].join('\n');

const USAGE = 'usage: node work-project.mjs claims [--work-project <key>] [--board <key>] [--repo <owner/name>] [--json]';
const FILTERS = { '--work-project': 'workProject', '--board': 'board', '--repo': 'repo' };

function parseFilters(argv) {
  const out = { filters: {}, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--json') out.json = true;
    else if (FILTERS[argv[i]] && argv[i + 1]) out.filters[FILTERS[argv[i]]] = argv[(i += 1)];
    else return null;
  }
  return out;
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
