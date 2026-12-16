#!/usr/bin/env node
/**
 * update-blocklist.mjs — Auto-update malicious-packages.json from GitHub Advisory API
 *
 * Sources:
 *   A. GitHub Advisory API — type=malware, ecosystem=npm (confirmed malware)
 *   B. GitHub Advisory API — type=malware, ecosystem=pip (confirmed malware; GitHub says "pip", the list says "pypi")
 * Reviewed (vulnerability) advisories are not read: the list has no version ranges, and the guard asks OSV.dev for those.
 *
 * Usage:
 *   node scripts/update-blocklist.mjs                     # Dry run — show what would change
 *   node scripts/update-blocklist.mjs --apply             # Write changes to malicious-packages.json
 *   node scripts/update-blocklist.mjs --apply --rebuild   # Write + rebuild hooks
 *   node scripts/update-blocklist.mjs --apply --only pypi # Read and write one ecosystem (npm or pypi)
 *
 * Requires: gh CLI authenticated (gh auth status)
 */

import { readFileSync, writeFileSync } from 'fs';
import { execSync } from 'child_process';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const BLOCKLIST_PATH = resolve(__dirname, '../.claude/hooks/src/shared/malicious-packages.json');

// ---------------------------------------------------------------------------
// CLI args
// ---------------------------------------------------------------------------

const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const REBUILD = args.includes('--rebuild');
const ONLY = args.includes('--only') ? args[args.indexOf('--only') + 1] : null;
if (ONLY !== null && ONLY !== 'npm' && ONLY !== 'pypi') {
  console.error('Error: --only takes npm or pypi');
  process.exit(1);
}

// ---------------------------------------------------------------------------
// GitHub Advisory API queries
// ---------------------------------------------------------------------------

/**
 * Synchronous backoff that exists on Windows.
 *
 * This was `execSync('sleep N')`. There is no `sleep` on Windows, so the retry
 * path threw `'sleep' is not recognized as an internal or external command` --
 * FROM INSIDE THE CATCH BLOCK, so it escaped ghApiPaginated entirely and killed
 * the whole run. The retry logic did not merely fail to wait; it converted every
 * transient GitHub hiccup into a total failure of the daily security update.
 * 28 scheduled runs, 24 [ERROR]s, 0 completions.
 *
 * Atomics.wait blocks the thread with no subprocess at all, which is the point:
 * the previous implementation shelled out to sleep for three seconds of waiting.
 */
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Set when any page exhausted its retries -- see the note in main(). */
let fetchWasIncomplete = false;
/** Set when a fetch stopped at MAX_PAGES rather than at the end of the feed. */
let fetchWasCapped = false;

/**
 * Hard ceiling on pagination.
 *
 * Found by actually running it: with the Windows `sleep` bug fixed, the npm
 * malware query no longer died on the first retry -- it paginated to page
 * 11,180 (1,118,000 advisories), ran for ~2.5 HOURS, and then died with
 * "FATAL ERROR: Reached heap limit - JavaScript heap out of memory", exit 134.
 * `allResults.push(...pageData)` accumulates the entire feed in memory and the
 * feed is now far larger than this script was written for.
 *
 * Fixing the sleep therefore turned a fast wrong answer into a slow wrong
 * answer. That is worse operationally, and it is the honest result of the first
 * end-to-end run rather than something the component tests could have shown.
 *
 * 200 pages = 20,000 advisories per query. Paired with `sort=published&
 * direction=desc` below so the cap keeps the NEWEST advisories -- the ones a
 * supply-chain guard actually needs -- instead of an arbitrary slice. Hitting
 * the cap is reported and is NOT treated as a clean run.
 */
const pageCap = Number(process.env.BLOCKLIST_MAX_PAGES || 200);
const MAX_PAGES = Number.isInteger(pageCap) && pageCap > 0 ? pageCap : 200;

/** One gh call with retries. `parse` reads the trimmed output. Returns null when every try failed. */
function ghFetch(command, page, { retries, timeoutMs }, parse) {
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const result = execSync(command, {
        encoding: 'utf-8',
        maxBuffer: 50 * 1024 * 1024, // 50MB per page
        timeout: timeoutMs,
      });
      return parse(result.trim());
    } catch (err) {
      const isBuffer = err.message?.includes('ENOBUFS') || err.message?.includes('maxBuffer');
      const isTimeout = err.message?.includes('ETIMEDOUT') || err.killed;
      const reason = isBuffer ? 'BUFFER_OVERFLOW' : isTimeout ? 'TIMEOUT' : err.message?.slice(0, 80);
      console.error(`  Page ${page} attempt ${attempt}/${retries}: ${reason}`);
      if (attempt < retries) {
        sleepSync(attempt * 3000);
      }
    }
  }
  return null;
}

