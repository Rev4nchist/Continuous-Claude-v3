// The list logic of scheduled-blocklist-update.ps1: merge, gate, overlay and PR body. PowerShell must not rewrite the
// multi-megabyte list itself (ConvertTo-Json would reformat it).
//
//   node blocklist-gate.mjs merge <worktree> <baseSha> <branchSha> <mainSha>
//   node blocklist-gate.mjs carry <worktree> <overlayPath> <mainSha>
//   node blocklist-gate.mjs check <worktree> <mainSha> <startListFile> <overlayPath> <protectedNamesFile|-> <statsFile> <guardListFile>
//   node blocklist-gate.mjs dist  <worktree>
//   node blocklist-gate.mjs body  <statsFile> <mainSha> <headSha> <outFile>
//
// Exit 0 = done. Exit 1 = the step failed; a refused list prints a [GATE] line.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const SRC = '.claude/hooks/src/shared/malicious-packages.json';
const DIST = '.claude/hooks/dist/malicious-packages.json';
const POPULAR_FILE = '.claude/hooks/src/shared/typosquat-detect.ts';
const ECOSYSTEMS = ['npm', 'pypi'];

const fail = (why) => { console.log(`[GATE] ${why}`); process.exit(1); };
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const own = (obj, key) => (Object.hasOwn(obj, key) ? obj[key] : undefined);
// Texts only: a null or a number in the list is not a version, and a repaired record may drop it (counsel T4, 1933).
const versions = (record) => (Array.isArray(record?.blocked_versions) ? record.blocked_versions.filter((v) => typeof v === 'string') : []);
const norm = (name, eco) => (eco === 'pypi' ? name.toLowerCase().replace(/[-_.]+/g, '-') : name.toLowerCase());
const added = (before, after) => versions(after).filter((v) => !versions(before).includes(v));
const raised = (before, after) => after?.blocked_all === true && before?.blocked_all !== true;

function listAt(worktree, sha) {
  const r = spawnSync('git', ['-C', worktree, 'show', `${sha}:${SRC}`], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, windowsHide: true });
  if (r.status !== 0) throw new Error(`cannot read the list at ${sha}: ${r.stderr.trim()}`);
  return JSON.parse(r.stdout);
}

/** A record that holds only these blocks, with the text of the source record. */
function only(record, all, pins) {
  const { blocked_all: _all, blocked_versions: _pins, ...text } = record;
  return { ...(all ? { blocked_all: true } : {}), ...(pins.length ? { blocked_versions: pins } : {}), ...text };
}

/** The last "[widened by <id>]" of a reason, with its space, or an empty text. The updater appends it when a record becomes blocked_all. */
function widenedSuffix(record) {
  const found = typeof record?.reason === 'string' ? record.reason.match(/ \[widened by [^\]]+\]/g) : null;
  return found ? found[found.length - 1] : '';
}

/** Set blocked_all on `now` and keep the id of the advisory that widened the record, so the review still names it. */
function raiseAll(now, record) {
  now.blocked_all = true;
  const suffix = widenedSuffix(record);
  const text = typeof now.reason === 'string' ? now.reason : '';
  if (suffix && !text.includes(suffix.trim())) now.reason = `${text}${suffix}`.trim();
}

/** main plus what the branch added since the split, so an entry or a version removed on main stays removed. */
function merge(worktree, baseSha, branchSha, mainSha) {
  const [base, branch, main] = [baseSha, branchSha, mainSha].map((sha) => listAt(worktree, sha));
  for (const eco of ECOSYSTEMS) {
    for (const [name, record] of Object.entries(branch[eco])) {
      const was = own(base[eco], name);
      const more = added(was, record);
      const all = raised(was, record);
      if (was !== undefined && !more.length && !all) continue;
      const now = own(main[eco], name);
      // defineProperty: a plain assignment drops a key named __proto__.
      if (now === undefined || !isObject(now)) {
        // main removed a record that the split had (or holds a null there): only what the branch added comes back.
        const value = was === undefined ? record : only(record, all, more);
        Object.defineProperty(main[eco], name, { value, enumerable: true, writable: true, configurable: true });
        continue;
      }
      if (all) raiseAll(now, record);
      if (more.length) now.blocked_versions = [...new Set([...versions(now), ...more])];
    }
  }
  writeFileSync(join(worktree, SRC), `${JSON.stringify(main, null, 2)}\n`);
}

/** No entry, whole-package block or listed version may disappear. */
function mustKeep(before, after, from) {
  for (const eco of ECOSYSTEMS) {
    for (const [name, record] of Object.entries(before[eco])) {
      const now = own(after[eco], name);
      if (now === undefined) fail(`${eco} ${name} was removed (compared with ${from})`);
      // A null or odd record in `before` blocks nothing, so it has nothing to lose (a repaired record, row N27).
      if (record?.blocked_all === true && now?.blocked_all !== true) fail(`${eco} ${name} lost blocked_all (compared with ${from})`);
      const lost = versions(record).filter((v) => !versions(now).includes(v));
      if (lost.length) fail(`${eco} ${name} lost version ${lost.join(', ')} (compared with ${from})`);
    }
  }
}

