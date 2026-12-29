/**
 * land-none-core.mjs - the part of the none check that computes the band and reads Dave's pick (card coord-force-high-followups, aegis F2 on PR 673).
 *
 * land-none-check.mjs is the entry. It imports only node: built-ins, runs baseCodeProblem(), and loads this file with import() only when the band code of the
 * checkout equals the base branch tip. This file imports the band code (review-router.mjs, review-status.mjs and what they import), whose top-level code
 * runs when this file loads. So a PR that edits any of them cannot run its code before the check has refused it.
 * Docs: land-none-check.mjs (usage, exit codes), pr-review-loop.md, land section.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bandOf, changedPaths, DEFAULT_REPO, loadLive, makeGh } from './review-router.mjs';
import { appContractFromMain, pullLabelNames, requiredBots } from './review-status.mjs';

const RANK = { LOW: 0, MID: 1, ELEVATED: 2, HIGH: 3, CRITICAL: 4 };
const NEEDS_RECORD = new Set(['HIGH', 'CRITICAL']);
const PICKED_BY_DAVE = new Set(['dialog', 'composer']);
const rankOf = (band) => RANK[band] ?? -1;
const sha7 = (sha) => String(sha ?? '').slice(0, 7).toLowerCase() || 'none';
/** Two shas are the same commit when they match in lower case: a hand-typed upper-case sha must not refuse a good record. */
const sameSha = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();