/** The output of `gh api -i`: status line and headers, a blank line, the JSON body. next is the Link rel="next" URL. */
function readHeadersAndBody(text) {
  const gap = /\r?\n\r?\n/.exec(text);
  if (!gap) throw new Error('gh api -i gave no header block');
  const linkLine = /^link:[^\n]*/im.exec(text.slice(0, gap.index))?.[0] ?? '';
  const next = /<([^<>]*)>\s*;\s*rel="?next"?/i.exec(linkLine);
  const rows = JSON.parse(text.slice(gap.index + gap[0].length));
  if (!Array.isArray(rows)) throw new Error('the feed page is not a list');
  return { rows, next: next ? next[1] : null };
}

/**
 * The next page to ask, built from our own endpoint plus the cursor of the link. The link goes into a shell command,
 * so its text is never used: another host, another path or an odd cursor gives null.
 */
function cursorUrl(first, link) {
  let parsed;
  try {
    parsed = new URL(link);
  } catch {
    return null;
  }
  const after = parsed.searchParams.get('after') ?? '';
  if (parsed.origin !== 'https://api.github.com' || parsed.pathname !== '/advisories') return null;
  return /^[A-Za-z0-9+/=_-]{1,512}$/.test(after) ? `${first}&after=${encodeURIComponent(after)}` : null;
}

/**
 * The advisories feed pages by an "after" cursor in the Link header and ignores page=. Read by page number, every
 * "page" is the newest one again. A cursor that repeats, or a page that fails, marks the fetch incomplete (exit 1).
 */
function ghApiByCursor(endpoint, { retries = 3, timeoutMs = 60000 } = {}) {
  const allResults = [];
  const asked = new Set();
  const first = `${endpoint}&sort=published&direction=desc`;
  let url = first;
  let page = 0;

  while (url !== null) {
    if (asked.has(url)) {
      fetchWasIncomplete = true;
      console.error(`  [CURSOR-LOOP] page ${page + 1} names a page that was already read. Stopping with ${allResults.length} results.`);
      break;
    }
    if (page >= MAX_PAGES) {
      fetchWasCapped = true;
      console.error(`\n  Reached MAX_PAGES=${MAX_PAGES} (${allResults.length} advisories). Stopping.`);
      break;
    }
    asked.add(url);
    page++;
    const fetched = ghFetch(`gh api -i "${url}"`, page, { retries, timeoutMs }, readHeadersAndBody);
    if (fetched === null) {
      fetchWasIncomplete = true;
      console.error(`  Giving up on page ${page} after ${retries} attempts. Returning ${allResults.length} results so far.`);
      break;
    }
    allResults.push(...fetched.rows);
    process.stdout.write(`  Page ${page}: +${fetched.rows.length} (total: ${allResults.length})\r`);
    url = fetched.next === null ? null : cursorUrl(first, fetched.next);
    if (fetched.next !== null && url === null) {
      fetchWasIncomplete = true;
      console.error(`  [CURSOR-BAD] page ${page} names a next page that is not a GitHub advisories cursor. Stopping with ${allResults.length} results.`);
    }
  }

  console.log(`  Fetched ${allResults.length} advisories across ${page} pages`);
  return allResults;
}

