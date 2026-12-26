#!/usr/bin/env node
/**
 * migration-gate.mjs - the land step refuses to merge a PR whose migrations the database has not applied.
 *
 * Why: code that needs a column ships with the migration that adds it. If the merge comes first, every session that syncs
 * main runs code against a database without the column. The order is: apply the migration, then merge (Dave: strict, apply-first).
 *
 * Usage: node scripts/github/migration-gate.mjs <head-sha-or-ref> --remote <name> [--repo-path <dir>] [--base main] [--fixture <file>]
 *   --remote     the remote of --repo-path whose url names the repo. It picks the rule below. A missing head is fetched from it once.
 *   --repo-path  the git checkout that holds the PR head (default: the repo that holds this script). A worktree shares the object store.
 *   --base       the branch the PR merges into (default main). The changes are those since the merge base.
 *   --fixture    { newMigrations: [...], journalCount, dbCount, dbError }: no git and no database (tests).
 *
 * The rule (card factory-migration-gate). A remote url that names the CCv3 repo, or no readable url in this script's own clone, takes
 * the CCv3 rule. Any other repo takes the app rule. No readable url in another clone is refused.
 *
 * CCv3 rule: drizzle runs what the journal of apps/agentic-os/drizzle lists, so the new migrations are the journal entries
 * the merge base does not have. Database: CONTINUOUS_CLAUDE_DB_URL, then DATABASE_URL, then
 * OPC_POSTGRES_URL, then the live default (same chain as lane.mjs). It reads agentic_os.__migrations (the drizzle table): each
 * new migration needs the row drizzle writes for it (the sha256 of the file text and the journal `when`). An entry of the merge
 * base may not be changed or dropped, and its file may not be changed or deleted.
 *
 * App rule: every .sql file the PR adds, changes or deletes, anywhere. The repo's contract (appRepos on CCv3 main) says where migrations live.
 * A delete outside the folder (or under "none") passes. Refused: no contract; SQL under "none"; SQL outside the folder; a changed or deleted migration; the variable named by db_url_env not set;
 * a database that has fewer rows in applied_table than the folder has .sql files at the head. An app never reads a harness database url.
 * Both rules read the database in one READ ONLY transaction and write nothing.
 *
 * Exit: 0 = no migration to check, or the database has them all. 1 = refused. A PR with no new SQL never needs a database.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { requireDep } from '../lib/resolve-deps.mjs';
import { ownerRepo } from './lib/merge-base.mjs';
import { PROOF_REPOS, appContractFromMain } from './review-status.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..');
const DRIZZLE_REL = 'apps/agentic-os/drizzle';
const JOURNAL_REL = `${DRIZZLE_REL}/meta/_journal.json`;
const CCV3_TABLE = 'agentic_os.__migrations';
const TABLE_NAME = /^[a-z_]\w*(\.[a-z_]\w*)?$/;

/** The decision of the CCv3 rule, without any I/O. `newMigrations` are the tags the PR adds, `unapplied` those with no row of their own. */
export function decide({ newMigrations, journalCount, dbCount, dbError, changedOld = [], unapplied = [] }) {
  if (changedOld.length) return { ok: false, message: `migration gate: refusing. The PR changes or deletes a migration that exists (${changedOld.join(', ')}): add a new file instead.` };
  if (!newMigrations.length) return { ok: true, message: 'migration gate: the PR adds no migration; nothing to check' };
  const tags = newMigrations.join(', ');
  if (dbError) return { ok: false, message: `migration gate: cannot verify migrations; refusing. The PR adds ${tags} and the database could not be read (${dbError}).` };
  if (dbCount < journalCount) {
    return {
      ok: false,
      message: `migration gate: the database is behind. It has ${dbCount} migration(s) applied, the PR head's journal lists ${journalCount} (new: ${tags}). ` +
        'Apply the migration first (drizzle-kit migrate, after reading the SQL), then land the PR.',
    };
  }
  if (unapplied.length) {
    return {
      ok: false,
      message: `migration gate: not applied: ${unapplied.join(', ')}. The database has no row with the text and the journal time of this file. ` +
        'Apply the migration first (drizzle-kit migrate, after reading the SQL), then land the PR.',
    };
  }
  return { ok: true, message: `migration gate: the database has ${dbCount} migration(s), the PR head's journal lists ${journalCount}; ${tags} is applied` };
}