const ZONE = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', timeZoneName: 'short', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
/** `2026-11-03 21:42 CST`, or null when `at` is not a date. Dave's zone is America/Chicago: CST in winter, CDT in summer. */
export function localTime(at) {
  const date = new Date(at);
  if (typeof at !== 'string' || Number.isNaN(date.getTime())) return null;
  const p = Object.fromEntries(ZONE.formatToParts(date).map((part) => [part.type, part.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute} ${p.timeZoneName}`;
}

/** Why one store record does not prove Dave's pick for this PR, head and band, or null when it does. The first failing rule wins. */
function recordProblem(v, { pr, head, band }) {
  if (v === undefined) return `no checkpoint:pr:${pr} record`;
  if (v === null || typeof v !== 'object') return `the checkpoint:pr:${pr} record is not an object`;
  if (v.pr !== pr) return `the record is for PR ${v.pr}, not #${pr}`;
  if (v.pathway !== 'none' || v.label !== 'review:none') return `the record holds ${v.pathway}/${v.label}, not none/review:none`;
  if (v.decided_by !== 'dave') return `decided_by is ${v.decided_by}, not dave`;
  if (!PICKED_BY_DAVE.has(v.via)) return `via is ${v.via ?? 'missing'}; only a pick in Dave's dialog or composer counts`;
  if (!sameSha(v.head, head)) return `the record is for head ${sha7(v.head)}, the PR head is ${sha7(head)}; a push after the pick makes it stale`;
  if (rankOf(v.band) < 0) return 'the record has no band';
  if (rankOf(band) > rankOf(v.band)) return `the band is ${band} now and was ${v.band} at the pick`;
  if (localTime(v.at) === null) return `the record's at is not a date (${JSON.stringify(v.at)})`;
  return null;
}

const skip = (reason) => ({ needed: false, ok: true, line: null, problem: null, reason });
const refuse = (problem, undetermined = false, lead = 'review:none pick is not on record') => ({ needed: true, ok: false, undetermined, line: null, problem, lead });

/** Problems from the store files that could not be read: named, so Dave knows which file broke. */
const storeProblems = (found) => [
  ...(found.files.length === 0 ? [`no plugin store file found (looked for ${found.glob})`] : []),
  ...found.bad.map((b) => `store file ${b.file} is not valid JSON (${b.error})`),
];

/** The label that asks for no bot: review:none, else a lone risk:docs (asksNoBot). */
const noBotLabelOf = (labels) => (labels.includes('review:none') ? 'review:none' : 'risk:docs');
/** READY's own reading of the labels: true when neither Greptile nor CodeRabbit is asked to review (review:none, or a lone risk:docs). */
function asksNoBot(labels) {
  const need = requiredBots(labels);
  return !need.greptile && !need.coderabbit;
}

/**
 * nonePick({ pr, head, labels, band, read, noBot, noBand }) -> { needed, ok, line, problem, undetermined?, reason? }
 *   band: the live band name (bandOf(...)?.band) or null. head: the PR head sha.
 *   read: () => { glob, files, records: [{ file, value }], bad: [{ file, error }] }. Called only when a record is needed.
 * Not needed: the labels ask for a bot review (requiredBots), or band LOW, MID or ELEVATED. "No bot" is review:none, or a lone risk:docs.
 * A null band with a no-bot label set is undetermined (fail closed).
 *   noBot: the name of an app repo whose contract says reviewers none, else null. It changes the reason text only: with no label that asks for "no bot" no record was needed before
 *   either, and an app PR with the label review:none still needs one at HIGH and CRITICAL.
 *   noBand: why no band could be computed, when the caller knows it (the first land of an app).
 */
export function nonePick({ pr, head, labels = [], band = null, read, noBot = null, noBand = null }) {
  if (!asksNoBot(labels)) return skip(noBot ? `the app rule: no bot reviews ${noBot}` : 'the labels ask for a bot review');
  if (band === null || band === undefined || rankOf(band) < 0) return refuse(noBand ? `${noBand}, so the none pick cannot be checked. Remove the label ${noBotLabelOf(labels)} and run it again: the app rule decides which bot reviews an app` : 'the review band could not be computed from the base config, so the none pick cannot be checked', true);
  if (!NEEDS_RECORD.has(band)) return skip(`band ${band} needs no record`);
  const found = read();
  // One record, one file. Two files that hold a record for the PR are ambiguous (a stale one, or a forged one): refuse and name both.
  const held = found.records.filter((r) => r.value !== undefined);
  if (held.length > 1) return refuse(`more than one store file holds checkpoint:pr:${pr} (${held.map((r) => r.file).join(', ')}); keep one`);
  const checked = found.records.map((r) => ({ ...r, problem: recordProblem(r.value, { pr, head, band }) }));
  const good = checked.find((r) => r.problem === null);
  if (good) return { needed: true, ok: true, problem: null, line: `Dave chose none at ${localTime(good.value.at)} via ${good.value.via}, head ${sha7(head)} (band ${band}, store ${good.file}${brokenNote(found)})` };
  const problems = [...storeProblems(found), ...checked.map((r) => `${r.file}: ${r.problem}`)];
  return refuse(problems.join('; '));
}

/** A store file that could not be read, next to a good record, goes on the provenance line: Dave sees it. */
const brokenNote = (found) => (found.bad.length ? `; ignored: ${found.bad.map((b) => `${b.file} is not valid JSON`).join(', ')}` : '');

// ---------- the store ----------

const STORE_NAME = /^ccv3-mods_.*\.json$/;
const defaultStoreDir = () => path.join(os.homedir(), '.claude', 'plugins', 'store');

/** The store files to read: the one named, else every ccv3-mods_*.json in the plugin store folder. */
export function storeFiles(storeArg, dir = defaultStoreDir()) {
  if (storeArg) return { glob: storeArg, files: existsSync(storeArg) ? [storeArg] : [] };
  const files = existsSync(dir) ? readdirSync(dir).filter((n) => STORE_NAME.test(n)).map((n) => path.join(dir, n)) : [];
  return { glob: path.join(dir, 'ccv3-mods_*.json'), files };
}

/** A reader for nonePick. Each file is parsed alone; a file that is not JSON goes to `bad`. */
export function makeReader(pr, storeArg, dir = defaultStoreDir()) {
  return () => {
    const { glob, files } = storeFiles(storeArg, dir);
    const records = [];
    const bad = [];
    for (const file of files) {
      try {
        records.push({ file, value: JSON.parse(readFileSync(file, 'utf8'))?.[`checkpoint:pr:${pr}`] });
      } catch (err) {
        bad.push({ file, error: String(err.message).split('\n')[0] });
      }
    }
    return { glob, files, records, bad };
  };
}

// ---------- inputs ----------

const opt = (args, k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };

const CONFIG_FILE = 'review-router.config.json';
/** True when the config never stood on the default branch of the repo: the base is that branch, and no commit of it touched the file. A config that was deleted, and a base that is another branch, are no first land. */
function neverHadConfig(gh, repo, base) {
  if (base.ref !== base.repo?.default_branch) return false;
  const commits = gh(['api', `repos/${repo}/commits?path=${CONFIG_FILE}&sha=${encodeURIComponent(base.ref)}&per_page=1`]);
  return Array.isArray(commits) && commits.length === 0;
}

/**
 * The router config of the base branch, through the contents API: a PR must not lower its own bar, and the local checkout may be on another branch.
 * Null for one case only: the first land of an app with a valid contract (neverHadConfig; card one-tap-follow-up, point 5). Then no band is known, and a pick that needs a band is
 * refused. The config of the PR head is never read in its place. Every other read error stops the check.
 */
function baseConfig(gh, repo, pull, contract) {
  let file;
  try { file = gh(['api', `repos/${repo}/contents/${CONFIG_FILE}?ref=${encodeURIComponent(pull.base.ref)}`]); } catch (err) {
    if (contract && /\bHTTP 404\b/.test(`${err?.message}\n${err?.stderr ?? ''}`) && neverHadConfig(gh, repo, pull.base)) return null;
    throw err;
  }
  return JSON.parse(Buffer.from(file.content ?? '', 'base64').toString('utf8'));
}

/** The app contract of a repo from review-router.config.json on CCv3 main, or null: the CCv3 repo and an unlisted repo have none. */
const HERE = path.dirname(fileURLToPath(import.meta.url));
const contractFromMain = (repo) => appContractFromMain(repo, HERE);

function load(args, repo, pr, { gh, contractOf = contractFromMain }) {
  const fixture = opt(args, '--fixture');
  if (fixture) return { ...JSON.parse(readFileSync(fixture, 'utf8')), contract: null };
  const contract = contractOf(repo).contract ?? null;
  const run = gh ?? makeGh();
  const { pull, files } = loadLive(run, repo, pr);
  return { pull, files, config: baseConfig(run, repo, pull, contract), contract };
}

const PLAIN_NAME = /^[A-Za-z0-9._\-/@+]{1,120}$/;
/** At most three file names, each a plain path: the author of a PR picks its file names, and a name with spaces could carry a sentence onto the screen. */
function namesOf(files) {
  const names = files.slice(0, 3).map((f) => (PLAIN_NAME.test(f) ? f : '(unusual name)'));
  return files.length > names.length ? `${names.join(', ')} and ${files.length - names.length} more` : names.join(', ');
}

/** Every file that raises the band (bandOf), each one time: the gate files of the app, and the files that are HIGH or CRITICAL by their place in any repo. */
const raisingFiles = (risk) => [...new Set([risk?.gateFiles, risk?.securityTier, risk?.forceHighFiles, risk?.trustFiles, risk?.tapFiles].flatMap((list) => list ?? []))];

/** What raised the band, for the warning. bandOf names the files, but it says of a data path (class r3) and of the label only that one of them is there (`L`). */
function causesOf(risk) {
  const files = raisingFiles(risk);
  const other = risk.L && risk.trustFiles.length === 0 ? 'a data path or the label risk:high' : null;
  if (files.length === 0) return other ? `none, but ${other}` : 'none';
  return other ? `${namesOf(files)}, and ${other}` : namesOf(files);
}

/**
 * The warning for an app PR, or null. It stops nothing: the land script prints it in red and puts it into the LANDED line, so Dave reads it.
 * It comes when the band of an app is not known, and at HIGH and CRITICAL when no bot reviews the app.
 */
function appWarning({ pr, noBot, risk, noBand }) {
  if (noBand) return `WARNING: PR #${pr}: ${noBand}.${noBot ? ` No bot reviews ${noBot}.` : ''}`;
  if (!noBot || !NEEDS_RECORD.has(risk?.band)) return null;
  return `WARNING: PR #${pr} is ${risk.band} and no bot reviews ${noBot}. Files that raise it: ${causesOf(risk)}`;
}

/** Why no band is known for an app PR, or null. `config` is null when the base branch has no config (baseConfig). The CCv3 repo has no contract and no such text. */
function noBandOf({ contract, config, risk, base, repo }) {
  if (!contract || risk?.band) return null;
  const branch = PLAIN_NAME.test(base) ? base : 'the base branch';
  return config === null ? `the risk band is not known, because ${branch} of ${repo} never had a review-router.config.json`
    : `the risk band is not known, because the review-router.config.json of ${repo} on ${branch} gives none`;
}

// ---------- main ----------

/** Prints the result and returns the exit code: 0 = ok or not needed (or --warn), 1 = refused, 2 = could not determine. */
function report(res, { pr, warn, json }) {
  if (json) console.log(JSON.stringify({ pr, warn, ...res }));
  else if (res.ok && res.needed) console.log(res.line);
  else if (res.ok) console.log(`land-none-check: PR #${pr} needs no record (${res.reason})`);
  else console.log(`${warn ? 'WARNING' : 'REFUSED'}: PR #${pr} ${res.lead ?? 'review:none pick is not on record'}: ${res.problem}`);
  if (res.ok || warn) return 0;
  return res.undetermined ? 2 : 1;
}

/**
 * The check after the base-code check passed: reads the PR (live or --fixture), checks --head, computes the band, reads the pick, prints, and returns the exit code.
 * Throws on bad input; the entry prints it as "could not determine". `io` holds fakes for the tests: { gh, contractOf }.
 */
export function runNoneCheck({ args, pr, head, warn, json, io = {} }) {
  const repo = opt(args, '--repo') ?? DEFAULT_REPO;
  const { pull, files, config, contract } = load(args, repo, pr, io);
  if (!sameSha(pull.head.sha, head)) throw new Error(`--head ${sha7(head)} is not the PR head ${sha7(pull.head.sha)}`);
  changedPaths(files, pull);
  const labels = pullLabelNames(pull);
  const risk = bandOf(files, config, { labels });
  const band = risk?.band ?? null;
  const noBot = contract?.reviewers === 'none' ? repo : null;
  const noBand = noBandOf({ contract, config, risk, base: pull.base.ref, repo });
  const code = report(nonePick({ pr, head: pull.head.sha, labels, band, read: makeReader(pr, opt(args, '--store')), noBot, noBand }), { pr, warn, json });
  const warning = code === 0 && !json ? appWarning({ pr, noBot, risk, noBand }) : null;
  if (warning) console.log(warning);
  return code;
}