/** The common names, by ecosystem. An empty list would switch the rule off with no sign, so it fails the run. */
function protectedNames(worktree, file) {
  const names = { npm: [], pypi: [] };
  if (file !== '-') {
    const flat = readJson(file);
    for (const eco of ECOSYSTEMS) names[eco] = flat;
  } else {
    let text = '';
    try { text = readFileSync(join(worktree, POPULAR_FILE), 'utf8'); } catch { fail(`cannot read ${POPULAR_FILE}`); }
    for (const [, eco, body] of text.matchAll(/const POPULAR_(PYPI|NPM): string\[\] = \[([\s\S]*?)\];/g)) {
      names[eco.toLowerCase()] = [...body.matchAll(/'([^']+)'/g)].map((m) => m[1]);
    }
  }
  for (const eco of ECOSYSTEMS) if (!names[eco].length) fail(`no protected ${eco} names`);
  return { npm: new Set(names.npm.map((n) => norm(n, 'npm'))), pypi: new Set(names.pypi.map((n) => norm(n, 'pypi'))) };
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const plain = (value, max) => String(value).replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, max);
const TEXT_FIELDS = { reason: 200, date: 10, advisory: 200 };

/** A record from the old overlay, rebuilt from known fields, or null when it holds no clear block. It can reach main. */
function carried(record) {
  if (!isObject(record)) return null;
  const clean = {};
  if (record.blocked_all === true) clean.blocked_all = true;
  // A version is never cut: a shorter text matches nothing.
  const pins = Array.isArray(record.blocked_versions) ? record.blocked_versions.filter((v) => typeof v === 'string').map((v) => plain(v)) : [];
  if (pins.length) clean.blocked_versions = pins;
  if (!clean.blocked_all && !pins.length) return null;
  for (const [field, max] of Object.entries(TEXT_FIELDS)) if (typeof record[field] === 'string') clean[field] = plain(record[field], max);
  return clean;
}

/** Put one carried block on the section. Returns the key it changed, or null when the list already holds it. */
function carryOne(section, keys, eco, name, record) {
  const key = keys.get(norm(name, eco));
  if (key === undefined) {
    Object.defineProperty(section, name, { value: record, enumerable: true, writable: true, configurable: true });
    keys.set(norm(name, eco), name);
    return name;
  }
  const now = section[key];
  // A null or odd record in the list blocks nothing: the carried block replaces it (row N28).
  if (!isObject(now)) {
    Object.defineProperty(section, key, { value: record, enumerable: true, writable: true, configurable: true });
    return key;
  }
  const all = raised(now, record);
  const more = added(now, record);
  if (!all && !more.length) return null;
  if (all) raiseAll(now, record);
  if (more.length) now.blocked_versions = [...versions(now), ...more];
  return key;
}

