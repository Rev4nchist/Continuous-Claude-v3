// pr-card-lint: the deterministic lint of the one-tap PR card (card prflow-one-tap; design note .claudedocs/e2e-prflow-one-tap/01-pr-card-design.md).
// SHADOW ONLY: nothing here asks Dave, gates a land, writes a store or calls a model. pr-card.mjs feeds it `facts` read from GitHub (the diff, the check
// runs, bandOf) and the `card`. The model writes only `does` and `effect`; every other field is filled by code from the same facts,
// and this lint checks both. Pure functions: no I/O. Tests: pr-card-lint.test.mjs.
//
// card:  { head, band, title, does, effect, surfaces: [{ surface, files[] }], counts: { files, plus, minus, tests: { run, pass, fail } | null, checks: { total, green } },
//          risk: { band, score? }, notChecked, notIncluded, rollback, options: [{ label }] }
// facts: { head, band, critical, files: [{ path, additions, deletions }], checks: { total, green }, tests: { run, pass, fail } | null, listedIds: [] }
// Result: { ok, fails: [{ rule, msg }] }. A fail names a rule and a count or a field, never a listed id.
import { countIdsIn } from './lib/holdout-ids.mjs';

export const MAX_WORDS = 150;

/** The surface a repo path belongs to. The card groups its Surfaces lines by this, so a file listed under another surface fails (L2b). */
export function surfaceOf(file) {
  const p = String(file).replace(/\\/g, '/');
  if (p.startsWith('.claude/hooks/')) return 'hooks';
  if (p.startsWith('.claude/rules-ondemand/') || p.startsWith('.claude/rules-src/')) return 'rules';
  if (p.startsWith('.claude/skills/')) return 'skills';
  if (p.startsWith('.claude/agents/')) return 'agents';
  if (p.startsWith('.claude/scripts/') || p.startsWith('scripts/')) return 'scripts';
  if (p.startsWith('.claude/plugins/')) return 'plugins';
  if (p.startsWith('.claude/')) return 'claude';
  if (p.startsWith('apps/')) return 'app';
  if (p.startsWith('opc/')) return 'opc';
  if (p.startsWith('.github/')) return 'ci';
  if (p.startsWith('docs/') || p.startsWith('.claudedocs/')) return 'docs';
  if (!p.includes('/') && /\.(json|ya?ml|toml)$/.test(p)) return 'config';
  return 'other';
}

const isStr = (v) => typeof v === 'string';
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The shape problems of a card (empty: the shape holds). A wrong type is a fail, never a throw. */
function shapeProblems(card) {
  if (!isObj(card)) return ['the card is not an object'];
  const out = [];
  for (const k of ['head', 'band', 'title', 'does', 'effect', 'notChecked', 'notIncluded', 'rollback']) if (!isStr(card[k])) out.push(`field ${k} is not text`);
  if (!Array.isArray(card.surfaces) || !card.surfaces.every((s) => isObj(s) && isStr(s.surface) && Array.isArray(s.files) && s.files.every(isStr))) out.push('field surfaces is not a list of { surface, files }');
  const c = card.counts;
  const countsOk = isObj(c) && isNum(c.files) && isNum(c.plus) && isNum(c.minus)
    && (c.tests === null || (isObj(c.tests) && isNum(c.tests.run) && isNum(c.tests.pass) && isNum(c.tests.fail)))
    && isObj(c.checks) && isNum(c.checks.total) && isNum(c.checks.green);
  if (!countsOk) out.push('field counts is incomplete');
  if (!isObj(card.risk) || !isStr(card.risk.band)) out.push('field risk has no band');
  if (!Array.isArray(card.options) || card.options.length === 0 || !card.options.every((o) => isObj(o) && isStr(o.label))) out.push('field options is not a list of labels');
  return out;
}

const countsLine = ({ files, plus, minus, tests, checks }) =>
  `${files} files, +${plus} -${minus}. ${checks.green} of ${checks.total} checks are green.${tests ? ` ${tests.pass} of ${tests.run} tests pass.` : ''}`;

/** The text that a reader sees: every field in order. The word count (L7), the path scan (L1) and the id scan (L9) read this one text. */
export function cardText(card) {
  const lines = [card.title, card.does, card.effect];
  for (const s of card.surfaces ?? []) lines.push(`${s.surface}: ${(s.files ?? []).join(' ')}`);
  if (card.counts) lines.push(countsLine(card.counts));
  lines.push(`Risk ${card.risk?.band ?? ''}`, card.notChecked, card.notIncluded, card.rollback);
  for (const o of card.options ?? []) lines.push(o.label);
  return lines.filter((x) => typeof x === 'string' && x !== '').join('\n');
}

