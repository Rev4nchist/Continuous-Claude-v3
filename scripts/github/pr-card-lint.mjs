// pr-card-lint: the deterministic lint of the one-tap PR card (card prflow-one-tap; design note .claudedocs/e2e-prflow-one-tap/01-pr-card-design.md).
// Nothing here asks Dave, gates a land, writes a store or calls a model. With oneTap "on", pr-card.mjs saves no live card that fails this lint. It feeds it `facts` read from GitHub (the diff, the check
// runs, bandOf) and the `card`. The model writes only `does` and `effect`; the builder wrote `title`; code fills every other field from the same facts.
// The lint checks the texts, the files, the band, the counts, the head and the options; no rule reads `renames`, `critical` or `readAt`. Pure functions: no I/O.
// Tests: pr-card-lint.test.mjs.
//
// card:  { pr, head, band, title, does, effect, surfaces: [{ surface, files[] }], renames: [{ from, to }], critical: [], readAt,
//          counts: { files, plus, minus, tests: { run, pass, fail } | null, checks: { total, green, missing?: [] } }, risk: { band }, notChecked, rollback,
//          options: [{ label }] }
// facts: { pr, head, band, critical: [], readAt, files: [{ path, was?, additions, deletions }], checks: { total, green, missing?: [] },
//          tests: { run, pass, fail } | null, listedIds: [] }. `missing`: the required jobs that did not run. They are in `total` and never in `green`.
// Result: { ok, fails: [{ rule, msg }] }. A fail names a rule and a count or a field, never a listed id.
import { countIdsIn } from './lib/holdout-ids.mjs';

export const MAX_WORDS = 150;
/**
 * The longest Does or Effect line. Its prompt asks for at most 25 words, and an agent counts badly: 11 of the 78 cards of the test rounds had a line of 26 or 27. A limit of 25
 * would refuse those for one word, so the lint stops the lines that are really long.
 */
export const MAX_LINE_WORDS = 30;
/** A surface with more files than this shows their number: nobody reads 86 names, and each name is a word of the limit. */
const MAX_NAMES = 10;
const MAX_RENAMES = 3;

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

/** Hold comes first and nothing is Recommended: at HIGH, at CRITICAL, for a critical file (Dave's rule), and while a check is not green or did not run. */
export const mustHold = ({ band, critical, checks }) => band === 'HIGH' || band === 'CRITICAL' || critical?.length > 0
  || checks?.missing?.length > 0 || !(checks?.total > 0 && checks.green === checks.total);

// ---------- shape ----------

const isStr = (v) => typeof v === 'string';
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStrList = (v) => Array.isArray(v) && v.every(isStr);
const isListOf = (v, check) => Array.isArray(v) && v.every((x) => isObj(x) && check(x));
const hasNums = (v, keys) => isObj(v) && keys.every((k) => isNum(v[k]));

/** The shape problems of a card (empty: the shape holds). A wrong type is a fail, never a throw. */
function shapeProblems(card) {
  if (!isObj(card)) return ['the card is not an object'];
  const c = card.counts;
  const out = ['head', 'band', 'title', 'does', 'effect', 'readAt', 'notChecked', 'rollback'].filter((k) => !isStr(card[k])).map((k) => `field ${k} is not text`);
  if (!isNum(card.pr)) out.push('field pr is not a number');
  if (!isListOf(card.surfaces, (s) => isStr(s.surface) && isStrList(s.files))) out.push('field surfaces is not a list of { surface, files }');
  if (!isListOf(card.renames, (r) => isStr(r.from) && isStr(r.to))) out.push('field renames is not a list of { from, to }');
  if (!isStrList(card.critical)) out.push('field critical is not a list of files');
  if (!hasNums(c, ['files', 'plus', 'minus']) || !hasNums(c.checks, ['total', 'green']) || !isStrList(c.checks.missing ?? []) || !(c.tests === null || hasNums(c.tests, ['run', 'pass', 'fail']))) out.push('field counts is incomplete');
  if (!isObj(card.risk) || !isStr(card.risk.band)) out.push('field risk has no band');
  if (!isListOf(card.options, (o) => isStr(o.label)) || card.options.length === 0) out.push('field options is not a list of labels');
  return out;
}

// ---------- text ----------

/** Checks end after a card is made, so the line says when they were read. Central time, as every time that Dave reads. */
const centralOf = (iso) => `${new Date(iso).toLocaleString('sv-SE', { timeZone: 'America/Chicago' }).slice(0, 16)} Central`;
const countsLine = ({ files, plus, minus, tests, checks }, readAt) =>
  `At ${centralOf(readAt)}: ${files} files, +${plus} -${minus}. ${checks.green} of ${checks.total} checks are green.${checks.missing?.length > 0 ? ` Did not run: ${checks.missing.join(', ')}.` : ''}${tests ? ` ${tests.pass} of ${tests.run} tests pass.` : ''}`;