function ghApiPaginated(endpoint, { retries = 3, timeoutMs = 60000 } = {}) {
  // Fetch page-by-page to avoid ENOBUFS on large datasets (npm malware = 100+ pages)
  const allResults = [];
  let page = 1;
  const perPage = endpoint.includes('per_page=') ? '' : '&per_page=100';
  // Newest first, so MAX_PAGES truncates the OLD tail rather than an arbitrary
  // slice. A blocklist that is missing 2019 advisories is fine; one missing last
  // week's is not.
  const order = endpoint.includes('sort=') ? '' : '&sort=published&direction=desc';
  const separator = endpoint.includes('?') ? '&' : '?';

  while (true) {
    const url = `${endpoint}${perPage}${order}${separator}page=${page}`;
    const pageData = ghFetch(`gh api "${url}"`, page, { retries, timeoutMs }, (text) => (text ? JSON.parse(text) : []));

    if (pageData === null) {
      // Partial data is NOT a success. The merge below is additive, so a short
      // fetch cannot delete an existing blocklist entry -- but it can silently
      // fail to ADD one, and this is the feed for a supply-chain guard. A run
      // that fetched 4 of 100 pages must not exit 0 looking identical to a run
      // that fetched all of them.
      fetchWasIncomplete = true;
      console.error(`  Giving up on page ${page} after ${retries} attempts. Returning ${allResults.length} results so far.`);
      break;
    }

    if (!Array.isArray(pageData) || pageData.length === 0) break;

    allResults.push(...pageData);

    if (page >= MAX_PAGES) {
      fetchWasCapped = true;
      console.error(`\n  Reached MAX_PAGES=${MAX_PAGES} (${allResults.length} advisories). Stopping.`);
      console.error(`  Results are sorted newest-first, so this is the most recent ${allResults.length}.`);
      console.error(`  Raise with BLOCKLIST_MAX_PAGES if genuinely needed -- but note an`);
      console.error(`  unbounded run OOMed at page 11,180 after 2.5 hours (exit 134).`);
      break;
    }
    process.stdout.write(`  Page ${page}: +${pageData.length} (total: ${allResults.length})\r`);

    if (pageData.length < 100) break; // last page
    page++;
  }

  console.log(`  Fetched ${allResults.length} advisories across ${page} pages`);
  return allResults;
}

// ---------------------------------------------------------------------------
// Parse advisories into blocklist entries
// ---------------------------------------------------------------------------

/** GitHub's ecosystem label -> the section of the list. */
const LIST_SECTION = { npm: 'npm', pip: 'pypi' };

/** PyPI names compare after PEP 503 normalisation, as the guard does (Foo.Bar == foo_bar == foo-bar). */
function pep503(name) {
  return name.toLowerCase().replace(/[-_.]+/g, '-');
}

/** Feed text reaches the model in the guard's deny message: no control characters, and short. */
const plain = (value, max) => String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, max);
/** A range longer than this is not read as a version: it counts as a range the list cannot hold. */
const RANGE_MAX = 1000;

function parseAdvisory(advisory, ecosystem) {
  const ghsaId = plain(advisory.ghsa_id || advisory.id || 'unknown', 30);
  const summary = plain(advisory.summary, 120);
  const publishedAt = String(advisory.published_at || new Date().toISOString());
  const date = publishedAt.split('T')[0];
  const ownUrl = String(advisory.html_url ?? '').startsWith('https://github.com/advisories/');
  const htmlUrl = ownUrl ? plain(advisory.html_url, 200) : `https://github.com/advisories/${ghsaId}`;

  // Extract affected package names and versions
  const entries = [];
  // A withdrawn advisory was wrong. For PyPI it adds nothing and names a record it made earlier. npm reads as before.
  const withdrawn = ecosystem === 'pypi' && Boolean(advisory.withdrawn_at);

  const vulnerabilities = advisory.vulnerabilities || [];
  for (const vuln of vulnerabilities) {
    const pkg = vuln.package;
    if (!pkg) continue;

    // Skip packages from other ecosystems (multi-ecosystem advisories include all)
    const label = (pkg.ecosystem || '').toLowerCase();
    if (label && (LIST_SECTION[label] ?? label) !== ecosystem) continue;

    const name = pkg.name;
    if (typeof name !== 'string' || !name || name.toLowerCase() === '__proto__') {
      console.log(`  [SKIPPED-ROW] ${ecosystem} ${ghsaId}: no usable package name`);
      continue;
    }

    // Extract version range
    // The whole range is read (counsel T1: a cut version would match the wrong one). Only the log text is cut, in mergeVersioned.
    // Trim first, then cut: padding must not push a short version over the limit, or an over-long range back under it (counsel T2, 1933).
    const range = String(vuln.vulnerable_version_range ?? '').trim().slice(0, RANGE_MAX + 1);

    entries.push({
      name: ecosystem === 'pypi' ? pep503(plain(name, 214)) : plain(name, 214).toLowerCase(),
      ecosystem,
      range,
      withdrawn,
      reason: `${summary} (${ghsaId})`,
      date,
      advisory: htmlUrl,
    });
  }

  return entries;
}