const PATH_TOKEN = /[\w.@-]+(?:\/[\w.@-]+)+\.[A-Za-z0-9]+/g;
const wordsOf = (text) => String(text).split(/\s+/).filter(Boolean).length;

/** Lint one card against its facts. Never throws. */
export function lintCard({ card, facts }) {
  const bad = shapeProblems(card);
  if (bad.length > 0) return { ok: false, fails: [{ rule: 'L0', msg: bad.join('; ') }] };
  const fails = [];
  const fail = (rule, msg) => fails.push({ rule, msg });
  const files = Array.isArray(facts?.files) ? facts.files : [];
  const known = new Set(files.map((f) => f.path));
  const text = cardText(card);

  const unknown = [...new Set(text.match(PATH_TOKEN) ?? [])].filter((p) => !known.has(p));
  if (unknown.length > 0) fail('L1', `${unknown.length} path${unknown.length === 1 ? '' : 's'} on the card ${unknown.length === 1 ? 'is' : 'are'} not in the PR file list: ${unknown.slice(0, 3).join(', ')}`);

  const listed = new Map();
  for (const s of card.surfaces) for (const f of s.files) if (!listed.has(f)) listed.set(f, s.surface);
  const missing = [...known].filter((f) => !listed.has(f));
  if (missing.length > 0) fail('L2a', `${missing.length} changed file${missing.length === 1 ? '' : 's'} on no Surfaces line: ${missing.slice(0, 3).join(', ')}`);
  const misplaced = [...known].filter((f) => listed.has(f) && listed.get(f) !== surfaceOf(f));
  if (misplaced.length > 0) fail('L2b', `${misplaced.length} file${misplaced.length === 1 ? '' : 's'} listed under the wrong surface: ${misplaced.slice(0, 3).join(', ')}`);

  if (card.band !== facts?.band || card.risk.band !== facts?.band) fail('L3', `band ${card.band} / ${card.risk.band} on the card, ${facts?.band} from bandOf`);

  const plus = files.reduce((n, f) => n + (f.additions || 0), 0);
  const minus = files.reduce((n, f) => n + (f.deletions || 0), 0);
  const c = card.counts;
  const wrong = [];
  if (c.files !== files.length) wrong.push(`files ${c.files} vs ${files.length}`);
  if (c.plus !== plus) wrong.push(`plus ${c.plus} vs ${plus}`);
  if (c.minus !== minus) wrong.push(`minus ${c.minus} vs ${minus}`);
  // No counts on both sides is right: GitHub holds no test counts. Counts on one side only are made up or dropped.
  const testsOf = (t) => (t ? `${t.run}/${t.pass}/${t.fail}` : 'none');
  if (testsOf(c.tests) !== testsOf(facts?.tests)) wrong.push(`tests ${testsOf(c.tests)} vs ${testsOf(facts?.tests)}`);
  const k = facts?.checks ?? {};
  if (c.checks.total !== k.total || c.checks.green !== k.green) wrong.push(`checks ${c.checks.green}/${c.checks.total} vs ${k.green}/${k.total}`);
  if (wrong.length > 0) fail('L4', `counts differ from the source: ${wrong.join('; ')}`);

  if (card.head !== facts?.head) fail('L5', `head ${card.head.slice(0, 7)} on the card, ${String(facts?.head ?? '').slice(0, 7)} on the PR`);

  if (card.rollback.trim() === '' || card.notChecked.trim() === '') fail('L6', 'the card has no Rollback or no Not checked line');

  const words = wordsOf(text);
  if (words >= MAX_WORDS) fail('L7', `${words} words, the limit is under ${MAX_WORDS}`);

  const holdFirst = /^(HIGH|CRITICAL)$/.test(String(facts?.band)) || facts?.critical === true;
  if (holdFirst && card.options.some((o) => /recommended/i.test(o.label))) fail('L8', `a ${facts.band} card${facts.critical ? ' with a critical file' : ''} has a Recommended option`);

  const ids = countIdsIn(text, Array.isArray(facts?.listedIds) ? facts.listedIds : []);
  if (ids > 0) fail('L9', `the card text holds ${ids} listed id${ids === 1 ? '' : 's'}`);

  return { ok: fails.length === 0, fails };
}
