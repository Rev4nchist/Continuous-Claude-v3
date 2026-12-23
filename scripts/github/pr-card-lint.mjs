// pr-card-lint: the deterministic lint of the one-tap PR card (card prflow-one-tap; design note .claudedocs/e2e-prflow-one-tap/01-pr-card-design.md).
// SHADOW ONLY: nothing here asks Dave, gates a land, writes a store or calls a model. pr-card.mjs feeds it `facts` read from GitHub (the diff, the check
// runs, bandOf) and the `card`. The model writes only `does` and `effect`; the builder wrote `title`; every other field is filled by code from the same
// facts, and this lint checks them all. Pure functions: no I/O. Tests: pr-card-lint.test.mjs.
//
// card:  { pr, head, band, title, does, effect, surfaces: [{ surface, files[] }], renames: [{ from, to }],
//          counts: { files, plus, minus, tests: { run, pass, fail } | null, checks: { total, green } }, risk: { band }, notChecked, rollback, options: [{ label }] }
// facts: { pr, head, band, critical, files: [{ path, was?, additions, deletions }], checks: { total, green }, tests: { run, pass, fail } | null, listedIds: [] }
// Result: { ok, fails: [{ rule, msg }] }. A fail names a rule and a count or a field, never a listed id.
import { countIdsIn } from './lib/holdout-ids.mjs';

export const MAX_WORDS = 150;
/** A surface with more files than this shows their number: nobody reads 86 names, and each name is a word of the limit. */
const MAX_NAMES = 10;

/**
 * The surface a repo path belongs to. The card groups its Surfaces lines by this, so a file listed under another surface fails (L2b). It is not the
 * PATH_TABLE of post-land.mjs: that table maps synced files only, and a card must place every file.
 */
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

/** Hold comes first and nothing is Recommended: at HIGH, at CRITICAL, for a critical file (Dave's rule), and while a check is missing or not green. */
export const mustHold = ({ band, critical, checks }) => band === 'HIGH' || band === 'CRITICAL' || critical === true || !(checks?.total > 0 && checks.green === checks.total);

// ---------- shape ----------

const isStr = (v) => typeof v === 'string';
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isListOf = (v, check) => Array.isArray(v) && v.every((x) => isObj(x) && check(x));
const hasNums = (v, keys) => isObj(v) && keys.every((k) => isNum(v[k]));

/** The shape problems of a card (empty: the shape holds). A wrong type is a fail, never a throw. */
function shapeProblems(card) {
  if (!isObj(card)) return ['the card is not an object'];
  const c = card.counts;
  const out = ['head', 'band', 'title', 'does', 'effect', 'notChecked', 'rollback'].filter((k) => !isStr(card[k])).map((k) => `field ${k} is not text`);
  if (!isNum(card.pr)) out.push('field pr is not a number');
  if (!isListOf(card.surfaces, (s) => isStr(s.surface) && Array.isArray(s.files) && s.files.every(isStr))) out.push('field surfaces is not a list of { surface, files }');
  if (!isListOf(card.renames, (r) => isStr(r.from) && isStr(r.to))) out.push('field renames is not a list of { from, to }');
  if (!hasNums(c, ['files', 'plus', 'minus']) || !hasNums(c.checks, ['total', 'green']) || !(c.tests === null || hasNums(c.tests, ['run', 'pass', 'fail']))) out.push('field counts is incomplete');
  if (!isObj(card.risk) || !isStr(card.risk.band)) out.push('field risk has no band');
  if (!isListOf(card.options, (o) => isStr(o.label)) || card.options.length === 0) out.push('field options is not a list of labels');
  return out;
}

// ---------- text ----------

const countsLine = ({ files, plus, minus, tests, checks }) =>
  `${files} files, +${plus} -${minus}. ${checks.green} of ${checks.total} checks are green.${tests ? ` ${tests.pass} of ${tests.run} tests pass.` : ''}`;

/** The text that a reader sees. The word count (L7) and the id scan (L9) read this one text. */
export function cardText(card) {
  const names = (list) => (list.length > MAX_NAMES ? `${list.length} files` : list.join(' '));
  return [
    `Approve and merge PR ${card.pr} at ${card.head.slice(0, 7)}?`,
    `Title, by the builder: ${card.title}`,
    `Does: ${card.does}`,
    `Effect: ${card.effect}`,
    ...card.surfaces.map((s) => `${s.surface}: ${names(s.files)}`),
    ...(card.renames.length > MAX_NAMES ? [`Renamed: ${card.renames.length} files`] : card.renames.map((r) => `Renamed: ${r.from} -> ${r.to}`)),
    countsLine(card.counts),
    `Risk ${card.risk.band}`,
    card.notChecked,
    card.rollback,
    `Options: ${card.options.map((o) => o.label).join(' | ')}`,
  ].join('\n');
}