// ---------------------------------------------------------------------------
// Merge into existing blocklist
// ---------------------------------------------------------------------------

/** `> 0` and `>= 0` mean every version. `= V` means that version. The list can hold nothing else. */
const WHOLE_PACKAGE = /^>=?\s*0(?:\.0)*$/;
const EXACT_VERSION = /^=\s*(\d[0-9A-Za-z.!+_-]*)$/;
/** The npm versions the install guard can match (package-install-guard.ts canonicalVersion). */
const NPM_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

const hasBlock = (record) => record.blocked_all === true || (record.blocked_versions?.length ?? 0) > 0;

/**
 * A record the merge can read: an object (not an array) whose blocked_all is true, false or absent and whose blocked_versions,
 * when present, is a list of texts.
 */
const isRecord = (record) => record !== null && typeof record === 'object' && !Array.isArray(record)
  && (record.blocked_all === undefined || typeof record.blocked_all === 'boolean')
  && (record.blocked_versions === undefined || (Array.isArray(record.blocked_versions) && record.blocked_versions.every((v) => typeof v === 'string')));

/** The version texts of a record that cannot be read as a whole. They keep blocking when the record is rebuilt (counsel T4, 1933). */
const textPins = (record) => (Array.isArray(record?.blocked_versions) ? record.blocked_versions.filter((v) => typeof v === 'string') : []);

/**
 * Put the block of one malware row (a version, or null for the whole package) on a record. Returns true when the record changed.
 * An exact version is added beside blocked_all too: the guard reads blocked_all first, so nothing weakens, and the overlay keeps the
 * version when a held whole-package block waits for review (counsel T1, 1933). blocked_all, reason, date and advisory stay as they are.
 */
function applyBlock(record, entry, version) {
  if (version === null && record.blocked_all === true) return false;
  if (version !== null && record.blocked_versions?.includes(version)) return false;
  // A record that blocked nothing described something else (an old vulnerability): take the malware text with its first block.
  if (!hasBlock(record)) Object.assign(record, { reason: entry.reason, date: entry.date, advisory: entry.advisory });
  if (version === null) record.blocked_all = true;
  else record.blocked_versions = [...(record.blocked_versions ?? []), version];
  return true;
}

/**
 * One bad version never blocks a package (npm and PyPI alike). A whole-package range blocks all versions and `= V` blocks that
 * version. A range the list cannot hold: PyPI names it in the log and stores nothing; npm (`rangeBlocksAll`) blocks the whole
 * package and logs one line. `fold` is how the ecosystem compares names. An existing block is never narrowed: a person decides that.
 */
