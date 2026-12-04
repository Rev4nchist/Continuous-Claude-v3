/**
 * Lane board resolver (hook copy).
 *
 * Maps a working directory to a lane board key using the project registry.
 * TWIN: scripts/coordination/lane-board.mjs holds the same logic in plain JS for
 * lane.mjs. No hook imports from scripts/, so there are two copies. The test
 * src/__tests__/lane-board-resolver.test.ts runs every case against both and fails
 * if they differ. Change one copy, change the other.
 *
 * The board key is cooperative. It picks which board a session sees. It is never
 * a security boundary: no allow or deny decision may use it.
 *
 * Rules, in order:
 *   1. Headless (CLAUDE_CODE_ENTRYPOINT starts with 'sdk', LANE_CONTEXT_HEADLESS is
 *      not '1') gives null. `opts.cli` or `opts.headlessOk` skips this rule.
 *   2. CLI only (`opts.cli`): `opts.projectFlag`, then env.LANE_PROJECT. The key must
 *      be a registered, non-inactive entry or the call throws.
 *   3. Registry: longest root that is a path-segment prefix of the realpath of cwd.
 *      The resolver never stats registry roots.
 *   4. Worktree fallback, no process spawn: read `<root>/.git/worktrees/<n>/gitdir`
 *      files (max 100 per root). A `.git` file inside the cwd is never read. No git
 *      env var is read.
 *   5. Otherwise null.
 *
 * `sessions.project`, `project_alias` and `canonicalProject` are never used.
 *
 * boardRoots(key, opts): the normalised roots of every non-inactive entry on board `key`
 * (a nested entry with `laneBoard` adds its own root to its parent board). lane.mjs uses it
 * to decide which sessions belong to a board.
 *
 * Result: { key, root, source, via }
 *   key    the board key
 *   root   the normalised registry root of the matched entry
 *   source 'flag' | 'env' | 'registry' | 'worktree-gitdir'
 *   via    the matched entry key; for 'worktree-gitdir', the gitdir file that matched
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export interface RegistryEntry {
  /** Stable entry key: the `key` field, else slugify(name). */
  key: string;
  name: string;
  /** Board this entry belongs to: the `laneBoard` field, else `key`. */
  board: string;
  status: string;
  /** The path as written in the registry. */
  path: string;
  /** The normalised path (see normalizeRoot). Empty when the path is unusable. */
  root: string;
  /** The raw `laneArtifact` string, or null. Not validated here: boardArtifact checks it. */
  artifact: string | null;
}

export interface BoardOptions {
  registryPath?: string;
  /** The local registry file (app boards outside the repo). See localRegistryFile. */
  localPath?: string;
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>;
  projectFlag?: string;
  /** Skip the headless rule (the caller has decided headless is fine). */
  headlessOk?: boolean;
  /** lane.mjs CLI: skip the headless rule and honour projectFlag / LANE_PROJECT. */
  cli?: boolean;
}

export interface BoardResult {
  key: string;
  root: string;
  source: 'flag' | 'env' | 'registry' | 'worktree-gitdir';
  via: string;
}

type Env = NonNullable<BoardOptions['env']>;

const MAX_GITDIR_FILES = 100;