/** Every list that main has had since the last run, so a block that landed and was then removed is not carried. */
function listsSince(worktree, fromSha, mainSha) {
  if (!/^[0-9a-f]{40}$/.test(fromSha ?? '')) return [];
  const r = spawnSync('git', ['-C', worktree, 'log', '--full-history', '--format=%H', `${fromSha}..${mainSha}`, '--', SRC], { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) { console.log(`[CARRY] cannot read what main had since ${fromSha}: carrying all`); return []; }
  return r.stdout.split('\n').filter(Boolean).map((sha) => listAt(worktree, sha));
}

/** The blocks of `record` that no list in `lists` ever held, or null. */
function unseen(lists, eco, name, record) {
  let all = record.blocked_all === true;
  let pins = versions(record);
  for (const list of lists) {
    const key = Object.keys(list[eco]).find((k) => norm(k, eco) === norm(name, eco));
    if (key === undefined) continue;
    const had = list[eco][key];
    if (had?.blocked_all === true) all = false;
    pins = pins.filter((v) => !versions(had).includes(v));
  }
  return all || pins.length ? only(record, all, pins) : null;
}

/**
 * The npm feed reads its newest page only, so an entry of a failed run may not come back from the updater. What the
 * last run left pending and the list lacks goes back into the list. A bad old overlay is named and never stops the job.
 */
function carry(worktree, overlayPath, mainSha) {
  let old;
  try {
    old = readJson(overlayPath);
    if (!isObject(old)) throw new Error('it is not an object');
  } catch (err) {
    if (err.code !== 'ENOENT') console.log(`[CARRY] the old overlay is ignored: ${plain(err.message, 200)}`);
    return;
  }
  const list = readJson(join(worktree, SRC));
  const had = listsSince(worktree, old.main, mainSha);
  let changed = 0;
  for (const eco of ECOSYSTEMS) {
    const keys = new Map(Object.keys(list[eco]).map((key) => [norm(key, eco), key]));
    const from = old.pending?.[eco];
    for (const [name, record] of Object.entries(isObject(from) ? from : {})) {
      const clean = name && name.toLowerCase() !== '__proto__' ? carried(record) : null;
      if (!clean) { console.log(`[CARRY] ${eco} ${plain(name, 100)}: skipped, no usable name or block`); continue; }
      const block = unseen(had, eco, name, clean);
      if (!block) { console.log(`[CARRY] ${eco} ${plain(name, 100)}: main had it since the last run, left out`); continue; }
      const key = carryOne(list[eco], keys, eco, name, block);
      if (key === null) continue;
      changed += 1;
      console.log(`[CARRY] ${eco} ${plain(key, 100)}: back from the last run`);
    }
  }
  if (changed) writeFileSync(join(worktree, SRC), `${JSON.stringify(list, null, 2)}\n`);
}

/** The list the guard reads. Unreadable reads as empty, so the overlay then holds the whole list. */
function guardList(file) {
  try {
    const list = readJson(file);
    if (ECOSYSTEMS.every((eco) => list[eco] && typeof list[eco] === 'object')) return list;
    throw new Error('it has no npm and pypi objects');
  } catch (err) {
    console.log(`[WARN] cannot read the guard list ${file} (${err.message}): the overlay holds the whole list`);
    return { npm: {}, pypi: {} };
  }
}

function check(worktree, mainSha, startFile, overlayPath, namesFile, statsFile, guardListFile) {
  const after = readJson(join(worktree, SRC));
  const main = listAt(worktree, mainSha);
  mustKeep(main, after, 'main');
  // The list as the updater found it: after a merge, so an entry that main removed is not counted as lost.
  mustKeep(readJson(startFile), after, 'the list before the update');
  const common = protectedNames(worktree, namesFile);
  const guard = guardList(guardListFile);
  // The guard reads npm and pypi. `pending` and `main` are for the next run's carry.
  const overlay = { npm: {}, pypi: {}, main: mainSha, pending: { npm: {}, pypi: {} } };
  const stats = { added: 0, raised: 0, removed: 0, held: [] };
  for (const eco of ECOSYSTEMS) {
    for (const [name, record] of Object.entries(after[eco])) {
      const was = own(main[eco], name);
      const more = added(was, record);
      const all = raised(was, record);
      // A common package: a block of every version that main does not have waits for review, a block of named
      // versions does not. The counts and this rule compare with main.
      const hold = all && common[eco].has(norm(name, eco));
      if (more.length || all) {
        stats[was === undefined ? 'added' : 'raised'] += 1;
        if (hold) stats.held.push(`${eco}:${name}`);
      }
      // The overlay holds what main or the guard's list lacks. A reviewed entry not yet synced is in it, and so is
      // an entry that only the guard's list holds: the next sync of main would remove it.
      const seen = own(guard[eco], name);
      // Carried later: what main lacks, also when the guard's list holds it. The carry reads main's history, so a removal there stays.
      if (all || more.length) Object.defineProperty(overlay.pending[eco], name, { value: only(record, all, more), enumerable: true });
      const fresh = [...new Set([...more, ...added(seen, record)])];
      const block = !hold && (all || raised(seen, record));
      if (!fresh.length && !block) continue;
      Object.defineProperty(overlay[eco], name, { value: only(record, block, fresh), enumerable: true });
    }
  }
  mkdirSync(dirname(overlayPath), { recursive: true });
  // The process id: a run by hand beside the scheduled run must not share the temp file.
  const temp = `${overlayPath}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(overlay)}\n`);
  renameSync(temp, overlayPath);
  writeFileSync(statsFile, JSON.stringify(stats));
  console.log(`gate PASS: added ${stats.added}, raised ${stats.raised}, removed 0, held for review ${stats.held.length}`);
}

function distMatches(worktree) {
  const [src, dist] = [SRC, DIST].map((file) => JSON.stringify(readJson(join(worktree, file))));
  if (src !== dist) fail('the dist list differs from the source list');
}

function body(statsFile, mainSha, headSha, outFile) {
  const s = readJson(statsFile);
  const counts = `added: ${s.added}\nraised: ${s.raised}\nremoved: ${s.removed}`;
  const fence = '```';
  writeFileSync(outFile, [
    'The daily blocklist job found new malicious-package entries. The guard on this machine already reads them from its local overlay.',
    '',
    `## Counts against main\n${counts}`,
    '',
    s.held.length
      ? `## Held for your review\nThese common names get a block of every version. The overlay does not hold that block until this lands:\n${s.held.map((n) => `- ${n}`).join('\n')}`
      : '## Held for your review\nNone.',
    '',
    '## Evidence',
    '',
    'Proof type: refactor',
    '',
    `BEFORE: \`node blocklist-gate.mjs check\` @ ${mainSha}\n${fence}text\nthe list on main\n${fence}`,
    '',
    `GREEN: \`node blocklist-gate.mjs check\` @ ${headSha}\n${fence}text\n${counts.replace(/\n/g, ', ')}\n${fence}`,
    '',
    'CI: not verified by the job.',
    '',
  ].join('\n'));
}

const [command, ...args] = process.argv.slice(2);
const commands = { merge, carry, check, dist: distMatches, body };
if (!Object.hasOwn(commands, command)) { console.log(`unknown command: ${command}`); process.exit(1); }
try { commands[command](...args); }
catch (err) { console.log(`[ERROR] ${err.message}`); process.exit(1); }