function mergeVersioned(section, entries, fold, rangeBlocksAll) {
  // Own keys only: a package may be named "constructor".
  const keys = new Map(Object.keys(section).map((key) => [fold(key), key]));
  const added = new Set();
  const updated = new Set();
  for (const entry of entries) {
    if (entry.withdrawn) {
      const listed = keys.get(entry.name);
      // The updater never removes a block: a person decides.
      if (listed !== undefined && section[listed]?.advisory === entry.advisory) console.log(`  [WITHDRAWN-LISTED] ${entry.ecosystem} ${listed} (${entry.advisory}) is withdrawn and still listed`);
      continue;
    }
    // The whole range is parsed. It is already trimmed and holds at most RANGE_MAX + 1 characters (parseAdvisory), so a longer
    // text is still longer here. `shown` is the log text only: no control characters, and short.
    const range = entry.range;
    const shown = plain(range, 100);
    const readable = range.length <= RANGE_MAX;
    let version = readable ? EXACT_VERSION.exec(range)?.[1] ?? null : null;
    if (rangeBlocksAll && version !== null) {
      // npm: the guard strips +build metadata and matches only X.Y.Z[-pre] (package-install-guard.ts canonicalVersion). Dave, 2026-12-15 (E4).
      version = version.replace(/\+.*$/, '');
      // A version it can never match would block nothing, so it counts as a range.
      if (!NPM_VERSION.test(version)) version = null;
    }
    const held = version !== null || (readable && WHOLE_PACKAGE.test(range));
    if (!held && !rangeBlocksAll) {
      console.log(`  [SKIPPED-RANGE] ${entry.ecosystem} ${entry.name} ${shown} (${entry.advisory})`);
      continue;
    }
    const key = keys.get(entry.name);
    const record = key === undefined ? undefined : section[key];
    let changed = true;
    if (key === undefined) {
      const block = version === null ? { blocked_all: true } : { blocked_versions: [version] };
      section[entry.name] = { ...block, reason: entry.reason, date: entry.date, advisory: entry.advisory };
      keys.set(entry.name, entry.name);
      added.add(entry.name);
    } else if (!isRecord(record)) {
      // A broken record (an array, null, a blocked_versions that is not a list, a blocked_all that is not true or false) fails closed:
      // it blocks all, keeps the version texts it had, and the run goes on (counsel T3, 1933 T3 and T4).
      const kept = [...new Set([...textPins(record), ...(version === null ? [] : [version])])];
      const pins = kept.length ? { blocked_versions: kept } : {};
      section[key] = { blocked_all: true, ...pins, reason: entry.reason, date: entry.date, advisory: entry.advisory };
      updated.add(key);
      console.log(`  [MALFORMED-RECORD] ${entry.ecosystem} ${plain(key, 100)} is not a usable record: it now blocks all versions (${entry.advisory})`);
    } else {
      // An npm record that widens from named versions to every version keeps its reason and gains the advisory id (E1).
      // A record that this run made from the same advisory is not a widening (one advisory that names a version and a range makes
      // one record). A listed record is, also when its own advisory gained the range row (counsel Chair note, 1933), and so is
      // a record that another advisory made earlier in this run (counsel E1, 0751).
      const widens = rangeBlocksAll && version === null && record.blocked_all !== true && hasBlock(record) && !(added.has(key) && record.advisory === entry.advisory);
      changed = applyBlock(record, entry, version);
      if (changed && !added.has(key)) updated.add(key);
      if (changed && widens) {
        const base = typeof record.reason === 'string' ? record.reason : '';
        record.reason = `${base} [widened by ${plain(String(entry.advisory).replace(/\/+$/, '').split('/').pop(), 40)}]`.trim();
        console.log(`  [WIDENED] ${entry.ecosystem} ${plain(key, 100)} now blocks every version (${entry.advisory})`);
      }
    }
    // npm (Dave, 2026-12-15): a range the list cannot hold as versions blocks the whole package, as before. One line, when it changes the list.
    if (!held && changed) console.log(`  [RANGE-BLOCK-ALL] ${entry.ecosystem} ${entry.name} ${shown} (${entry.advisory})`);
  }
  return { newPackages: added.size, updatedPackages: updated.size };
}

/** npm names compare in lower case (the parser already lower-cases them); PyPI names after PEP 503. */
const NAME_FOLD = { npm: (name) => name.toLowerCase(), pypi: pep503 };