/** Fold a path for comparison: forward slashes, `/c/` to `c:/`, lowercase, no trailing slash. */
export function normalizeRoot(p: string): string {
  let s = String(p ?? '').replace(/\\/g, '/');
  s = s.replace(/^\/\/[?.]\//, ''); // extended-length prefix
  s = s.toLowerCase();
  s = s.replace(/^\/([a-z])(?=\/|$)/, '$1:');
  s = s.replace(/(?<=.)\/{2,}/g, '/');
  return s.replace(/\/+$/, '');
}

const isAbsoluteNorm = (s: string): boolean => /^[a-z]:(\/|$)/.test(s) || s.startsWith('/');

const slugify = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

const isUnder = (child: string, root: string): boolean => child === root || child.startsWith(root + '/');

const registryFile = (opts: BoardOptions, env: Env): string =>
  opts.registryPath ||
  env.LANE_REGISTRY_PATH ||
  path.join(env.USERPROFILE || env.HOME || os.homedir(), '.claude', 'project-registry.json');

/**
 * The local registry: app boards (paths outside the CCv3 tree), kept outside the repo so a register never edits tracked files.
 * An explicit local path wins. With an explicit registry file (a test, a probe) there is no local file unless one is named,
 * so such a run never reads the real one. Otherwise ~/.claude/state/project-registry.local.json.
 */
const localRegistryFile = (opts: BoardOptions, env: Env): string => {
  if (opts.localPath) return opts.localPath;
  if (env.LANE_REGISTRY_LOCAL) return env.LANE_REGISTRY_LOCAL;
  if (opts.registryPath || env.LANE_REGISTRY_PATH) return '';
  return path.join(env.USERPROFILE || env.HOME || os.homedir(), '.claude', 'state', 'project-registry.local.json');
};

/** The entries of one registry file. A missing or corrupt file gives []. */
function readRegistryFile(file: string): RegistryEntry[] {
  if (!file) return [];
  let projects: unknown;
  try {
    const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    projects = (JSON.parse(text) as { projects?: unknown }).projects;
  } catch {
    return [];
  }
  if (!Array.isArray(projects)) return [];
  const out: RegistryEntry[] = [];
  for (const p of projects) {
    if (!p || typeof p !== 'object') continue;
    const e = p as Record<string, unknown>;
    const name = typeof e.name === 'string' ? e.name : '';
    const key = typeof e.key === 'string' && e.key ? e.key : slugify(name);
    if (!key) continue;
    const root = typeof e.path === 'string' ? normalizeRoot(e.path) : '';
    out.push({
      key,
      name,
      board: typeof e.laneBoard === 'string' && e.laneBoard ? e.laneBoard : key,
      status: typeof e.status === 'string' ? e.status : 'active',
      path: typeof e.path === 'string' ? e.path : '',
      root: root && isAbsoluteNorm(root) ? root : '',
      artifact: typeof e.laneArtifact === 'string' && e.laneArtifact ? e.laneArtifact : null,
    });
  }
  return out;
}

/** Keys that are in both the tracked registry (active there) and the local one. register refuses a new one. An inactive tracked entry is a tombstone, no conflict. */
export function registryConflicts(opts: BoardOptions = {}): string[] {
  const env: Env = opts.env ?? process.env;
  const tracked = new Set(readRegistryFile(registryFile(opts, env)).filter((e) => e.status.toLowerCase() !== 'inactive').map((e) => e.key));
  return [...new Set(readRegistryFile(localRegistryFile(opts, env)).map((e) => e.key).filter((k) => tracked.has(k)))];
}

/**
 * Read the registry: the tracked file, then the local file. A missing or corrupt file gives no entries.
 * A key in both is the tracked entry, unless the tracked entry is inactive (a tombstone): then the local entry replaces it.
 */
export function loadRegistry(opts: BoardOptions = {}): RegistryEntry[] {
  const env: Env = opts.env ?? process.env;
  const local = readRegistryFile(localRegistryFile(opts, env));
  const localKeys = new Set(local.map((e) => e.key));
  // An inactive tracked entry is a tombstone: a local entry of the same key replaces it, even an inactive one.
  const out = readRegistryFile(registryFile(opts, env)).filter((e) => !(localKeys.has(e.key) && e.status.toLowerCase() === 'inactive'));
  const seen = new Set(out.map((e) => e.key));
  for (const e of local) {
    if (!seen.has(e.key)) out.push(e);
  }
  return out;
}

/** Normalised roots of every non-inactive registry entry whose board is `key`. No repeats, registry order. */
export function boardRoots(key: string, opts: BoardOptions = {}): string[] {
  const env: Env = opts.env ?? process.env;
  const roots = loadRegistry({ ...opts, env })
    .filter((e) => e.status.toLowerCase() !== 'inactive' && e.board === key && e.root)
    .map((e) => e.root);
  return [...new Set(roots)];
}

/** True for a headless (SDK) session that has not opted back in. */
export function isHeadless(env: Env = process.env): boolean {
  return String(env.CLAUDE_CODE_ENTRYPOINT ?? '').startsWith('sdk') && env.LANE_CONTEXT_HEADLESS !== '1';
}

function realNorm(p: string): string {
  try {
    return normalizeRoot(fs.realpathSync.native(p));
  } catch {
    return normalizeRoot(p);
  }
}

/** Worktree dirs of one root, read from `.git/worktrees/<n>/gitdir`. No spawn. */
function worktreeDirs(entry: RegistryEntry): Array<{ dir: string; file: string }> {
  const base = path.join(entry.path, '.git', 'worktrees');
  let names: string[];
  try {
    names = fs.readdirSync(base).sort().slice(0, MAX_GITDIR_FILES);
  } catch {
    return [];
  }
  const found: Array<{ dir: string; file: string }> = [];
  for (const n of names) {
    const file = path.join(base, n, 'gitdir');
    try {
      let raw = (fs.readFileSync(file, 'utf8').split(/\r?\n/)[0] ?? '').trim();
      if (!raw) continue;
      if (!/^([a-zA-Z]:[\\/]|[\\/])/.test(raw)) raw = path.resolve(path.dirname(file), raw);
      raw = raw.replace(/\\/g, '/');
      if (!/\/\.git$/i.test(raw)) continue;
      const dir = realNorm(raw.slice(0, -5));
      if (dir && isAbsoluteNorm(dir)) found.push({ dir, file });
    } catch {
      // unreadable gitdir file: skip it
    }
  }
  return found;
}

function fromSelector(value: string, source: 'flag' | 'env', entries: RegistryEntry[]): BoardResult {
  const live = entries.filter((e) => e.status.toLowerCase() !== 'inactive');
  const hit = live.find((e) => e.key === value) ?? live.find((e) => e.board === value);
  if (!hit) {
    const keys = [...new Set(live.map((e) => e.key))];
    throw new Error(`unknown board '${value}'; registered: ${keys.length ? keys.join(', ') : '(none)'}`);
  }
  return { key: hit.board, root: hit.root, source, via: hit.key };
}

/** Resolve the board for `cwd`, or null when it has none. Throws only for an unknown --project / LANE_PROJECT. */
export function resolveBoard(cwd: string, opts: BoardOptions = {}): BoardResult | null {
  const env: Env = opts.env ?? process.env;
  if (!opts.cli && !opts.headlessOk && isHeadless(env)) return null;

  const entries = loadRegistry({ ...opts, env });
  if (opts.cli) {
    const flag = (opts.projectFlag ?? '').trim();
    if (flag) return fromSelector(flag, 'flag', entries);
    const fromEnv = String(env.LANE_PROJECT ?? '').trim();
    if (fromEnv) return fromSelector(fromEnv, 'env', entries);
  }

  const live = entries.filter((e) => e.status.toLowerCase() !== 'inactive' && e.root);
  const here = realNorm(cwd);

  let best: RegistryEntry | null = null;
  for (const e of live) {
    if (isUnder(here, e.root) && (!best || e.root.length > best.root.length)) best = e;
  }
  if (best) return { key: best.board, root: best.root, source: 'registry', via: best.key };

  let wt: { entry: RegistryEntry; dir: string; file: string } | null = null;
  for (const e of live) {
    for (const w of worktreeDirs(e)) {
      if (isUnder(here, w.dir) && (!wt || w.dir.length > wt.dir.length)) wt = { entry: e, ...w };
    }
  }
  if (wt) return { key: wt.entry.board, root: wt.entry.root, source: 'worktree-gitdir', via: wt.file };
  return null;
}

// ---------------------------------------------------------------------------------------------
// Derived helpers (PR2). Pure: no cache, no DB. Hooks, lane.mjs and render-board all read these.
// ---------------------------------------------------------------------------------------------

/** The board every lane and event belongs to until a command says otherwise. */
export const DEFAULT_BOARD = 'continuous-claude';

/** Watermark row key: the bare session id on the default board, `<id>@<board>` on any other. */
export function wmKey(sid: string, board: string): string {
  return board === DEFAULT_BOARD ? sid : `${sid}@${board}`;
}

const fwd = (p: string): string => String(p).replace(/\\/g, '/').replace(/\/+$/, '');
const userHome = (env: Env): string => fwd(env.CCV3_USER_HOME || os.homedir());

/** The primary checkout: `<CCV3_USER_HOME or home>/continuous-claude`, forward slashes, no literal `~`. */
export function primaryRepo(env: Env = process.env): string {
  return `${userHome(env)}/continuous-claude`;
}

/** The lane CLI shim that model-run text names: `<home>/.claude/scripts/lane.mjs`. */
export function laneShimPath(env: Env = process.env): string {
  return `${userHome(env)}/.claude/scripts/lane.mjs`;
}

/** The command a hint prints to run the lane CLI. */
export function laneCliCmd(env: Env = process.env): string {
  return `node ${laneShimPath(env)}`;
}

/** The command that renders one board's page. Absolute path to the primary checkout, never relative. */
export function renderBoardCmd(board: string, env: Env = process.env): string {
  return `node ${primaryRepo(env)}/scripts/coordination/render-board.mjs --project ${board}`;
}

export interface BoardArtifact {
  id: string;
  url: string;
  publishFrom: string;
}

/** The artifacts.json entry that holds the default board's phone page. */
const ARTIFACT_ID = 'agentic-os-lane-board';

const LANE_ARTIFACT_RE = /^https:\/\/claude\.ai\/artifact\/([A-Za-z0-9_-]+)$/;
const BOARD_KEY_RE = /^[a-z0-9][a-z0-9-]*$/;

/** The artifact id of a strict `https://claude.ai/artifact/<id>` url, else null. */
export function artifactIdOf(raw: string | null | undefined): string | null {
  return (typeof raw === 'string' ? LANE_ARTIFACT_RE.exec(raw)?.[1] : undefined) ?? null;
}

/**
 * The phone page of a non-default board: the `laneArtifact` of the active registry entry where
 * `board === key === <board>` and key is not the default board. A nested entry (its `laneBoard` names another
 * board) and the default board's entry are ignored. The url is rebuilt from the id, never echoed. Null when the
 * key or url is malformed, or the id is also the default board's page or another board's.
 */
function registryBoardArtifact(
  board: string,
  opts: { artifactsPath?: string; registryPath?: string },
  env: Env,
): BoardArtifact | null {
  if (!BOARD_KEY_RE.test(board)) return null;
  const owners = loadRegistry({ ...opts, env }).filter(
    (e) => e.status.toLowerCase() !== 'inactive' && e.key !== DEFAULT_BOARD && e.board === e.key && e.artifact !== null,
  );
  const mine = owners.filter((e) => e.key === board);
  const id = mine.length === 1 ? artifactIdOf(mine[0].artifact) : null;
  if (!id) return null;
  if (owners.some((e) => e !== mine[0] && artifactIdOf(e.artifact) === id)) return null;
  if (boardArtifact(DEFAULT_BOARD, { ...opts, env })?.id === id) return null;
  return { id, url: `https://claude.ai/artifact/${id}`, publishFrom: `lane-board-${board}.html` };
}

type ArtifactOpts = { env?: Env; artifactsPath?: string; registryPath?: string };

/**
 * The default board's page from `<primaryRepo>/.claude/artifacts.json`: the entry whose id is ARTIFACT_ID and whose
 * url is a strict `https://claude.ai/artifact/<id>` url. There is no fixed fallback id: a fixed id names the wrong
 * page after each switch of claude.ai account (card coord-board-id-followup, 2026-11-17). On any failure the page is
 * null and `problem` says why. Result: { page, problem }, exactly one of them not null.
 */
function readDefaultArtifact(
  opts: ArtifactOpts,
  env: Env,
): { page: BoardArtifact | null; problem: string | null } {
  const file = opts.artifactsPath || `${primaryRepo(env)}/.claude/artifacts.json`;
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
  } catch {
    return { page: null, problem: `${file} is missing or unreadable` };
  }
  let list: unknown;
  try {
    list = (JSON.parse(text) as { artifacts?: unknown }).artifacts;
  } catch {
    return { page: null, problem: `${file} is not valid JSON` };
  }
  const entry = Array.isArray(list)
    ? (list.find((a) => a && typeof a === 'object' && (a as Record<string, unknown>).id === ARTIFACT_ID) as
        | Record<string, unknown>
        | undefined)
    : undefined;
  if (!entry) return { page: null, problem: `${file} has no ${ARTIFACT_ID} entry` };
  const id = artifactIdOf(typeof entry.url === 'string' ? entry.url : null);
  if (!id) return { page: null, problem: `the ${ARTIFACT_ID} url in ${file} is not https://claude.ai/artifact/<id>` };
  const publishFrom = typeof entry.publish_from === 'string' && entry.publish_from ? entry.publish_from : 'lane-board.html';
  return { page: { id, url: `https://claude.ai/artifact/${id}`, publishFrom }, problem: null };
}

