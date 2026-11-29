#!/usr/bin/env node
/**
 * tracker-page -- the read-only phone page of the lane cards (card aos-tracker-b, the step after aos-tracker-a and aos-plain-lines).
 *
 *   node scripts/coordination/tracker-page.mjs --out <file> [--store <plain lines file>] [--rules <lane-projects.json>] [--lanes-file <json>] [--ids-root <root>]
 *
 * One self-contained HTML file: no script, no link, no form, no image. Each open lane is a card with FRONT FIELDS ONLY (Dave's decision 3 of
 * 2026-11-28, and the seat's ruling that the title is the card heading): the title, the plain line, the project, the band and the state, in plain
 * words, and one "as of" time. Never the lane id, scope, note, holder or branch. The page says Draft until Dave accepts it (DRAFT below).
 *
 * The listed-id scan (board-mask.mjs): the whole page is counted as the browser shows it (the HTML, its entities decoded once, its reader view).
 * Any hit is exit 3 and no file is written: a refusal, not a mask. An id list that cannot be read is exit 3 too. A broken plain lines file or lane
 * read is exit 2. The page file is written only after the scan passes (a temp file, then a rename), so a refusal leaves an older page as it was.
 *
 * Reads: the lanes through `lane.mjs board --json` as a child process (no own SELECT), the plain lines file (plain-lines.mjs readStore) and the
 * project rules file. It writes only the page file. stdout: one count line first (so a run is never a vacuous pass), then one scan line; neither
 * holds lane text or an id.
 *
 * Test seams, all gated by TRACKER_PAGE_TEST=1: LANE_CLI (another program as the lane CLI), TRACKER_PAGE_LISTED_IDS (a JSON list of ids),
 * TRACKER_PAGE_NOW (the clock). Without the flag the real lane CLI, the real id list and the real clock are used.
 */
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { countListed, readIdList } from './board-mask.mjs';
import { loadProjectRules, projectOf as ruleProjectOf } from './lane-dash-project.mjs';
import { DEFAULT_FILE, readStore } from './plain-lines.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** The page carries a Draft label until Dave accepts it. One word to change: set false. */
export const DRAFT = true;
export const NO_PROJECT = 'No project';
export const NO_PLAIN_LINE = 'No plain line yet';

const BAND_WORDS = { P0: 'This week', P1: 'Next', P2: 'Later' };
const BAND_RANK = { P0: 0, P1: 1, P2: 2 };
const STATE_WORDS = { backlog: 'Not started', ready: 'Ready to start', active: 'In progress', blocked: 'Blocked', review: 'Waiting for review', done: 'Done' };

const bandWords = (band) => (typeof band === 'string' && Object.hasOwn(BAND_WORDS, band) ? BAND_WORDS[band] : 'Not sorted');
const stateWords = (state) => (typeof state === 'string' && Object.hasOwn(STATE_WORDS, state) ? STATE_WORDS[state] : 'Not started');
const oneLine = (s) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();

/** The plain line map of a store: lane id to its line, or to null when the lane keeps its title. A blank or non-string line is left out. */
export function linesOf(store) {
  const out = new Map();
  for (const [id, record] of Object.entries(store?.lines ?? {})) {
    if (record === null || typeof record !== 'object') continue;
    if (record.keep === true) out.set(id, null);
    else if (typeof record.line === 'string' && record.line.trim() !== '') out.set(id, oneLine(record.line));
  }
  return out;
}

/**
 * The cards of the open lanes, front fields only, ordered by project (rule order, No project last), then band (P0 first, no band last), then the
 * order the board gave. `lines` maps lane id to its line or to null (keep the title); `rules` is a compiled rules object (loadProjectRules).
 */
export function buildCards(lanes, lines, rules) {
  const ruleList = Array.isArray(rules?.projects) ? rules.projects : [];
  const cards = [];
  (Array.isArray(lanes) ? lanes : []).forEach((lane, index) => {
    // A done lane is not open. A lane on track "reminders" is a timed nudge with an instruction title, not work (seat finding at the first publish).
    if (!lane || typeof lane.id !== 'string' || lane.state === 'done' || lane.track === 'reminders') return;
    const key = ruleProjectOf(lane, rules);
    const at = ruleList.findIndex((p) => p.key === key);
    const kept = lines?.has(lane.id) && lines.get(lane.id) === null;
    const stored = kept ? '' : oneLine(lines?.get(lane.id));
    cards.push({
      order: [at >= 0 ? at : ruleList.length, Object.hasOwn(BAND_RANK, lane.band) ? BAND_RANK[lane.band] : 3, index],
      card: {
        heading: oneLine(lane.title),
        line: kept ? '' : stored === '' ? NO_PLAIN_LINE : stored,
        kept: Boolean(kept),
        project: at >= 0 ? ruleList[at].name : NO_PROJECT,
        band: bandWords(lane.band),
        state: stateWords(lane.state),
      },
    });
  });
  cards.sort((a, b) => a.order[0] - b.order[0] || a.order[1] - b.order[1] || a.order[2] - b.order[2]);
  return cards.map((c) => c.card);
}

