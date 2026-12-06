#!/usr/bin/env node
/**
 * opc-pytest-ratchet.mjs: the CI gate for the opc pytest suite (card ci-opc-pytest).
 *
 * The opc suite has known failures. They sit in a baseline file (opc-pytest-baseline.json): each entry is a test id
 * and the reason it fails. This gate reads the pytest junit report and fails on a failing test that is NOT in the
 * baseline. A baseline test that now passes (FIXED), or that did not run (GONE: missing or skipped), also fails the gate
 * until the author removes it from the baseline in the same pull request: an id left there would let the test break
 * again unseen. The baseline may only shrink: with --prev (the copy on the base branch) an id that is new to the
 * baseline fails, and a lower minExecuted fails (the floor may only rise).
 * The baseline holds minExecuted, the fewest tests that must run (skipped ones do not count): a truncated or
 * mass-skipped run fails.
 *
 * Usage: node scripts/ratchets/opc-pytest-ratchet.mjs --report <junit.xml> --baseline <baseline.json> [--prev <base-baseline.json>]
 *        node scripts/ratchets/opc-pytest-ratchet.mjs --report <junit.xml> --record <out.json>
 * Exit 0: no new failure, nothing fixed or gone, the floor met. Exit 1: a new failure, a FIXED or GONE id, a run under the
 * floor, a bad baseline, a bad or empty report, or a baseline that grew.
 *
 * A report with no test cases is "not checked" (exit 1): a gate that passes on nothing is a vacuous gate.
 * A test id is classname::name, as pytest writes it. A collection error is a failure of its own id.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const ENTITIES = { lt: '<', gt: '>', quot: '"', apos: "'" };
/** Decode the XML entities of an attribute. &amp; goes last: "&amp;lt;" must read as "&lt;", not "<". */
export function decodeEntities(s) {
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&(lt|gt|quot|apos);/g, (_, n) => ENTITIES[n])
    .replace(/&amp;/g, '&');
}

/** Every test case of a junit report: { id, bad, skipped }. bad is true for a <failure> or <error> child, skipped for a <skipped> child. */
export function parseJunit(xml) {
  const cases = [];
  const re = /<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g;
  for (let m = re.exec(xml); m; m = re.exec(xml)) {
    const attrs = {};
    for (const a of m[1].matchAll(/([\w:-]+)="([^"]*)"/g)) attrs[a[1]] = decodeEntities(a[2]);
    const name = attrs.name ?? '';
    const id = attrs.classname ? `${attrs.classname}::${name}` : name;
    const body = m[2] ?? '';
    cases.push({ id, bad: /<(failure|error)\b/.test(body), skipped: /<skipped\b/.test(body) });
  }
  return cases;
}

/** The share of the executed tests that a recorded skeleton takes as the floor. A run below the floor is a truncated run. */
export const FLOOR_SHARE = 0.9;
/** Tests that really ran: a skipped test did not. A failing test ran. */
export const executedOf = (cases) => cases.filter((c) => !c.skipped).length;

/** Read and check a baseline. Returns { ids: Set, minExecuted, problems: string[] }. */
export function readBaseline(text) {
  const problems = [];
  let doc;
  try { doc = JSON.parse(text); } catch (e) { return { ids: new Set(), minExecuted: 0, problems: [`baseline is not JSON: ${e.message}`] }; }
  const list = Array.isArray(doc?.failing) ? doc.failing : null;
  if (!list) return { ids: new Set(), minExecuted: 0, problems: ['baseline has no "failing" list'] };
  if (doc.count !== list.length) problems.push(`baseline count ${doc.count} does not match its list of ${list.length}`);
  const minExecuted = Number.isInteger(doc.minExecuted) && doc.minExecuted >= 1 ? doc.minExecuted : 0;
  if (!minExecuted) problems.push(`baseline needs "minExecuted", a whole number of 1 or more: the fewest tests that must run (got ${JSON.stringify(doc.minExecuted ?? null)})`);
  const ids = new Set();
  for (const e of list) {
    const id = typeof e?.id === 'string' ? e.id : '';
    if (!id) { problems.push('baseline entry with no id'); continue; }
    if (ids.has(id)) problems.push(`baseline lists ${id} twice`);
    ids.add(id);
    const reason = typeof e.reason === 'string' ? e.reason.trim() : '';
    if (!reason || /^unclassified/i.test(reason)) problems.push(`baseline entry ${id} needs a reason (got ${JSON.stringify(e.reason ?? null)})`);
  }
  return { ids, minExecuted, problems };
}