/**
 * The published artifact of a board, or null when the board has none.
 *
 * The default board (continuous-claude) is the entry whose id is ARTIFACT_ID in `<primaryRepo>/.claude/artifacts.json`;
 * its url and publish_from come from that entry. A missing file, bad JSON, no entry or a url that is not a strict
 * artifact url gives null (boardArtifactProblem says why). artifacts.json gains NO new field: the primary checkout
 * edits that file too, and a PR2 hunk made land-pr's ff-merge refuse.
 *
 * Any other board has a page only when its own project-registry entry carries `laneArtifact` (see
 * registryBoardArtifact). No field, no page (null, render-only).
 */
export function boardArtifact(board: string, opts: ArtifactOpts = {}): BoardArtifact | null {
  const env: Env = opts.env ?? process.env;
  if (board !== DEFAULT_BOARD) return registryBoardArtifact(board, opts, env);
  return readDefaultArtifact(opts, env).page;
}

/**
 * Why the default board has no page, or null. Null for every other board (no laneArtifact is not a fault) and for
 * a default board whose artifacts.json entry is good.
 */
export function boardArtifactProblem(board: string, opts: ArtifactOpts = {}): string | null {
  if (board !== DEFAULT_BOARD) return null;
  return readDefaultArtifact(opts, opts.env ?? process.env).problem;
}

/** File name stem of a pending-publish file: the watermark key, sanitised for a file name. */
export function pendingKey(sid: string, board: string): string {
  return wmKey(sid, board).replace(/[^A-Za-z0-9@_-]/g, '_');
}