const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const zone = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', timeZoneName: 'short' });
const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Chicago', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** "as of Sat 28 Nov, 21:30 CST": Chicago local time with the zone name, as Dave reads time. */
export function asOfText(date) {
  const p = Object.fromEntries(parts.formatToParts(date).map((x) => [x.type, x.value]));
  const z = zone.formatToParts(date).find((x) => x.type === 'timeZoneName')?.value ?? 'CT';
  return `as of ${p.weekday} ${p.day} ${p.month}, ${p.hour}:${p.minute} ${z}`;
}

/** The clock: the real one, or TRACKER_PAGE_NOW when the test flag is on. */
export function nowOf(env = process.env) {
  return env.TRACKER_PAGE_TEST === '1' && env.TRACKER_PAGE_NOW ? new Date(env.TRACKER_PAGE_NOW) : new Date();
}

const CSS = `
:root{color-scheme:light dark;--page:#eef1f4;--panel:#fbfcfd;--rule:#dde2e8;--ink:#141a21;--ink2:#47515d;--muted:#6d7784;--chip:#f3f5f8;--act:#a9480a;--actw:#fdf0e6;--info:#245aa3;--infow:#e7eff9;--ok:#076b58;--okw:#e3f4ef;--warn:#5c4300;--warnw:#f2c230}
@media (prefers-color-scheme:dark){:root{--page:#10151b;--panel:#171d25;--rule:#293243;--ink:#e7ebf0;--ink2:#aab4c0;--muted:#8692a1;--chip:#1d2430;--act:#f4a368;--actw:#33231a;--info:#8ab8f0;--infow:#17263a;--ok:#5fd0c4;--okw:#132e2d;--warn:#1b1400;--warnw:#d9ab25}}
*{box-sizing:border-box}
html,body{margin:0;max-width:100%;overflow-x:hidden}
body{background:var(--page);color:var(--ink);font:15px/1.45 "Segoe UI Variable Text","Segoe UI",system-ui,-apple-system,"Helvetica Neue",Arial,sans-serif;-webkit-text-size-adjust:100%;overflow-wrap:anywhere}
main{max-width:760px;margin:0 auto;padding:16px 14px 32px}
header{display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px;margin-bottom:12px}
h1{margin:0;font-size:21px;font-weight:650;letter-spacing:-.01em}
.draft{display:inline-block;padding:2px 9px;border-radius:12px;background:var(--warnw);color:var(--warn);font-size:12.5px;font-weight:700}
.meta{flex:1 0 100%;color:var(--ink2);font-size:13px}
details{background:var(--panel);border:1px solid var(--rule);border-radius:10px;margin:0 0 12px;overflow:hidden}
summary{cursor:pointer;list-style:none;padding:12px 14px;font-size:15px;font-weight:650;min-height:44px;display:flex;flex-wrap:wrap;gap:2px 10px;align-items:baseline}
summary::-webkit-details-marker{display:none}
summary small{color:var(--muted);font-size:12.5px;font-weight:500}
summary:focus-visible{outline:2px solid var(--info);outline-offset:-2px}
.card{padding:10px 14px 12px;border-top:1px solid var(--rule)}
.card h3{margin:0;font-size:15px;font-weight:600;line-height:1.35}
.line{margin:3px 0 0;color:var(--ink2);font-size:14px}
.line.none{color:var(--muted);font-style:italic}
.chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
.chip{display:inline-block;padding:1px 8px;border-radius:5px;background:var(--chip);border:1px solid var(--rule);color:var(--ink2);font-size:12px;font-weight:600}
.chip.band{background:var(--actw);color:var(--act);border-color:transparent}
.chip.state{background:var(--infow);color:var(--info);border-color:transparent}
.empty{padding:18px 14px;color:var(--muted)}
footer{margin-top:14px;color:var(--muted);font-size:12.5px}
`;