/** One read of a migrations table in a READ ONLY transaction. Throws a short message when it cannot be read (a missing pg is the one ENV: message). */
async function readTable(url, table, columns) {
  // The name goes into the SQL as an identifier, so only a plain schema.table passes.
  if (!TABLE_NAME.test(table)) throw new Error(`'${table}' is not a table name`);
  // Loaded here, not at the top: a PR with no migration never needs pg or the database. The resolver finds pg in this
  // checkout or the primary one (scripts/lib/resolve-deps.mjs).
  const { Client } = requireDep('pg', { repoRoot: REPO });
  const c = new Client({ connectionString: url, connectionTimeoutMillis: 4000, query_timeout: 8000 });
  try {
    await c.connect();
    await c.query('BEGIN READ ONLY');
    if (!(await c.query('SELECT to_regclass($1) AS t', [table])).rows[0].t) throw new Error(`${table} does not exist`);
    const { rows } = await c.query(`SELECT ${columns} FROM ${table}`);
    await c.query('ROLLBACK');
    return rows;
  } finally { await c.end().catch(() => {}); }
}

/** The row count of a migrations table. */
export const countAppliedMigrations = async (url, table = CCV3_TABLE) => Number((await readTable(url, table, 'count(*) AS n'))[0].n);

/**
 * The numbered .sql files among `names` (repo paths): case-blind, like the Windows checkout (aegis F3 on PR 673: `apps/agentic-os/DRIZZLE/0009_x.SQL` is a migration too).
 * Only a file directly in the drizzle folder counts, not one in a sub folder.
 */
export const addedMigrationFiles = (names) => names.filter((f) => new RegExp(`^${DRIZZLE_REL}/\\d{4}_[^/]+\\.sql$`, 'i').test(f));