const PATH_TOKEN = /[\w.@-]+(?:\/[\w.@-]+)+\.[A-Za-z0-9]+/g;
/** A bare file name. No .js and no .ts here: Node.js is a product, not a file. */
const FILE_TOKEN = /[\w-][\w.-]*\.(?:mjs|cjs|tsx|ps1|py|sh|bat|json|jsonl|md|ya?ml|sql|toml)\b/g;
/** What only code may say on a card: the risk, a count of checks or tests, and an option. */
const CODE_CLAIM = /\brisk:? (?:low|mid|elevated|high|critical)\b|\b\d+ of \d+\b|\bapprove and merge\b|\(recommended\)/i;
const PR_REFERENCE = /(?:#|\bPR\s*#?|\bpulls?\/)(\d+)/gi;

// ---------- rules: each one gives a message, or '' when the card keeps it ----------

const some = (list) => list.slice(0, 3).join(', ');
const sumOf = (files, key) => files.reduce((n, f) => n + (f[key] || 0), 0);

function unknownPaths({ card, files }) {
  const paths = new Set(files.flatMap((f) => [f.path, f.was].filter(Boolean)));
  const names = new Set([...paths].map((p) => p.split('/').pop()));
  const text = [card.title, card.does, card.effect].join('\n').replaceAll('\\', '/');
  const unknown = [...new Set([
    ...(text.match(PATH_TOKEN) ?? []).filter((p) => !paths.has(p)),
    ...(text.replace(PATH_TOKEN, ' ').match(FILE_TOKEN) ?? []).filter((n) => !names.has(n)),
    ...card.surfaces.flatMap((s) => s.files).filter((p) => !paths.has(p)),
  ])];
  return unknown.length > 0 ? `not in the PR file list, ${unknown.length} named on the card: ${some(unknown)}` : '';
}

const listedOn = (card) => new Map(card.surfaces.flatMap((s) => s.files.map((f) => [f, s.surface])));

function missingFiles({ card, files }) {
  const listed = listedOn(card);
  const missing = files.map((f) => f.path).filter((p) => !listed.has(p));
  return missing.length > 0 ? `on no Surfaces line, ${missing.length} changed: ${some(missing)}` : '';
}

function misplacedFiles({ card, files }) {
  const listed = listedOn(card);
  const misplaced = files.map((f) => f.path).filter((p) => listed.has(p) && listed.get(p) !== surfaceOf(p));
  return misplaced.length > 0 ? `under the wrong surface, ${misplaced.length}: ${some(misplaced)}` : '';
}

const wrongBand = ({ card, facts }) => (card.band !== facts.band || card.risk.band !== facts.band ? `band ${card.band} / ${card.risk.band} on the card, ${facts.band} from bandOf` : '');

/** No test counts on both sides is right: GitHub holds none. Counts on one side only are made up or dropped. */
function wrongCounts({ card: { counts: c }, facts, files }) {
  const testsOf = (t) => (t ? `${t.run}/${t.pass}/${t.fail}` : 'none');
  const pairs = [
    ['files', c.files, files.length], ['plus', c.plus, sumOf(files, 'additions')], ['minus', c.minus, sumOf(files, 'deletions')],
    ['tests', testsOf(c.tests), testsOf(facts.tests)], ['checks', `${c.checks.green}/${c.checks.total}`, `${facts.checks?.green}/${facts.checks?.total}`],
  ].filter(([, onCard, source]) => onCard !== source);
  return pairs.length > 0 ? `counts differ from the source: ${pairs.map(([k, onCard, source]) => `${k} ${onCard} vs ${source}`).join('; ')}` : '';
}

const wrongHead = ({ card, facts }) => (card.pr !== facts.pr || card.head !== facts.head ? `head ${card.head.slice(0, 7)} on the card, ${String(facts.head ?? '').slice(0, 7)} on the PR, or another PR number` : '');
const missingLine = ({ card }) => (card.rollback.trim() === '' || card.notChecked.trim() === '' ? 'the card has no Rollback or no Not checked line' : '');

function tooLong({ text }) {
  const words = text.split(/\s+/).filter(Boolean).length;
  return words >= MAX_WORDS ? `${words} words, the limit is under ${MAX_WORDS}` : '';
}

const recommends = ({ card, facts }) => (mustHold(facts) && card.options.some((o) => /recommended/i.test(o.label)) ? `a ${facts.band} card that must hold has a Recommended option` : '');

/** A listed id anywhere, or another PR in the agent's text. The title may name another PR: the builder wrote it and the card says so. */
function foreignIds({ card, facts, text }) {
  const ids = countIdsIn(text, Array.isArray(facts.listedIds) ? facts.listedIds : []);
  const others = [...`${card.does}\n${card.effect}`.matchAll(PR_REFERENCE)].filter((m) => Number(m[1]) !== facts.pr).length;
  return ids + others > 0 ? `the card holds ${ids} listed ids and ${others} references to another PR` : '';
}

const codeClaim = ({ card }) => {
  const from = ['title', 'does', 'effect'].filter((k) => CODE_CLAIM.test(card[k]));
  return from.length > 0 ? `a risk, a count or an option that only code may write stands in: ${from.join(', ')}` : '';
};

const RULES = [
  ['L1', unknownPaths], ['L2a', missingFiles], ['L2b', misplacedFiles], ['L3', wrongBand], ['L4', wrongCounts], ['L5', wrongHead],
  ['L6', missingLine], ['L7', tooLong], ['L8', recommends], ['L9', foreignIds], ['L10', codeClaim],
];

/** Lint one card against its facts. Never throws. */
export function lintCard({ card, facts }) {
  const bad = shapeProblems(card);
  if (bad.length > 0) return { ok: false, fails: [{ rule: 'L0', msg: bad.join('; ') }] };
  const input = { card, facts: facts ?? {}, files: Array.isArray(facts?.files) ? facts.files : [], text: cardText(card) };
  const fails = RULES.map(([rule, check]) => ({ rule, msg: check(input) })).filter((f) => f.msg !== '');
  return { ok: fails.length === 0, fails };
}
