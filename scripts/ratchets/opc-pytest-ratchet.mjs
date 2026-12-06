#!/usr/bin/env node
/**
 * opc-pytest-ratchet.mjs: the CI gate for the opc pytest suite (card ci-opc-pytest).
 *
 * The opc suite has known failures. They sit in a baseline file (opc-pytest-baseline.json): each entry is a test id
 * and the reason it fails. This gate reads the pytest junit report and fails on a failing test that is NOT in the
 * baseline. A baseline test that now passes prints FIXED: the author lowers the baseline in the same pull request.
 * The baseline may only shrink: with --prev (the copy on the base branch) an id that is new to the baseline fails.
 *
 * Usage: node scripts/ratchets/opc-pytest-ratchet.mjs --report <junit.xml> --baseline <baseline.json> [--prev <base-baseline.json>]
 *        node scripts/ratchets/opc-pytest-ratchet.mjs --report <junit.xml> --record <out.json>
 * Exit 0: no new failure. Exit 1: a new failure, a bad baseline, a bad or empty report, or a baseline that grew.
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

/** Every test case of a junit report: { id, bad }. bad is true for a <failure> or <error> child. */
export function parseJunit(xml) {
  const cases = [];
  const re = /<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g;
  for (let m = re.exec(xml); m; m = re.exec(xml)) {
    const attrs = {};
    for (const a of m[1].matchAll(/([\w:-]+)="([^"]*)"/g)) attrs[a[1]] = decodeEntities(a[2]);
    const name = attrs.name ?? '';
    const id = attrs.classname ? `${attrs.classname}::${name}` : name;
    cases.push({ id, bad: /<(failure|error)\b/.test(m[2] ?? '') });
  }
  return cases;
}

/** Read and check a baseline. Returns { ids: Set, problems: string[] }. */
export function readBaseline(text) {
  const problems = [];
  let doc;
  try { doc = JSON.parse(text); } catch (e) { return { ids: new Set(), problems: [`baseline is not JSON: ${e.message}`] }; }
  const list = Array.isArray(doc?.failing) ? doc.failing : null;
  if (!list) return { ids: new Set(), problems: ['baseline has no "failing" list'] };
  if (doc.count !== list.length) problems.push(`baseline count ${doc.count} does not match its list of ${list.length}`);
  const ids = new Set();
  for (const e of list) {
    const id = typeof e?.id === 'string' ? e.id : '';
    if (!id) { problems.push('baseline entry with no id'); continue; }
    if (ids.has(id)) problems.push(`baseline lists ${id} twice`);
    ids.add(id);
    const reason = typeof e.reason === 'string' ? e.reason.trim() : '';
    if (!reason || /^unclassified/i.test(reason)) problems.push(`baseline entry ${id} needs a reason (got ${JSON.stringify(e.reason ?? null)})`);
  }
  return { ids, problems };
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
    const doc = { count: failed.length, failing: failed.map((id) => ({ id, reason: 'unclassified' })) };
    writeFileSync(args.record, `${JSON.stringify(doc, null, 2)}\n`);
    console.log(`opc-pytest-ratchet: recorded ${failed.length} failing of ${cases.length} tests to ${args.record}. Set a reason on each entry: the gate refuses "unclassified".`);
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
    }
  }

  const seen = new Map(cases.map((c) => [c.id, c]));
  const fresh = failed.filter((id) => !base.ids.has(id));
  for (const id of fresh) { console.error(`NEW FAILURE: ${id}`); bad++; }
  const fixed = [];
  for (const id of base.ids) {
    const c = seen.get(id);
    if (!c) console.log(`GONE: ${id} is in the baseline but not in the report. Lower the baseline: remove it.`);
    else if (!c.bad) { fixed.push(id); console.log(`FIXED: ${id} passes now. Lower the baseline: remove it from opc-pytest-baseline.json in this pull request.`); }
  }
  console.log(`opc-pytest-ratchet: ${cases.length} tests, ${failed.length} failing, ${base.ids.size} known, ${fresh.length} new, ${fixed.length} fixed`);
  return bad ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(main(process.argv.slice(2)));