function argsOf(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) {
    const k = argv[i];
    if (!['--report', '--baseline', '--prev', '--record'].includes(k) || argv[i + 1] === undefined) return { error: `usage: --report <xml> (--baseline <json> [--prev <json>] | --record <out.json>); bad argument ${k}` };
    out[k.slice(2)] = argv[i + 1];
  }
  if (!out.report) return { error: 'usage: --report <xml> is required' };
  if (!out.baseline && !out.record) return { error: 'usage: --baseline <json> or --record <out.json> is required' };
  return { args: out };
}

function main(argv) {
  const { args, error } = argsOf(argv);
  if (error) { console.error(`opc-pytest-ratchet: ${error}`); return 1; }
  let xml;
  try { xml = readFileSync(args.report, 'utf8'); } catch (e) { console.error(`opc-pytest-ratchet: cannot read the report ${args.report}: ${e.code ?? e.message}`); return 1; }
  const cases = parseJunit(xml);
  if (!cases.length) { console.error('opc-pytest-ratchet: the report has no test cases: not checked (a gate must not pass on nothing)'); return 1; }
  const failed = [...new Set(cases.filter((c) => c.bad).map((c) => c.id))].sort();

  if (args.record) {
    const executed = executedOf(cases);
    const doc = { count: failed.length, minExecuted: Math.max(1, Math.floor(executed * FLOOR_SHARE)), failing: failed.map((id) => ({ id, reason: 'unclassified' })) };
    writeFileSync(args.record, `${JSON.stringify(doc, null, 2)}\n`);
    console.log(`opc-pytest-ratchet: recorded ${failed.length} failing of ${cases.length} tests (${executed} executed, floor ${doc.minExecuted}) to ${args.record}. Set a reason on each entry: the gate refuses "unclassified".`);
    return 0;
  }

  let baselineText;
  try { baselineText = readFileSync(args.baseline, 'utf8'); } catch (e) { console.error(`opc-pytest-ratchet: cannot read the baseline ${args.baseline}: ${e.code ?? e.message}`); return 1; }
  const base = readBaseline(baselineText);
  if (base.problems.length) { for (const p of base.problems) console.error(`BASELINE: ${p}`); return 1; }

  let bad = 0;
  if (args.prev) {
    if (!existsSync(args.prev)) console.log(`opc-pytest-ratchet: no base baseline at ${args.prev}: the growth check is skipped (first run of this gate)`);
    else {
      const prev = readBaseline(readFileSync(args.prev, 'utf8'));
      if (prev.problems.length) { for (const p of prev.problems) console.error(`BASE BASELINE: ${p}`); return 1; }
      const added = [...base.ids].filter((id) => !prev.ids.has(id));
      if (added.length) { for (const id of added) console.error(`BASELINE GREW: ${id} is new to the baseline (the baseline may only shrink)`); bad++; }
      // The floor may only rise: with the same ids a lower minExecuted would let a mass-skipped run pass (CodeRabbit CLI finding on 6d974bb8).
      if (base.minExecuted < prev.minExecuted) { console.error(`FLOOR LOWERED: minExecuted fell from ${prev.minExecuted} on the base branch to ${base.minExecuted} (the floor may only rise)`); bad++; }
    }
  }

  // An executed floor: a skipped or truncated run must not pass on a few test cases (counsel T3).
  const executed = executedOf(cases);
  if (executed < base.minExecuted) { console.error(`EXECUTED FLOOR: ${executed} tests ran (skipped ones do not count) but the baseline requires at least ${base.minExecuted}`); bad++; }

  const seen = new Map(cases.map((c) => [c.id, c]));
  const fresh = failed.filter((id) => !base.ids.has(id));
  for (const id of fresh) { console.error(`NEW FAILURE: ${id}`); bad++; }
  // FIXED and GONE fail the gate: an id left in the baseline would let that test break again unseen (counsel T2).
  const fixed = [];
  const gone = [];
  for (const id of [...base.ids].sort()) {
    const c = seen.get(id);
    if (!c || c.skipped) { gone.push(id); console.error(`GONE: ${id} is in the baseline but did not run (${c ? 'skipped' : 'not in the report'}). Remove it from opc-pytest-baseline.json in this pull request.`); bad++; }
    else if (!c.bad) { fixed.push(id); console.error(`FIXED: ${id} passes now. Remove it from opc-pytest-baseline.json in this pull request (the gate fails until you do).`); bad++; }
  }
  console.log(`opc-pytest-ratchet: ${cases.length} tests, ${executed} executed (floor ${base.minExecuted}), ${failed.length} failing, ${base.ids.size} known, ${fresh.length} new, ${fixed.length} fixed, ${gone.length} gone`);
  return bad ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(main(process.argv.slice(2)));
