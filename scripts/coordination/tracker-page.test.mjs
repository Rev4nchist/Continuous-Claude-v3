/**
 * tracker-page.test -- the read-only phone page of the lane cards (card aos-tracker-b).
 *
 *   node --test scripts/coordination/tracker-page.test.mjs
 *
 * Pure tests plus the CLI on temp files. Nothing here touches the lane DB, the live plain lines file, or any page: the lanes come from a JSON
 * file, the store and rules are temp files, the output is a temp path. The listed ids below are made up. Each test names the change that breaks it.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { asOfText, buildCards, finish, nowOf, renderPage } from './tracker-page.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(HERE, 'tracker-page.mjs');
const FAKE_IDS = ['9000000123'];
const NOW = '2026-11-29T03:30:00.000Z';

const RULES = {
  projects: [
    { key: 'p-one', name: 'Project One', re: /^one-/, ids: [], tracks: [] },
    { key: 'p-two', name: 'Project Two', re: null, ids: ['special-lane'], tracks: ['trk-two'] },
  ],
};

const lane = (over) => ({ id: 'one-a', title: 'Title A', track: 'x', state: 'ready', band: 'P1', scope: 'SCOPE-MARKER', note: 'NOTE-MARKER', owner_name: 'HOLDER-MARKER', branch: 'BRANCH-MARKER', ...over });

describe('buildCards', () => {
  it('C1 a card keeps only the front fields: no scope, note, holder, branch or id leaves', () => {
    // Breaks when a card copies a whole lane row, or the page prints an id.
    const cards = buildCards([lane({})], new Map([['one-a', 'Shows the plain line.']]), RULES);
    const html = renderPage({ cards, asOf: 'as of now' });
    for (const marker of ['SCOPE-MARKER', 'NOTE-MARKER', 'HOLDER-MARKER', 'BRANCH-MARKER', 'one-a']) assert.equal(html.includes(marker), false, marker);
    assert.deepEqual(Object.keys(cards[0]).sort(), ['band', 'heading', 'kept', 'line', 'project', 'state']);
  });

  it('C2 a stored line shows; a keep row shows no line; a lane with no line says so; the title is the heading each time', () => {
    // Breaks when the line and the title swap, a keep row reads "No plain line yet", or a missing line shows the raw title as the line.
    const lanes = [lane({ id: 'one-a', title: 'Has line' }), lane({ id: 'one-b', title: 'Keeps title' }), lane({ id: 'one-c', title: 'No line' })];
    const cards = buildCards(lanes, new Map([['one-a', 'The stored line.'], ['one-b', null]]), RULES);
    const by = Object.fromEntries(cards.map((c) => [c.heading, c]));
    assert.equal(by['Has line'].line, 'The stored line.');
    assert.equal(by['Keeps title'].kept, true);
    assert.equal(by['Keeps title'].line, '');
    assert.equal(by['No line'].line, 'No plain line yet');
    assert.equal(by['No line'].kept, false);
  });

  it('C3 done lanes are left out; the rest keep their band order, P0 first, no band last', () => {
    // Breaks when a done lane shows, or the order is the database order.
    const lanes = [lane({ id: 'one-a', title: 'a', band: null }), lane({ id: 'one-b', title: 'b', band: 'P2' }), lane({ id: 'one-c', title: 'c', band: 'P0' }), lane({ id: 'one-d', title: 'd', state: 'done', band: 'P0' })];
    const cards = buildCards(lanes, new Map(), RULES);
    assert.deepEqual(cards.map((c) => c.heading), ['c', 'b', 'a']);
  });

  it('C6 a lane on track reminders is left out: its long instruction title is not a card', () => {
    // Breaks when a reminder lane (a timed nudge with an instruction title and a session handle) becomes a card (seat finding at the first publish).
    const lanes = [lane({ id: 'one-a', title: 'kept', track: 'x' }), lane({ id: 'one-r', title: 'Reminder: park the lane of session #12345678 and ...', track: 'reminders' })];
    assert.deepEqual(buildCards(lanes, new Map(), RULES).map((c) => c.heading), ['kept']);
  });

  it('C4 the project comes by the two passes: id regex or id list first, then the track, else No project', () => {
    // Breaks when the track pass runs first, or a lane with no rule gets a rule project.
    const lanes = [lane({ id: 'one-a', title: 'by regex' }), lane({ id: 'special-lane', title: 'by list', track: 'zzz' }), lane({ id: 'z-1', title: 'by track', track: 'trk-two' }), lane({ id: 'z-2', title: 'none', track: 'zzz' })];
    const by = Object.fromEntries(buildCards(lanes, new Map(), RULES).map((c) => [c.heading, c.project]));
    assert.deepEqual(by, { 'by regex': 'Project One', 'by list': 'Project Two', 'by track': 'Project Two', none: 'No project' });
  });

  it('C5 band and state read in plain words', () => {
    // Breaks when a raw state or band code reaches the page.
    const cards = buildCards([lane({ state: 'active', band: 'P0' }), lane({ id: 'one-b', title: 'b', state: 'weird', band: 'x' })], new Map(), RULES);
    assert.deepEqual([cards[0].state, cards[0].band], ['In progress', 'This week']);
    assert.deepEqual([cards[1].state, cards[1].band], ['Not started', 'Not sorted']);
  });
});

describe('renderPage', () => {
  const cards = buildCards([lane({}), lane({ id: 'z-2', title: 'None project', track: 'zzz' })], new Map(), RULES);

  it('R1 the page says Draft and carries the as-of time', () => {
    // Breaks when the draft label or the time is dropped.
    const html = renderPage({ cards, asOf: 'as of Sat 28 Nov, 21:30 CST' });
    assert.match(html, /Draft/);
    assert.match(html, /as of Sat 28 Nov, 21:30 CST/);
    assert.match(html, /<title>[^<]*Draft/);
  });

  it('R2 no script, no link out, no form, no image source: the page cannot fetch or send anything', () => {
    // Breaks when a script, a remote font, a link or a form is added.
    const html = renderPage({ cards, asOf: 'x' });
    for (const bad of [/<script/i, /https?:\/\//i, /<form/i, /<img/i, /<link/i, /<iframe/i, /\bon[a-z]+=/i, /<a\s/i]) assert.equal(bad.test(html), false, String(bad));
  });

  it('R3 a title is escaped: markup in a title shows as text', () => {
    // Breaks when a title goes into the page raw.
    const c = buildCards([lane({ title: '<b>bold</b> & "q"' })], new Map(), RULES);
    const html = renderPage({ cards: c, asOf: 'x' });
    assert.equal(html.includes('<b>bold</b>'), false);
    assert.match(html, /&lt;b&gt;bold&lt;\/b&gt; &amp; &quot;q&quot;/);
  });

  it('R4 projects group the cards in rule order with No project last, and each group shows its card count', () => {
    // Breaks when groups follow card order or No project comes first.
    const c = buildCards([lane({ id: 'z-9', title: 'n', track: 'zzz' }), lane({ id: 'special-lane', title: 't2' }), lane({ id: 'one-a', title: 't1' })], new Map(), RULES);
    const html = renderPage({ cards: c, asOf: 'x' });
    const at = (s) => html.indexOf(s);
    assert.ok(at('Project One') < at('Project Two') && at('Project Two') < at('No project'));
    assert.match(html, /Project One[^<]*<[^>]*>[^<]*1 card/);
  });

  it('R6 every project fold starts closed (Dave, 2026-11-29)', () => {
    // Breaks when a details tag carries the open attribute: the phone page opens as one long list.
    const c = buildCards([lane({ id: 'one-a', title: 't1' }), lane({ id: 'z-9', title: 'n', track: 'zzz' })], new Map(), RULES);
    const html = renderPage({ cards: c, asOf: 'x' });
    assert.equal((html.match(/<details/g) || []).length, 2);
    assert.equal(/<details[^>]*\bopen\b/.test(html), false);
  });

  it('R5 an empty list still renders a page that says so', () => {
    // Breaks when no cards gives a blank page that looks like success.
    assert.match(renderPage({ cards: [], asOf: 'x' }), /No open lanes/);
  });
});

describe('asOfText', () => {
  it('A1 the time is Chicago local, with the zone name', () => {
    // Breaks when the time is UTC or has no zone.
    assert.equal(asOfText(new Date('2026-11-29T03:30:00.000Z')), 'as of Sat 28 Nov, 21:30 CST');
  });
});

describe('finish: the listed-id scan', () => {
  const html = (body) => `<!doctype html><html><body>${body}</body></html>`;

  it('F1 a listed id in the page is exit 3 and no html comes back (a refusal, not a mask)', () => {
    // Breaks when the page is masked and passed instead of refused: the card says exit 3 when the scan finds anything.
    const r = finish({ html: html('<p>id 9000000123 here</p>'), ids: FAKE_IDS });
    assert.equal(r.ok, false);
    assert.equal(r.exit, 3);
    assert.equal(r.html, null);
  });

  it('F2 a listed id written as an HTML entity is found in the decoded text: exit 3', () => {
    // Breaks when the scan reads only the escaped source (the seat asked for this row).
    const r = finish({ html: html('<p>&#57;000000123</p>'), ids: FAKE_IDS });
    assert.equal(r.exit, 3);
    assert.equal(r.html, null);
  });

  it('F3 an unreadable id list is exit 3 and no page', () => {
    // Breaks when a failed list read lets the page through unscanned.
    for (const ids of [null, undefined, []]) {
      const r = finish({ html: html('<p>x</p>'), ids });
      assert.equal(r.exit, 3);
      assert.equal(r.html, null);
    }
  });

  it('F4 a clean page passes with a count and the same html', () => {
    // Breaks when the scan changes a clean page or reports no count.
    const page = html('<p>nothing listed</p>');
    const r = finish({ html: page, ids: FAKE_IDS });
    assert.equal(r.ok, true);
    assert.equal(r.exit, 0);
    assert.equal(r.html, page);
    assert.match(r.line, /listed 0/);
  });

  it('F5 the refusal line holds no id and no page text', () => {
    // Breaks when the line names what it found.
    const r = finish({ html: html('<p>secret 9000000123 words</p>'), ids: FAKE_IDS });
    assert.equal(/9000000123|secret/.test(r.line), false);
  });

  it('F6 a fullwidth-digit id is found in the reader view', () => {
    // Breaks when the scan skips the reader view (fullwidth digits fold to ASCII).
    const r = finish({ html: html('<p>９００００００１２３</p>'), ids: FAKE_IDS });
    assert.equal(r.exit, 3);
  });
});

describe('nowOf', () => {
  it('N1 the clock seam works only under TRACKER_PAGE_TEST=1', () => {
    // Breaks when an env variable can fake the as-of time on a real run.
    assert.equal(nowOf({ TRACKER_PAGE_TEST: '1', TRACKER_PAGE_NOW: NOW }).toISOString(), NOW);
    assert.notEqual(nowOf({ TRACKER_PAGE_NOW: NOW }).toISOString(), NOW);
    assert.notEqual(nowOf({ TRACKER_PAGE_TEST: '0', TRACKER_PAGE_NOW: NOW }).toISOString(), NOW);
  });
});

describe('the command line', () => {
  const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tracker-page-'));
  const env = { ...process.env, TRACKER_PAGE_TEST: '1', TRACKER_PAGE_NOW: NOW, TRACKER_PAGE_LISTED_IDS: JSON.stringify(FAKE_IDS) };
  const setup = (lanes, store = { version: 1, lines: {} }) => {
    const dir = tmp();
    const files = { dir, lanes: path.join(dir, 'lanes.json'), store: path.join(dir, 'lines.json'), rules: path.join(dir, 'rules.json'), out: path.join(dir, 'page.html') };
    fs.writeFileSync(files.lanes, JSON.stringify({ lanes }));
    fs.writeFileSync(files.store, JSON.stringify(store));
    fs.writeFileSync(files.rules, JSON.stringify({ projects: [{ key: 'p-one', name: 'Project One', idRe: '^one-' }] }));
    return files;
  };
  const run = (f, extra = []) => spawnSync(process.execPath, [CLI, '--lanes-file', f.lanes, '--store', f.store, '--rules', f.rules, '--out', f.out, ...extra], { encoding: 'utf8', env });

  it('X1 a clean run writes the page, prints the count first and no lane text, and exits 0', () => {
    // Breaks when the count line is missing (a vacuous pass) or stdout carries a title.
    const f = setup([lane({ title: 'Visible title' })], { version: 1, lines: { 'one-a': { hash: 'x', line: 'The stored line.', at: 'x', by: 'batch' } } });
    const r = run(f);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout.split('\n')[0], /^tracker-page: 1 card\b/);
    assert.equal(r.stdout.includes('Visible title'), false);
    const page = fs.readFileSync(f.out, 'utf8');
    assert.match(page, /Visible title/);
    assert.match(page, /The stored line\./);
    assert.match(page, /as of Sat 28 Nov, 21:30 CST/);
  });

  it('X2 a listed id in a title is exit 3 and no page file', () => {
    // Breaks when the planted id reaches the file or the file is written before the scan.
    const f = setup([lane({ title: 'Fix 9000000123 now' })]);
    const r = run(f);
    assert.equal(r.status, 3, r.stdout + r.stderr);
    assert.equal(fs.existsSync(f.out), false);
    assert.equal(/9000000123|Fix /.test(r.stdout + r.stderr), false);
  });

  it('X3 a listed id in a stored plain line is exit 3 and no page file', () => {
    // Breaks when only titles are scanned.
    const f = setup([lane({ title: 'T' })], { version: 1, lines: { 'one-a': { hash: 'x', line: 'Mentions 9000000123 here.', at: 'x', by: 'batch' } } });
    const r = run(f);
    assert.equal(r.status, 3, r.stdout + r.stderr);
    assert.equal(fs.existsSync(f.out), false);
  });

  it('X4 an id list that cannot be read is exit 3 and no page', () => {
    // Breaks when the CLI renders without the scan: no seam, and a root with no list files.
    const f = setup([lane({ title: 'T' })]);
    const r = spawnSync(process.execPath, [CLI, '--lanes-file', f.lanes, '--store', f.store, '--rules', f.rules, '--out', f.out, '--ids-root', f.dir], { encoding: 'utf8', env: { ...process.env, TRACKER_PAGE_TEST: '', TRACKER_PAGE_LISTED_IDS: '' } });
    assert.equal(r.status, 3, r.stdout + r.stderr);
    assert.equal(fs.existsSync(f.out), false);
  });

  it('X5 a failed scan leaves an older page file as it was', () => {
    // Breaks when exit 3 deletes or overwrites the last good page.
    const f = setup([lane({ title: 'Fix 9000000123 now' })]);
    fs.writeFileSync(f.out, 'OLD PAGE');
    const r = run(f);
    assert.equal(r.status, 3);
    assert.equal(fs.readFileSync(f.out, 'utf8'), 'OLD PAGE');
  });

  it('X6 LANE_CLI is ignored when TRACKER_PAGE_TEST is not 1', () => {
    // Breaks when the board read takes LANE_CLI from the environment with no test gate (the finding of PR 808).
    const dir = tmp();
    const marker = path.join(dir, 'ran.txt');
    const cli = path.join(dir, 'fake-lane.mjs');
    fs.writeFileSync(cli, `import * as fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(marker)}, 'ran');\nconsole.log(JSON.stringify({ lanes: [] }));\n`);
    const e = { ...process.env, LANE_CLI: cli };
    delete e.TRACKER_PAGE_TEST;
    spawnSync(process.execPath, [CLI, '--store', path.join(dir, 'l.json'), '--out', path.join(dir, 'p.html')], { encoding: 'utf8', env: e });
    assert.equal(fs.existsSync(marker), false);
  });

  it('X7 LANE_CLI works under TRACKER_PAGE_TEST=1', () => {
    // Breaks when the gate removes the seam for tests too.
    const dir = tmp();
    const marker = path.join(dir, 'ran.txt');
    const cli = path.join(dir, 'fake-lane.mjs');
    fs.writeFileSync(cli, `import * as fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(marker)}, 'ran');\nconsole.log(JSON.stringify({ lanes: [] }));\n`);
    spawnSync(process.execPath, [CLI, '--store', path.join(dir, 'l.json'), '--out', path.join(dir, 'p.html')], { encoding: 'utf8', env: { ...process.env, LANE_CLI: cli, TRACKER_PAGE_TEST: '1', TRACKER_PAGE_LISTED_IDS: JSON.stringify(FAKE_IDS) } });
    assert.equal(fs.existsSync(marker), true);
  });

  it('X8 a store that does not parse is exit 2 and no page, never an empty page that looks fine', () => {
    // Breaks when a broken plain line file reads as no lines and the page goes out with "No plain line yet" everywhere.
    const f = setup([lane({ title: 'T' })]);
    fs.writeFileSync(f.store, '{not json');
    const r = run(f);
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.equal(fs.existsSync(f.out), false);
  });

  it('X9 the command needs --out', () => {
    // Breaks when a run with no target writes into the working folder.
    const f = setup([lane({ title: 'T' })]);
    const r = spawnSync(process.execPath, [CLI, '--lanes-file', f.lanes, '--store', f.store, '--rules', f.rules], { encoding: 'utf8', env });
    assert.equal(r.status, 2);
  });
});