function mergeIntoBlocklist(blocklist, entries) {
  let newPackages = 0;
  let updatedPackages = 0;
  for (const ecosystem of ['npm', 'pypi']) {
    const own = entries.filter((e) => e.ecosystem === ecosystem);
    if (own.length === 0) continue;
    const merged = mergeVersioned((blocklist[ecosystem] ??= {}), own, NAME_FOLD[ecosystem], ecosystem === 'npm');
    newPackages += merged.newPackages;
    updatedPackages += merged.updatedPackages;
  }
  return { newPackages, updatedPackages };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  // Verify gh is available
  try {
    execSync('gh auth status', { encoding: 'utf-8', stdio: 'pipe' });
  } catch {
    console.error('Error: gh CLI not authenticated. Run: gh auth login');
    process.exit(1);
  }

  // Read existing blocklist
  let blocklist;
  try {
    blocklist = JSON.parse(readFileSync(BLOCKLIST_PATH, 'utf-8'));
  } catch {
    console.error(`Error: Could not read ${BLOCKLIST_PATH}`);
    process.exit(1);
  }

  const existingNpm = Object.keys(blocklist.npm || {}).length;
  const existingPypi = Object.keys(blocklist.pypi || {}).length;
  console.log(`Current blocklist: ${existingNpm} npm + ${existingPypi} PyPI = ${existingNpm + existingPypi} packages\n`);

  // Fetch advisories
  // npm still reads by page number, so it sees the newest page only. Card blocklist-npm-feed: PR 1 is the merge rule (now on); PR 2 moves npm to the cursor.
  const feed = (section, label, read) => (ONLY === null || ONLY === section ? read(`/advisories?type=malware&ecosystem=${label}&per_page=100`) : []);
  const npmAdvisories = feed('npm', 'npm', ghApiPaginated);
  const pypiAdvisories = feed('pypi', 'pip', ghApiByCursor);

  console.log(`  npm malware advisories found: ${npmAdvisories.length}`);
  console.log(`  PyPI malware advisories found: ${pypiAdvisories.length}\n`);

  // Parse into entries
  const npmEntries = npmAdvisories.flatMap(a => parseAdvisory(a, 'npm'));
  const pypiEntries = pypiAdvisories.flatMap(a => parseAdvisory(a, 'pypi'));
  const allEntries = [...npmEntries, ...pypiEntries];

  console.log(`  Parsed entries: ${npmEntries.length} npm + ${pypiEntries.length} PyPI = ${allEntries.length} total\n`);

  // Merge
  const { newPackages, updatedPackages } = mergeIntoBlocklist(blocklist, allEntries);

  const finalNpm = Object.keys(blocklist.npm || {}).length;
  const finalPypi = Object.keys(blocklist.pypi || {}).length;

  console.log('--- Results ---');
  console.log(`  New packages added: ${newPackages}`);
  console.log(`  Existing packages updated: ${updatedPackages}`);
  console.log(`  Final blocklist: ${finalNpm} npm + ${finalPypi} PyPI = ${finalNpm + finalPypi} packages`);

  if (newPackages === 0 && updatedPackages === 0) {
    console.log('\nBlocklist is already up to date.');
    return;
  }

  if (!APPLY) {
    console.log('\nDry run complete. Use --apply to write changes.');
    // Show what would be added
    if (newPackages > 0) {
      console.log('\nNew packages that would be added:');
      for (const entry of allEntries) {
        const section = entry.ecosystem;
        // Check if this is genuinely new (not in original blocklist)
        if (!blocklist[section]?.[entry.name]) continue; // already merged, check original
        console.log(`  ${section}/${entry.name}: ${entry.reason}`);
      }
    }
    return;
  }

  // Write updated blocklist
  writeFileSync(BLOCKLIST_PATH, JSON.stringify(blocklist, null, 2) + '\n');
  console.log(`\nWritten to ${BLOCKLIST_PATH}`);

  if (REBUILD) {
    console.log('\nRebuilding hooks...');
    try {
      execSync('npm run build', {
        cwd: resolve(__dirname, '../.claude/hooks'),
        encoding: 'utf-8',
        stdio: 'inherit',
      });
      console.log('Hooks rebuilt successfully.');
    } catch {
      console.error('Hook rebuild failed. Run manually: cd .claude/hooks && npm run build');
    }

    console.log('\nSyncing to ~/.claude/...');
    try {
      execSync('bash scripts/sync-to-active.sh', {
        cwd: resolve(__dirname, '..'),
        encoding: 'utf-8',
        stdio: 'inherit',
      });
    } catch {
      console.error('Sync failed. Run manually: bash scripts/sync-to-active.sh');
    }
  }
}

main()
  .then(() => {
    // Checked HERE, not inside main(), because main() has several early returns
    // ("already up to date", dry run) and each one would otherwise need its own
    // copy of this check -- which is how the liveness predicate ended up wrong
    // at eight sites. One exit path, one assertion.
    if (fetchWasIncomplete) {
      console.error(
        '\n[ERROR] Advisory fetch was INCOMPLETE -- at least one page exhausted its retries.\n' +
        '        Any changes fetched were merged and written (the merge is additive, so\n' +
        '        nothing was removed), but this run did NOT see the full advisory set and\n' +
        '        must not be recorded as a successful daily update. Re-run when GitHub is\n' +
        '        reachable: node scripts/update-blocklist.mjs --apply');
      process.exit(1);
    }
    if (fetchWasCapped) {
      console.error(
        `\n[WARN] Advisory fetch hit MAX_PAGES=${MAX_PAGES}. The newest advisories WERE\n` +
        '       fetched and merged; older advisories were not read. npm is read by page\n' +
        '       number, which GitHub ignores, so npm holds the newest page only (card\n' +
        '       blocklist-npm-feed). Exiting 0.');
    }
  })
  .catch(err => {
    console.error('Fatal error:', err);
    process.exit(1);
  });