/** The page: Draft label, the as-of text, then one fold per project with its cards. All text is escaped. No script, no link, no form. */
export function renderPage({ cards, asOf }) {
  const list = Array.isArray(cards) ? cards : [];
  const groups = [];
  for (const card of list) {
    let g = groups.find((x) => x.name === card.project);
    if (!g) groups.push((g = { name: card.project, cards: [] }));
    g.cards.push(card);
  }
  const body = groups.length === 0
    ? '<p class="empty">No open lanes.</p>'
    : groups.map((g) => `<details open><summary>${escapeHtml(g.name)} <small>${g.cards.length} ${g.cards.length === 1 ? 'card' : 'cards'}</small></summary>${g.cards.map((c) => {
      const line = c.kept ? '' : `<p class="line${c.line === NO_PLAIN_LINE ? ' none' : ''}">${escapeHtml(c.line)}</p>`;
      return `<div class="card"><h3>${escapeHtml(c.heading)}</h3>${line}<div class="chips"><span class="chip band">${escapeHtml(c.band)}</span><span class="chip state">${escapeHtml(c.state)}</span></div></div>`;
    }).join('')}</details>`).join('');
  const title = `Lane cards${DRAFT ? ' (Draft)' : ''}`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>${CSS}</style>
</head>
<body>
<main>
<header><h1>Lane cards</h1>${DRAFT ? '<span class="draft">Draft</span>' : ''}<p class="meta">${escapeHtml(asOf)}. Read only: one card for each open lane.</p></header>
${body}
<footer>Front fields only: the title, a plain line, the project, the band and the state.</footer>
</main>
</body>
</html>
`;
}

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', middot: '·' };
/** The text as a browser shows it, entities decoded once (the rule of board-mask.mjs, which does not export it). */
function decodeOnce(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e) => {
    if (e[0] !== '#') return Object.hasOwn(NAMED, e.toLowerCase()) ? NAMED[e.toLowerCase()] : all;
    const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : '�';
  });
}
/** Compatibility forms folded (fullwidth digits), invisible marks removed, each white-space run one space. */
const readerView = (s) => s.normalize('NFKC').replace(/\p{Default_Ignorable_Code_Point}/gu, '').replace(/\s+/g, ' ');

/**
 * The last step: count the listed ids in what a reader sees of the page (the HTML, its entities decoded once, its reader view). Any count is a
 * refusal (exit 3, html null): this page does not mask. An id list that is missing, empty or not a list is a refusal too. The lines hold no id,
 * no count of hits and no page text.
 */
export function finish({ html, ids }) {
  const refuse = (line) => ({ ok: false, exit: 3, html: null, line });
  if (!Array.isArray(ids) || ids.length === 0) return refuse('tracker-page: the listed id list could not be read; no page written');
  const decoded = decodeOnce(html);
  const views = [html, decoded, readerView(decoded), readerView(html)];
  if (views.reduce((sum, v) => sum + countListed(v, ids), 0) > 0) return refuse('tracker-page: a listed id is in the page text; no page written');
  return { ok: true, exit: 0, html, line: `tracker-page: listed 0, bytes checked ${Buffer.byteLength(html)}` };
}

function primaryRoot() {
  const run = spawnSync('git', ['-C', HERE, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' });
  return run.status === 0 ? path.dirname(run.stdout.trim()) : path.resolve(HERE, '..', '..');
}

function readLanes(lanesFile, env) {
  if (lanesFile) {
    const parsed = JSON.parse(fs.readFileSync(lanesFile, 'utf8'));
    return Array.isArray(parsed) ? parsed : parsed.lanes;
  }
  const cli = (env.TRACKER_PAGE_TEST === '1' && env.LANE_CLI) || path.join(os.homedir(), '.claude', 'scripts', 'lane.mjs');
  const run = spawnSync(process.execPath, [cli, 'board', '--json'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (run.status !== 0) throw new Error('the lane board could not be read');
  return JSON.parse(run.stdout).lanes;
}

/** The listed ids, or null when they cannot be read (the caller refuses). The test seam works only with TRACKER_PAGE_TEST=1. */
function readListed(root, env) {
  if (env.TRACKER_PAGE_TEST === '1' && env.TRACKER_PAGE_LISTED_IDS) return JSON.parse(env.TRACKER_PAGE_LISTED_IDS);
  try {
    return readIdList(root);
  } catch {
    return null;
  }
}

const USAGE = 'usage: node tracker-page.mjs --out <file> [--store <file>] [--rules <file>] [--lanes-file <json>] [--ids-root <root>]';

function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => argv[++i] ?? (() => { throw new Error(`${a} needs a value`); })();
    if (a === '--out') o.out = value();
    else if (a === '--store') o.store = value();
    else if (a === '--rules') o.rules = value();
    else if (a === '--lanes-file') o.lanesFile = value();
    else if (a === '--ids-root') o.idsRoot = value();
    else throw new Error(`unknown argument ${a}`);
  }
  if (!o.out) throw new Error('--out is required');
  return o;
}

/** Runs the command. Returns the exit code. Writes the page file only when the scan passes. */
export function main(argv, env = process.env, write = (s) => process.stdout.write(`${s}\n`)) {
  let o;
  try {
    o = parseArgs(argv);
  } catch (error) {
    write(`tracker-page: ${error.message}`);
    write(USAGE);
    return 2;
  }
  let cards;
  try {
    const store = readStore(o.store ?? DEFAULT_FILE);
    const rules = loadProjectRules(o.rules ?? path.join(HERE, 'lane-projects.json'));
    cards = buildCards(readLanes(o.lanesFile, env), linesOf(store), rules);
  } catch (error) {
    write(`tracker-page: could not read the inputs: ${String(error.message).split('\n')[0]}`);
    return 2;
  }
  const projects = new Set(cards.map((c) => c.project)).size;
  write(`tracker-page: ${cards.length} ${cards.length === 1 ? 'card' : 'cards'}, ${projects} ${projects === 1 ? 'project' : 'projects'}`);
  const done = finish({ html: renderPage({ cards, asOf: asOfText(nowOf(env)) }), ids: readListed(o.idsRoot ?? primaryRoot(), env) });
  write(done.line);
  if (!done.ok) return done.exit;
  const temp = `${o.out}.tmp-${process.pid}`;
  fs.mkdirSync(path.dirname(path.resolve(o.out)), { recursive: true });
  fs.writeFileSync(temp, done.html);
  fs.renameSync(temp, o.out);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