const git = (repoPath, args) => execFileSync('git', ['-C', repoPath, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
const tryGit = (repoPath, args) => { try { return git(repoPath, args).trim(); } catch { return null; } };

/** Throws a short message when the head is not in the checkout and one fetch does not bring it. */
function ensureHead({ head, repoPath, remote }) {
  const has = () => tryGit(repoPath, ['rev-parse', '--verify', `${head}^{commit}`]) !== null;
  if (has()) return;
  if (remote) tryGit(repoPath, ['fetch', '-q', remote, head]);
  if (!has()) throw new Error(`head ${head} is not in ${repoPath}${remote ? ` and could not be fetched from ${remote}` : ''}; fetch it and run again`);
}

/**
 * The hashes drizzle can have stored for a file text. It hashes the file as it is on disk, and a Windows checkout may hold
 * CRLF where git holds LF, so both forms count.
 */
function hashesOf(text) {
  const lf = text.replace(/\r\n/g, '\n');
  // The text as git holds it counts too: a file with both line endings is checked out unchanged.
  return [...new Set([text, lf, lf.replace(/\n/g, '\r\n')])].map((t) => createHash('sha256').update(t).digest('hex'));
}

const journalAt = (repoPath, ref) => {
  try {
    const { entries } = JSON.parse(git(repoPath, ['show', `${ref}:${JOURNAL_REL}`]));
    return Array.isArray(entries) && entries.every((e) => typeof e?.tag === 'string') ? entries : null;
  } catch { return null; }
};

/** A journal tag becomes a file name, so only the form drizzle-kit writes passes. */
const PLAIN_TAG = /^\d{4}_[\w-]+$/;

/** The merge base with the remote's base when the clone has it: a local main that already holds the PR's commits would hide them. */
function mergeBaseOf({ head, repoPath, base, remote }) {
  const tracking = `refs/remotes/${remote}/${base}`;
  const from = remote && tryGit(repoPath, ['rev-parse', '--verify', '--quiet', tracking]) ? tracking : base;
  return git(repoPath, ['merge-base', from, head]).trim();
}

/** The .sql files (paths) and journal entries of the merge base that the PR changes or drops. */
function changedOldMigrations({ head, repoPath, mergeBase, before, after }) {
  const listed = new Set(before.map((e) => e.tag.toLowerCase()));
  const parts = git(repoPath, ['diff', '--no-renames', '--name-status', '-z', mergeBase, head, '--', `:(icase)${DRIZZLE_REL}`]).split('\0');
  const touched = [];
  // An added file counts too: beside a listed one it differs only in case, and a Windows checkout takes either text.
  for (let i = 0; i + 1 < parts.length; i += 2) touched.push(parts[i + 1]);
  const files = addedMigrationFiles(touched).map((f) => f.slice(DRIZZLE_REL.length + 1)).filter((name) => listed.has(name.slice(0, -4).toLowerCase()));
  const same = (a, b) => a.tag === b.tag && a.when === b.when && a.idx === b.idx && a.breakpoints === b.breakpoints;
  const entries = before.filter((e) => !after.some((n) => same(e, n))).map((e) => `journal entry ${e.tag}`);
  return [...files, ...entries];
}

/** { newMigrations, journalCount, changedOld, files } for the PR head, from git only. Throws a short message when it cannot be sure. */
export function readPrFacts({ head, repoPath, base = 'main', remote }) {
  ensureHead({ head, repoPath, remote });
  const mergeBase = mergeBaseOf({ head, repoPath, base, remote });
  // --no-renames: a deleted migration plus a similar new one is a rename to git, and --diff-filter=A would drop the new file.
  // :(icase): git matches the folder case-blind too, so an upper-case folder name is read
  const added = addedMigrationFiles(git(repoPath, ['diff', '--no-renames', '--name-only', '--diff-filter=A', mergeBase, head, '--', `:(icase)${DRIZZLE_REL}`]).split(/\r?\n/));
  const before = journalAt(repoPath, mergeBase) ?? [];
  const after = journalAt(repoPath, head);
  // Fail closed: with no readable journal at the head, a new .sql file or a lost journal cannot be judged.
  if (!after && (added.length || before.length)) {
    throw new Error(`the journal at the head (${JOURNAL_REL}) cannot be read${added.length ? ` and the PR adds ${added.map((f) => f.split('/').pop()).join(', ')}` : ''}`);
  }
  const entries = after ?? [];
  // drizzle runs each entry with a later `when`, so a name listed twice runs its file again.
  const listedTags = entries.map((e) => e.tag.toLowerCase());
  const twice = entries.find((e, i) => listedTags.indexOf(e.tag.toLowerCase()) !== i);
  if (twice) throw new Error(`the journal lists ${twice.tag} twice`);
  const known = new Set(before.map((e) => e.tag));
  // The whole tree: git ls-tree matches a path case-sensitively, and the folder of a PR may differ in case.
  const atHead = entries.length ? git(repoPath, ['ls-tree', '-r', '-z', '--name-only', head]).split('\0') : [];
  const files = entries.filter((e) => !known.has(e.tag)).map((entry) => {
    if (!PLAIN_TAG.test(entry.tag)) throw new Error(`the journal lists '${entry.tag}', which is not a migration name`);
    const wanted = `${DRIZZLE_REL}/${entry.tag}.sql`.toLowerCase();
    const found = atHead.filter((f) => f.toLowerCase() === wanted);
    if (found.length !== 1) throw new Error(`the journal lists ${entry.tag} and the head has ${found.length} files named ${entry.tag}.sql`);
    const [file] = found;
    return { tag: entry.tag, when: entry.when, hashes: hashesOf(git(repoPath, ['show', `${head}:${file}`])) };
  });
  const changedOld = changedOldMigrations({ head, repoPath, mergeBase, before, after: entries });
  return { newMigrations: files.map((f) => f.tag), journalCount: entries.length, changedOld, files };
}

const commonDir = (dir) => {
  const found = tryGit(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (!found) return null;
  return process.platform === 'win32' ? resolve(found).toLowerCase() : resolve(found);
};

/**
 * Which rule a checkout takes: { app: null } for the CCv3 rule, { app: 'owner/name' } for the app rule. The url is the raw configured
 * one, as the land step reads it. Throws when it names no repo and the checkout is not this script's own clone.
 */
export function repoRuleOf(repoPath, remote) {
  const parsed = remote ? ownerRepo(tryGit(repoPath, ['config', '--get', `remote.${remote}.url`]) ?? '') : null;
  if (parsed) {
    const name = parsed.join('/');
    return { app: PROOF_REPOS.has(name.toLowerCase()) ? null : name };
  }
  const own = commonDir(HERE);
  if (own && commonDir(repoPath) === own) return { app: null };
  throw new Error(`cannot tell which repo ${repoPath} is: pass --remote <name> with a github.com url`);
}

/** The .sql files the PR adds, changes or deletes since the merge base: [{ status, file }]. A rename is a delete and an add. */
function changedSql({ head, repoPath, base, remote }) {
  ensureHead({ head, repoPath, remote });
  const mergeBase = mergeBaseOf({ head, repoPath, base, remote });
  // -z: without it git quotes a non-ASCII name, and the quoted name does not end in .sql.
  const parts = git(repoPath, ['diff', '--no-renames', '--name-status', '-z', mergeBase, head]).split('\0');
  const changes = [];
  for (let i = 0; i + 1 < parts.length; i += 2) changes.push({ status: parts[i], file: parts[i + 1] });
  return changes.filter((c) => /\.sql$/i.test(c.file));
}

const inFolder = (file, dir) => file.toLowerCase().startsWith(`${dir.toLowerCase()}/`);
const filesInFolderAt = (repoPath, head, dir) => git(repoPath, ['ls-tree', '-r', '-z', '--name-only', head])
  .split('\0').filter((f) => /\.sql$/i.test(f) && inFolder(f, dir));

/** The verdict of the app rule. `io` holds the contract read, the environment and the table count (tests inject them). */
export async function checkAppMigrations({ head, repoPath, base = 'main', remote, repo }, io = {}) {
  const { readContract = (name) => appContractFromMain(name, HERE), env = process.env, countRows = countAppliedMigrations } = io;
  const changes = changedSql({ head, repoPath, base, remote });
  if (!changes.length) return { ok: true, message: `migration gate: ${repo}: 0 SQL file(s) added, changed or deleted; nothing to check` };
  const seen = `${changes.length} SQL file(s) checked: ${changes.map((c) => c.file).join(', ')}`;
  const refuse = (why) => ({ ok: false, message: `migration gate: refusing ${repo}. ${why}. ${seen}` });
  const { contract, problem } = readContract(repo);
  if (!contract) return refuse(`No app contract (${problem})`);
  const rule = contract.migrations;
  const dir = rule === 'none' ? null : rule.dir;
  // A delete outside the migration folder changes nothing the contract names. Inside it, a delete would lower the count the check compares.
  const judged = changes.filter((c) => c.status !== 'D' || (dir !== null && inFolder(c.file, dir)));
  if (!judged.length) return { ok: true, message: `migration gate: ${repo}: only deletes outside a migration folder; ${seen}` };
  if (dir === null) return refuse('Its contract says migrations "none": name the folder and DB rule in appRepos on CCv3 main (Dave\'s tap)');
  const outside = judged.filter((c) => !inFolder(c.file, rule.dir));
  if (outside.length) return refuse(`SQL outside ${rule.dir}, the folder the contract names: ${outside.map((c) => c.file).join(', ')}`);
  const edited = judged.filter((c) => c.status !== 'A');
  if (edited.length) return refuse(`The PR changes a migration that exists, or deletes one (${edited.map((c) => c.file).join(', ')}): add a new file instead`);
  if (!TABLE_NAME.test(rule.applied_table)) return refuse(`applied_table '${rule.applied_table}' is not a table name`);
  const url = env[rule.db_url_env];
  if (!url) return refuse(`${rule.db_url_env} is not set, so the app database cannot be read`);
  const listed = filesInFolderAt(repoPath, head, rule.dir).length;
  let applied;
  try { applied = await countRows(url, rule.applied_table); } catch (e) { return refuse(`Cannot verify migrations (${String(e.message).split('\n')[0]})`); }
  if (applied < listed) return refuse(`The database is behind: it has ${applied} row(s) in ${rule.applied_table}, ${rule.dir} lists ${listed}. Apply the migration first`);
  return { ok: true, message: `migration gate: ${repo}: the database has ${applied} row(s), ${rule.dir} lists ${listed}; ${seen}` };
}

const dbUrl = () => process.env.CONTINUOUS_CLAUDE_DB_URL || process.env.DATABASE_URL || process.env.OPC_POSTGRES_URL
  || 'postgresql://claude:claude_dev@localhost:5432/continuous_claude';

/** The verdict for a real head: pick the rule, then run it. */
async function checkHead({ head, repoPath, base, remote }) {
  const { app } = repoRuleOf(repoPath, remote);
  if (app) return checkAppMigrations({ head, repoPath, base, remote, repo: app });
  const { files, ...facts } = readPrFacts({ head, repoPath, base, remote });
  // The database is read only when the PR adds a migration: a docs PR must not depend on it being up.
  if (facts.newMigrations.length && !facts.changedOld.length) {
    try {
      const rows = await readTable(dbUrl(), CCV3_TABLE, 'hash, created_at');
      facts.dbCount = rows.length;
      // A journal entry with no `when` matches no row, so it is refused.
      facts.unapplied = files.filter((f) => !rows.some((r) => f.hashes.includes(r.hash) && Number(r.created_at) === f.when)).map((f) => f.tag);
    } catch (e) { facts.dbError = String(e.message).split('\n')[0]; }
  }
  return decide({ dbCount: 0, ...facts });
}

async function main(argv) {
  const opt = (name, dflt) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : dflt; };
  const fixtureFile = opt('--fixture');
  const head = argv.filter((a, i) => !a.startsWith('--') && !(i > 0 && argv[i - 1].startsWith('--')))[0];
  let verdict;
  if (fixtureFile) {
    verdict = decide({ newMigrations: [], dbCount: 0, journalCount: 0, ...JSON.parse(readFileSync(fixtureFile, 'utf8')) });
  } else {
    if (!head) { console.error('usage: migration-gate.mjs <head-sha> --remote <name> [--repo-path <dir>] [--base main]'); return 2; }
    try {
      verdict = await checkHead({ head, repoPath: resolve(opt('--repo-path', REPO)), base: opt('--base', 'main'), remote: opt('--remote') });
    } catch (e) {
      verdict = { ok: false, message: `migration gate: refusing. ${String(e.message).trim().split('\n')[0]}` };
    }
  }
  console.log(verdict.message);
  return verdict.ok ? 0 : 1;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (e) => { console.error(e.message); process.exit(2); });
}