/** The text that a reader sees. The word count (L7) and the id scan (L9) read this one text. */
export function cardText(card) {
  const names = (list) => (list.length > MAX_NAMES ? `${list.length} files` : list.join(' '));
  return [
    `Approve and merge PR ${card.pr} at ${card.head.slice(0, 7)}?`,
    `Title, by the builder: ${card.title}`,
    `Does: ${card.does}`,
    `Effect: ${card.effect}`,
    ...card.surfaces.map((s) => `${s.surface}: ${names(s.files)}`),
    ...(card.renames.length > MAX_RENAMES ? [`Renamed: ${card.renames.length} files`] : card.renames.map((r) => `Renamed: ${r.from} -> ${r.to}`)),
    ...(card.critical.length > 0 ? [`Critical files: ${names(card.critical)}`] : []),
    countsLine(card.counts, card.readAt),
    `Risk ${card.risk.band}`,
    card.notChecked,
    card.rollback,
    `Options: ${card.options.map((o) => o.label).join(' | ')}`,
  ].join('\n');
}

const PATH_TOKEN = /[\w.@-]+(?:\/[\w.@-]+)+\.[A-Za-z0-9]+/g;
/** A word that may be a bare file name, and the endings that make it one. No .js here: Node.js is a product, not a file. */
const WORD = /[\w.-]*\w/g;
const FILE_NAME = /\.(?:mjs|cjs|ts|tsx|ps1|py|sh|bat|json|jsonl|md|ya?ml|sql|toml)(?:\.template)?$/;
/** What only code may say on a card: the risk, the state of the checks or tests, an option, and the start of the line with the recommendation of the builder. The judge reads for other wordings. */
export const CODE_CLAIM = /\brisk(?:\s+is|:)?\s+(?:low|mid|elevated|high|critical)\b|\b\d+\s*(?:(?:out\s+)?of|\/)\s*\d+\s+(?:checks|tests)\b|\bdid\s+not\s+run\s*:|\ball\s+(?:checks|tests)\s+(?:are|pass|passed)\b|\bapprove\s+and\s+merge\b|\(recommended\)|\brecommended:|\brecommend(?:s|ation)\s*:|\bbuilder(?:.s)?\s+recommend(?:s|ation)\s+(?:merge|keep\s+open)\b/i;
const PR_REFERENCE = /(?:#|\bPR\s*[:#]?\s*|\bpulls?\/|\bpull\s+request\s*#?)(\d+)/gi;
/**
 * What the reason of the builder may not name: what the checks, the tests or a review say, the risk, an approval, a person, a file or a pull request. The other lines of the card hold
 * those, from the facts, and no agent checks the reason. So "low risk, CI is green and the seat approved it" is no reason.
 */
const REASON_CLAIM = /\b(?:checks?|check(?:ed|ing)|tests?|test(?:ed|ing)|ci|gates?|green|pass(?:es|ed|ing)?|verif(?:y|ies|ied|ication)|risks?|risky|safe|reviews?|review(?:ed|ing|ers?)|approv(?:e|es|ed|al)|seat|dave|critic|aegis|coderabbit|greptile)\b/i;
export function reasonClaims(text) {
  const plain = bareOf(text);
  return REASON_CLAIM.test(plain) || plain.search(PR_REFERENCE) >= 0 || /[\w-]\/[\w-]/.test(plain) || (plain.match(WORD) ?? []).some((word) => FILE_NAME.test(word));
}
/** The text without accents and without the signs of Markdown, as a screen can draw it: "PR **12**" is "PR 12". */
export const bareOf = (text) => text.normalize('NFD').replace(/[\p{M}*_~`]/gu, '').replace(/\s+/g, ' ');

// ---------- rules: each one gives a message, or '' when the card keeps it ----------

const some = (list) => list.slice(0, 3).join(', ');
const sumOf = (files, key) => files.reduce((n, f) => n + (f[key] || 0), 0);

/** The agent's lines and the Surfaces lines. The title is not read: the builder wrote it, the card says so, and the agent cannot change it. */
function unknownPaths({ card, files }) {
  const paths = new Set(files.flatMap((f) => [f.path, f.was].filter(Boolean)));
  const names = new Set([...paths].map((p) => p.split('/').pop()));
  const text = `${card.does}\n${card.effect}`.replaceAll('\\', '/');
  const unknown = [...new Set([
    ...(text.match(PATH_TOKEN) ?? []).filter((p) => !paths.has(p)),
    ...(text.replace(PATH_TOKEN, ' ').match(WORD) ?? []).filter((n) => FILE_NAME.test(n) && !names.has(n)),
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
  const missingOf = (checks) => { const list = checks?.missing ?? []; return Array.isArray(list) && list.length === 0 ? 'none' : JSON.stringify(list); }; // never joined: "a b" is not a and b
  const pairs = [
    ['files', c.files, files.length], ['plus', c.plus, sumOf(files, 'additions')], ['minus', c.minus, sumOf(files, 'deletions')],
    ['tests', testsOf(c.tests), testsOf(facts.tests)], ['checks', `${c.checks.green}/${c.checks.total}`, `${facts.checks?.green}/${facts.checks?.total}`],
    ['jobs that did not run', missingOf(c.checks), missingOf(facts.checks)],
  ].filter(([, onCard, source]) => onCard !== source);
  return pairs.length > 0 ? `counts differ from the source: ${pairs.map(([k, onCard, source]) => `${k} ${onCard} vs ${source}`).join('; ')}` : '';
}

const wrongHead = ({ card, facts }) => (card.pr !== facts.pr || card.head !== facts.head ? `head ${card.head.slice(0, 7)} on the card, ${String(facts.head ?? '').slice(0, 7)} on the PR, or another PR number` : '');
const missingLine = ({ card }) => (card.rollback.trim() === '' || card.notChecked.trim() === '' ? 'the card has no Rollback or no Not checked line' : '');

function tooLong({ text }) {
  const words = text.split(/\s+/).filter(Boolean).length;
  return words >= MAX_WORDS ? `${words} words, the limit is under ${MAX_WORDS}` : '';
}

/** A sign with no letter and no digit is no word. */
export const wordsIn = (text) => text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
/** The two lines of the agent. */
function longLines({ card }) {
  return Object.entries({ Does: card.does, Effect: card.effect }).filter(([, text]) => wordsIn(text) > MAX_LINE_WORDS).map(([name, text]) => `${name} has ${wordsIn(text)} words, the limit is ${MAX_LINE_WORDS}`).join('; ');
}

const recommends = ({ card, facts }) => (mustHold(facts) && card.options.some((o) => /recommended/i.test(o.label)) ? `a ${facts.band} card that must hold has a Recommended option` : '');

/**
 * The text without the file names of the diff that read like a PR: "docs/PR_12.md" names a file. Only an exact name goes out, and L1 refuses every other file name. A name like
 * "12.md" stays in, because "PR 12.md" can mean the PR. So does a name with no ending, for example "PR12", and a name with more characters behind it ("docs/PR_12.md-old").
 */
function withoutPrNames(text, files) {
  const paths = files.flatMap((f) => [f.path, f.was].filter(Boolean));
  const names = new Set([...paths, ...paths.map((p) => p.split('/').pop())].filter((name) => /\.\w+$/.test(name) && bareOf(name).search(PR_REFERENCE) >= 0));
  const goesOn = (rest) => /^[\p{L}\p{M}\p{N}_@/+~-]/u.test(rest);
  return [PATH_TOKEN, WORD].reduce((all, token) => all.replace(token, (word, at) => (names.has(word) && !goesOn(all.slice(at + word.length)) ? ' file ' : word)), text);
}

/** A listed id anywhere, or another PR in the agent's text. The title may name another PR: the builder wrote it and the card says so. */
function foreignIds({ card, facts, files, text }) {
  const ids = countIdsIn(text, Array.isArray(facts.listedIds) ? facts.listedIds : []);
  const othersIn = (agent) => [...agent.matchAll(PR_REFERENCE)].filter((m) => Number(m[1]) !== facts.pr).length;
  const agent = withoutPrNames(`${card.does}\n${card.effect}`, files);
  const others = Math.max(othersIn(agent), othersIn(bareOf(agent)));
  return ids + others > 0 ? `the card holds ${ids} listed ids and ${others} references to another PR` : '';
}

const codeClaim = ({ card }) => {
  const texts = { title: card.title, does: card.does, effect: card.effect, 'a file name': card.surfaces.flatMap((s) => s.files).join('\n') };
  const from = Object.keys(texts).filter((k) => CODE_CLAIM.test(texts[k]));
  return from.length > 0 ? `a risk, a check result or an option that only code may write stands in: ${from.join(', ')}` : '';
};

const RULES = [
  ['L1', unknownPaths], ['L2a', missingFiles], ['L2b', misplacedFiles], ['L3', wrongBand], ['L4', wrongCounts], ['L5', wrongHead],
  ['L6', missingLine], ['L7', tooLong], ['L8', recommends], ['L9', foreignIds], ['L10', codeClaim],
  ['L11', longLines],
];

/** Lint one card against its facts. Never throws. */
export function lintCard({ card, facts }) {
  const bad = shapeProblems(card);
  if (bad.length > 0) return { ok: false, fails: [{ rule: 'L0', msg: bad.join('; ') }] };
  const input = { card, facts: facts ?? {}, files: Array.isArray(facts?.files) ? facts.files : [], text: cardText(card) };
  const fails = RULES.map(([rule, check]) => ({ rule, msg: check(input) })).filter((f) => f.msg !== '');
  return { ok: fails.length === 0, fails };
}
