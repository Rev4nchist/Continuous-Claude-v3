import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { register } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { buildHome } from '../src/lib/home-items';
import { centralTime } from '../src/lib/home-sentence';
import type { HomeFacts, HomeLandAsk, HomeRead, HomeSources, HomeStall, HomeTyped, HomeView, TapAnswer } from '../src/lib/home-types';
import { maskString } from '../src/lib/listed-id-mask';
import { askSince, noteOf } from '../src/server/queries/home-lane-asks';
import type { StateFiles, StateSnapshot } from '../src/server/sources/state-files';
import { readAnswers, readTapLog, readTapSources } from '../src/server/sources/tap-log';
import { COMMENT, IDS, IDS_WITH_WORD, PR, WORD_ID } from './listed-id-fixtures';

/**
 * Card app-home-page, step 2: small tests of the builder for the parts that the contract does not name (home-items.spec.ts and home-sentence.spec.ts hold its
 * list). PURE: no server, no database.
 *
 * Ways it can fail (one test each):
 *   1 a park that is over still counts as a note, so a mark looks new; or the note of a state change is not seen
 *   2 the tap log is read through a link, a cut line is read as a row, or a missing log reads as "no answer"
 *   3 a line of a section has the wrong words for one, or calls 79.9 percent a warning, or shows a lease end as news
 *   4 a listed number of a pull request goes out in the id, the sentence or the address
 *   5 a path, a key or a full session id that a source let through goes out
 *   6 a lane mark goes to a newer ask of its session, or an old mark is lost in an ask
 *   7 a listed word goes out because the code wrote a colon beside it before the mask
 * Section 11 of the contract, after the two reviews (the point of the section in brackets):
 *   8 (1) a short listed number goes out in an id that the seat typed, because the mask asks for a "#" before it
 *   9 (2) a cut leaves the first digits of a listed number, which no mask knows any more
 *   10 (3) the hash of an id tells which path or key stood in the text
 *   11 (4) a dialog that is open for more than 10 minutes is lost, or one of a session that has ended stays
 *   12 (4) a dialog flag of yesterday is lost, or counts as a question of now
 *   13 (5) an empty folder, or a session that nobody looked up, reads as "no question"
 *   14 (6) an answer closes a question that was asked again after it
 *   15 (7) an answer closes the row of a pull request that is too new for the feed
 *   16 (8) a land that got stuck after his answer shows nowhere
 *   17 (10) a time of last week reads as one of this week
 *   18 (11) the number of last week stands for this week
 *   19 (12) a source goes away and the server log says nothing, or says it on every read, or says more than the name and the class
 *   20 one of these rules holds in its own function, and the read of all sources does not use it
 */

const NOW = Date.parse('2026-12-24T22:54:00.000Z'); // 16:54 Central, a Thursday
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const ok = <T>(value: T, patch: { partial?: boolean; atMs?: number } = {}): HomeRead<T> => ({ ok: true, value, atMs: NOW, partial: false, ...patch });
const plain = (text: string): string => text;

const FACTS: HomeFacts = {
  lanes: ok({ boards: 1, inProgress: 9, next: 3, blocked: 4, later: 138 }), sessions: ok({ live: 9, working: 1, quiet: 7 }), pulls: ok({ open: 0, landedToday: null }),
  seat: ok({ live: true, unread: 0, compactsIn24h: 1 }), projects: ok({ total: 12, open: 2, done: 5, noEnd: 1 }), spend: ok({ weekPct: 79.9, resetsAtMs: NOW + DAY }), clock: ok([]),
};
const sources = (patch: Partial<HomeSources> = {}, facts: Partial<HomeFacts> = {}): HomeSources => ({
  nowMs: NOW, feedRepo: 'rev4nchist/continuous-claude-v3', asks: ok([]), dialogs: ok([]), laneAsks: ok([]), typed: ok([]), olderTyped: null, finish: ok([]), pulls: ok([]), landAsks: ok([]),
  pullListWhole: true, pullTimeKnown: true, taps: ok([]), reminders: ok([]), stalls: ok([]), silent: [], facts: { ...FACTS, ...facts }, ...patch,
});
const lines = (facts: Partial<HomeFacts>) => Object.fromEntries(buildHome(sources({}, facts), plain).sections.map(({ key, line, state }) => [key, `${state}: ${line}`]));

test('1 a park counts as a note only while the lane is parked, and a state change carries its note', () => {
  const change = { kind: 'state_changed', body: 'card -> blocked (WAITS ON: Dave picks a name)', state: 'blocked', reason: null, parked: false };
  const park = { kind: 'state_changed', body: 'card parked until 18:00: WAITS ON: Dave', state: 'review', reason: 'WAITS ON: Dave picks a day', parked: true };
  expect([noteOf(change, 'card', false), noteOf(park, 'card', true), noteOf(park, 'card', false)]).toEqual(['WAITS ON: Dave picks a name', 'WAITS ON: Dave picks a day', null]);
  expect([noteOf({ ...change, body: 'card -> blocked (released)' }, 'card', false), noteOf({ ...change, body: 'card -> active' }, 'card', false)]).toEqual([null, null]);
  expect(askSince('x', [], () => 'x', false), 'no note at all: the age is not known').toEqual({ sinceMs: null, atLeast: false });
});

test('2 the tap log is read from its end, and a log that is not there is a failed read', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agentic-os-taps-'));
  try {
    const file = join(dir, 'taps.jsonl');
    const row = (pr: number) => JSON.stringify({ v: 1, kind: 'tap', at: '2026-12-24T22:00:00.000Z', step: 'land', repo: 'Rev4nchist/Continuous-Claude-v3', pr, head: 'A'.repeat(40), label: 'Land' });
    writeFileSync(file, `${row(1)}\n${row(2)}\n${row(3)}\n`);
    expect((await readTapLog(file)).map(({ pr }) => pr)).toEqual([1, 2, 3]);
    expect((await readTapLog(file, row(1).length * 2)).map(({ pr, head, repo }) => [pr, head, repo])).toEqual([[3, 'a'.repeat(40), 'rev4nchist/continuous-claude-v3']]);
    await expect(readTapLog(join(dir, 'none.jsonl'))).rejects.toThrow();
    await expect(readTapLog(dir)).rejects.toThrow('no plain file');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('3 the plain lines: one and many, the 80 percent line, and what is no news on the clock', () => {
  expect(lines({})).toEqual({
    lanes: 'plain: 9 in progress', sessions: 'plain: 9 live', pulls: 'plain: none open', seat: 'plain: live, 0 unread', projects: 'plain: 1 has no end set', spend: 'plain: 79% of the week used', clock: 'plain: nothing planned',
  });
  const clock = ok([{ kind: 'lease-end' as const, label: 'a', atMs: NOW + MIN }, { kind: 'feed-refresh' as const, label: 'b', atMs: NOW + 2 * MIN }, { kind: 'job' as const, label: 'c', atMs: NOW + DAY }, { kind: 'park-end' as const, label: 'd', atMs: NOW - MIN }]);
  expect(lines({ spend: ok({ weekPct: 80, resetsAtMs: null }), projects: ok({ total: 1, open: 2, done: 0, noEnd: 0 }), clock, seat: ok({ live: false, unread: null, compactsIn24h: 0 }), lanes: { ok: false, lastOkMs: NOW - DAY }, pulls: { ok: false, lastOkMs: null } })).toMatchObject({
    spend: 'stall: 80% of the week used', projects: 'plain: 2 open', clock: 'plain: Fri 16:54, a scheduled job', seat: 'plain: not live, unread not checked', lanes: 'not_checked: not checked since Wed 16:54', pulls: 'not_checked: not checked yet',
  });
});

test('4 a listed number of a pull request does not go out in the id, the sentence or the address', () => {
  const mask = (text: string): string => maskString(text, IDS).text;
  const pull = { pr: Number(PR), head: 'a1b2c3d4'.repeat(5), draft: false, ready: true, lane: null, branch: null };
  const ask = { repo: 'rev4nchist/continuous-claude-v3', pr: Number(PR), head: pull.head, atMs: NOW - 60 * MIN };
  const typed = { id: `review:${PR}`, text: 'Pick a review.', recommend: null, kind: null, when: null, condition: null, untilMs: null };
  const view = buildHome(sources({ pulls: ok([pull]), landAsks: ok([ask]), typed: ok([typed]) }), mask);
  const items = view.groups.flatMap((group) => group.items);
  expect(items.map(({ id, sentence, opens }) => [id, sentence, opens])).toEqual([['land:masked-id', 'Pull request masked-id: ready to merge', null], ['review:masked-id', 'Pick a review.', null]]);
  expect(JSON.stringify(view)).not.toContain(PR);
  expect(view.sections.flatMap((section) => section.items).sort()).toEqual(items.map(({ id }) => id).sort());
});

test('5 a path, a key and a full session id do not go out, whatever the source let through', () => {
  const text = 'Read C:\\Users\\someone\\secret.txt of 5e5e5e5e-0000-4000-8000-0123456789ab with sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789';
  const view = JSON.stringify(buildHome(sources({ finish: ok([{ id: 'one', question: text, recommend: text }]), typed: ok([{ id: 'todo:x', text, recommend: null, kind: null, when: null, condition: text, untilMs: null }]) }), plain));
  expect(view).toContain('Read ');
  for (const part of ['someone', '0123456789ab', 'sk-ant-api03']) expect(view).not.toContain(part);
});

test('6 a lane mark goes to the oldest ask of its holder, and an old mark stands alone', () => {
  const ask = (text: string, minutes: number) => ({ sid8: 'aaaa1111', session: 'lion', project: 'x', text, recommend: null, sinceMs: NOW - minutes * MIN, lastSignMs: NOW });
  const mark = (lane: string, days: number) => ({ board: 'x', lane, title: `Card ${lane}`, ask: 'Dave picks', sinceMs: NOW - days * DAY, atLeast: false, holderSid8: 'aaaa1111' });
  const view = buildHome(sources({ asks: ok([ask('new', 5), ask('first', 50)]), laneAsks: ok([mark('young', 1), mark('old', 8)]) }), plain);
  const [question, old] = [view.groups[0].items, view.groups[4].items];
  expect(question.map(({ sentence, detail, answer_in }) => [sentence, detail, answer_in])).toEqual([
    ['first', 'Lane x/young, Card young: Dave picks', { name: 'lion', handle: 'aaaa1111' }], ['new', null, { name: 'lion', handle: 'aaaa1111' }],
  ]);
  expect(old.map(({ id }) => id)).toEqual(['lane:x/old']);
});

test('7 a listed word id does not go out beside a colon that the code writes', () => {
  // Breaks when the code joins a raw text or an id with ":" and masks after it: the matcher takes a word with a colon at its side for a part of a longer key.
  const mark = (lane: string, holderSid8: string | null) => ({ board: 'x', lane, title: `Card ${WORD_ID}`, ask: 'Dave picks', sinceMs: NOW - DAY, atLeast: false, holderSid8 });
  const view = buildHome(sources({
    asks: ok([{ sid8: 'aaaa1111', session: 'lion', project: 'x', text: 'Which one?', recommend: null, sinceMs: NOW, lastSignMs: NOW }]), laneAsks: ok([mark('held', 'aaaa1111'), mark('free', null)]),
    typed: ok([{ id: `todo:${WORD_ID}`, text: 'Look at it.', recommend: null, kind: null, when: null, condition: null, untilMs: null }]), finish: ok([{ id: WORD_ID, question: 'Old one?', recommend: null }]),
    reminders: ok([{ board: WORD_ID, lane: 'pass', title: 'Renew', dueMs: NOW }]), stalls: ok([{ kind: 'lease-ran-out', subject: WORD_ID, board: null, sentence: 'It stands.', certainty: 'sure', sinceMs: NOW }]),
  }), (text) => maskString(text, IDS_WITH_WORD).text);
  const items = view.groups.flatMap((group) => group.items);
  expect(items.map(({ id, sentence, opens }) => [id.replace(/^(ask:.*:).*/, '$1hash'), sentence, opens !== null])).toEqual([
    ['ask:aaaa1111:hash', 'Which one?', true], ['lane:x/free', 'Card masked-id: Dave picks', true], ['remind:masked-id/pass', 'Reminder: Renew', false], ['todo:masked-id', 'Look at it.', false],
    ['stall:lease-ran-out:masked-id', 'masked-id: It stands.', false], ['finish:masked-id', 'Old one?', false],
  ]);
  expect(JSON.stringify(view)).not.toContain(WORD_ID);
});

// ---------------------------------------------------------------- section 11 of the contract: what could vanish, and what could go out

const typedRow = (patch: Partial<HomeTyped>): HomeTyped => ({ id: 'todo:x', text: 'Look at it.', recommend: null, kind: null, when: null, condition: null, untilMs: null, ...patch });
const itemsOf = (view: HomeView) => view.groups.flatMap((group) => group.items);
const placeOf = (view: HomeView, id: string): string => view.groups.find((group) => group.items.some((item) => item.id === id))?.key ?? 'gone';
const HOUR = 60 * MIN;
const REPO = 'rev4nchist/continuous-claude-v3';
const HEAD = 'a1b2c3d4'.repeat(5);
const tap = (patch: Partial<TapAnswer> = {}): TapAnswer => ({ step: 'land', repo: REPO, pr: 17, head: HEAD, label: 'Land', atMs: NOW - HOUR, ...patch });
const pull = (pr: number) => ({ pr, head: HEAD, draft: false, ready: true, lane: null, branch: `card/${pr}` });
const landPr = (pr: number, patch: Partial<HomeLandAsk> = {}): HomeLandAsk => ({ repo: REPO, pr, head: HEAD, atMs: NOW - HOUR, ...patch });

/** `server-only` exists only in a Next server build. Here it is an empty module, so that the real readers load in plain Node. */
const withServerFiles = (): void => {
  register(`data:text/javascript,${encodeURIComponent("export const resolve = (name, context, next) => (name === 'server-only' ? { url: 'data:text/javascript,', shortCircuit: true } : next(name, context));")}`);
};
/** Runs with other environment values and an own temp folder, and puts both back. */
async function withEnv<T>(names: Record<string, string>, run: (dir: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'agentic-os-home-'));
  const kept = Object.fromEntries(Object.keys(names).map((name) => [name, process.env[name]]));
  for (const [name, value] of Object.entries(names)) process.env[name] = value.replace('<dir>', dir);
  try {
    return await run(dir);
  } finally {
    for (const [name, value] of Object.entries(kept)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    rmSync(dir, { recursive: true, force: true });
  }
}

test('8 a short listed number does not go out in an id that the seat typed', () => {
  // Breaks when a typed id gets the plain mask: "fix-4242" has no "#", so the matcher takes the number for any count.
  const ids = [`fix-${PR}`, `todo:${PR}-b`, `review:${PR}`, 'fix-17'];
  const view = buildHome(sources({ typed: ok(ids.map((id) => typedRow({ id }))) }), (text) => maskString(text, IDS).text);
  expect(Object.fromEntries(itemsOf(view).map(({ id, opens }) => [id, opens !== null]))).toEqual({ 'fix-masked-id': false, 'todo:masked-id-b': false, 'review:masked-id': false, 'fix-17': true });
});

test('9 a cut inside a number takes the whole number away', async () => {
  // Breaks when clip of state-files.ts or cleanName of identity-names.ts cuts by length alone. A run with no digit is a word, and it is cut as before.
  withServerFiles();
  const { readStateFiles } = await import('../src/server/sources/state-files');
  const { cleanName } = await import('../src/server/sources/identity-names');
  const before = 'word '.repeat(46);
  const texts = [`${before}PR ${COMMENT} and more words`, `${before}sha 12ab:cdef99 and more words`, `${before}see abcdefabcdef and more words`, `${before}PR 17 is short`];
  const read = await withEnv({ AGENTIC_OS_STATE_DIR: '<dir>' }, async (dir) => {
    writeFileSync(join(dir, 'one.json'), JSON.stringify({ sessionId: 'one', at: NOW, brief: { ask: texts.map((text) => ({ kind: 'question', text })) } }));
    return (await readStateFiles(NOW)).snapshots[0].brief?.ask.map(({ text }) => text.slice(before.length));
  });
  expect(read).toEqual(['PR ...', 'sha ...', 'see abc...', 'PR 17 i...']);
  expect([cleanName(`Number ${COMMENT}00`), cleanName(`Chart 17 builder and more`), cleanName(`${COMMENT}${COMMENT}`)]).toEqual(['Number', 'Chart 17 builder', null]);
});

test('10 the hash of an id is made from the cleaned text', () => {
  // Breaks when the id is the hash of the masked text alone: two texts that look the same then have two ids, and the id tells which path stood there.
  const ask = (path: string) => ({ sid8: 'aaaa1111', session: 'lion', project: 'x', text: `Read ${path} now?`, recommend: null, sinceMs: NOW, lastSignMs: NOW });
  const idsOf = (path: string) => itemsOf(buildHome(sources({ asks: ok([ask(path)]), typed: ok([typedRow({ id: 'typed:00000000', text: `Open ${path}` })]) }), plain)).map(({ id }) => id);
  expect(idsOf('C:\\Users\\someone\\a.txt')).toEqual(idsOf('C:\\Users\\another\\b.txt'));
});

type Fact = { row: boolean; ended: boolean; projectKey: string | null; lastSignMs: number | null };
const shot = (sessionId: string, patch: Partial<StateSnapshot> = {}): StateSnapshot => ({ sessionId, at: NOW - MIN, endedAt: null, chip: null, step: null, brief: null, cache: null, hud: null, ...patch }) as StateSnapshot;
const files = (snapshots: StateSnapshot[], stats: Partial<StateFiles['stats']> = {}): StateFiles =>
  ({ snapshots, stats: { dir: 'd', filesSeen: snapshots.length, unreadable: 0, oversize: 0, tooMany: 0, dirUnreadable: false, recent: { unreadable: 0, oversize: 0, tooMany: 0 }, ...stats } });
const live: Fact = { row: true, ended: false, projectKey: 'made-up-app', lastSignMs: NOW - MIN };
const dialogStep = (startedAt: number) => ({ tool: 'AskUserQuestion', label: '', startedAt });
const brief = (ask: string[], updatedAt = NOW - HOUR) => ({ title: null, goal: null, goalSource: null, stopAt: null, plan: [], proofs: [], decisions: [], updatedAt, ask: ask.map((text) => ({ kind: 'question', text, recommend: null, answered: false, source: 'brief_set' })) }) as unknown as StateSnapshot['brief'];

test('11 a dialog flag stands until its session has ended, and is only sure while the file is young', async () => {
  // Breaks when the flag ends after 10 minutes (an open dialog writes nothing), when the end of the session is not seen, or when an old file still says "sure".
  const { sessionWaits, toDialogs } = await import('../src/lib/home-sessions');
  const id = (n: number) => `${n}${n}${n}${n}aaaa-0000-4000-8000-000000000000`;
  const shots = [
    shot(id(1), { step: dialogStep(NOW - 5 * MIN) }), shot(id(2), { step: dialogStep(NOW - 3 * HOUR), at: NOW - 3 * HOUR }), shot(id(3), { chip: 'waiting-on-dave', at: NOW - 2 * HOUR }),
    shot(id(4), { step: dialogStep(NOW - 5 * MIN), endedAt: NOW }), shot(id(5), { step: dialogStep(NOW - 5 * MIN) }), shot(id(6), { step: { tool: 'Bash', label: '', startedAt: NOW } }),
    shot(id(7), { chip: 'waiting-on-dave', brief: brief(['Which color?']) }), shot(id(8), { step: dialogStep(NOW - 5 * MIN) }),
  ];
  const facts = new Map<string, Fact>(shots.map(({ sessionId }) => [sessionId, live]));
  facts.set(id(5), { ...live, ended: true });
  facts.set(id(8), { row: false, ended: false, projectKey: null, lastSignMs: null });
  const waits = sessionWaits(files(shots), facts, NOW);
  const flags = toDialogs(waits?.sessions ?? [], new Map([[id(1), 'lion']]));
  expect(flags.map(({ sid8, session, certainty, sinceMs, project }) => [sid8, session, certainty, (NOW - (sinceMs ?? 0)) / MIN, project])).toEqual([
    ['1111aaaa', 'lion', 'sure', 5, 'made-up-app'], ['2222aaaa', null, 'guessed', 180, 'made-up-app'], ['3333aaaa', null, 'guessed', 120, 'made-up-app'],
    ['8888aaaa', null, 'sure', 5, null],
  ]);
});

test('12 a dialog flag of more than 24 hours is an old mark', () => {
  // Breaks when the flag falls away with its age, or when the group "old" does not say that its flags were not read.
  const flag = (sid8: string, hours: number) => ({ sid8, session: 's', project: null, certainty: 'guessed' as const, sinceMs: NOW - hours * HOUR, questions: null });
  const view = buildHome(sources({ dialogs: ok([flag('aaaa1111', 24), flag('bbbb2222', 25)]) }), plain);
  expect([placeOf(view, 'dialog:aaaa1111'), placeOf(view, 'dialog:bbbb2222')]).toEqual(['question', 'old']);
  expect(buildHome(sources({ dialogs: { ok: false, lastOkMs: null } }), plain).groups.map(({ key, state }) => [key, state]).filter(([, state]) => state !== 'ok')).toEqual([['question', 'part'], ['old', 'part']]);
});

test('13 an empty folder proves nothing, and a session that the database does not know still asks', async () => {
  // Breaks when no file reads as "no question", when a session with no row is dropped, or when a session that nobody looked up leaves the read whole.
  const { olderFiles, sessionWaits, toAsks } = await import('../src/lib/home-sessions');
  expect([sessionWaits(files([]), new Map(), NOW), sessionWaits(files([shot('a')], { dirUnreadable: true }), new Map(), NOW)]).toEqual([null, null]);
  const shots = [shot('aaaa1111-x', { brief: brief(['Known?', 'Second?']) }), shot('bbbb2222-x', { brief: brief(['No row?']) }), shot('cccc3333-x', { brief: brief(['Ended?']) }), shot('dddd4444-x', { brief: brief(['Ended in its file?'], NOW - DAY), at: NOW - DAY, endedAt: NOW - DAY })];
  const noRow: Fact = { row: false, ended: false, projectKey: null, lastSignMs: null };
  const facts = new Map<string, Fact>([['aaaa1111-x', { ...live, lastSignMs: NOW }], ['bbbb2222-x', noRow], ['cccc3333-x', { ...live, ended: true }], ['dddd4444-x', noRow]]);
  const known = sessionWaits(files(shots), facts, NOW);
  expect(toAsks(known?.sessions ?? [], new Map()).map(({ text, project, session, sinceMs, lastSignMs }) => [text, project, session, sinceMs, lastSignMs])).toEqual([
    ['Known?', 'made-up-app', null, NOW - HOUR, NOW], ['Second?', 'made-up-app', null, NOW - HOUR, NOW], ['No row?', null, null, NOW - HOUR, NOW - MIN],
  ]);
  expect(known?.partial).toBe(false);
  facts.delete('aaaa1111-x');
  const unknown = sessionWaits(files(shots), facts, NOW);
  expect([unknown?.partial, toAsks(unknown?.sessions ?? [], new Map()).length], 'not looked up: it still asks, and the read is partial').toEqual([true, 3]);
  expect(sessionWaits(files([shot('a')], { recent: { unreadable: 0, oversize: 0, tooMany: 1 } }), new Map([['a', live]]), NOW)?.partial).toBe(true);
  expect([files([]), files([], { tooMany: 1 }), files([], { tooMany: 266 })].map(({ stats }) => olderFiles(stats))).toEqual([[], ['1 older session file'], ['266 older session files']]);
});

test('14 an answer closes nothing when the question was asked again after it', async () => {
  // Breaks when the store of the open offers is not read, when a closed or an older offer counts, or when a store that cannot be read passes as "no offer".
  const { readAnswers } = (await import('../src/server/sources/tap-log')) as unknown as { readAnswers: (paths: { log: string; store: string }) => Promise<{ rows: TapAnswer[]; partial: boolean }> };
  const at = (ms: number) => new Date(ms).toISOString();
  const line = (pr: number) => JSON.stringify({ v: 1, kind: 'tap', at: at(NOW - HOUR), step: 'land', repo: 'Rev4nchist/Continuous-Claude-v3', pr, head: HEAD, label: 'Keep open' });
  const offer = (pr: number, patch: object = {}) => ({ step: 'land', key: `Rev4nchist/Continuous-Claude-v3#${pr}`, head: HEAD.toUpperCase(), at: at(NOW - MIN), open: true, ...patch });
  const offers = [offer(1), offer(2, { open: false }), offer(3, { at: at(NOW - DAY) }), offer(4, { head: 'f'.repeat(40) }), offer(5, { step: 'review' }), offer(6, { at: 'no time' }), offer(7, { key: 'Rev4nchist/Continuous-Claude-v3#7!pick:x' })];
  await withEnv({}, async (dir) => {
    const [log, store] = [join(dir, 'taps.jsonl'), join(dir, 'store.json')];
    writeFileSync(log, [1, 2, 3, 4, 5, 6, 7, 8].map((pr) => `${line(pr)}\n`).join(''));
    writeFileSync(store, JSON.stringify({ version: 1, offers: Object.fromEntries(offers.map((one, i) => [i, one])), decisions: {}, misses: {} }));
    const read = await readAnswers({ log, store });
    expect([read.rows.map(({ pr }) => pr), read.partial]).toEqual([[2, 3, 4, 5, 8], false]);
    for (const broken of ['{', '[]', '{"version":1,"offers":[]}', '{"version":2,"offers":{}}']) {
      writeFileSync(store, broken);
      expect((await readAnswers({ log, store })).partial, broken).toBe(true);
    }
    expect(await readAnswers({ log, store: join(dir, 'none.json') })).toMatchObject({ partial: true });
    await expect(readAnswers({ log: join(dir, 'none.jsonl'), store })).rejects.toThrow();
  });
});

test('15 an answer that is newer than the feed closes no row of a pull request that the feed does not hold', () => {
  // Breaks when "gone from the feed" does not look at the time of the feed: a pull request that was opened after the export is not in it yet.
  const place = (atMs: number) => placeOf(buildHome(sources({ typed: ok([typedRow({ id: 'review:17', kind: 'question' })]), pulls: ok([], { atMs: NOW - 10 * MIN }), taps: ok([tap({ step: 'review', atMs })]) }), plain), 'review:17');
  // The export reads its list first and writes its time at the end, up to 7 minutes later.
  expect([18, 16, 11, 5].map((minutes) => place(NOW - minutes * MIN))).toEqual(['gone', 'question', 'question', 'question']);
});

test('16 a green pull request that he has answered and that still stands open is a stall', () => {
  // Breaks when pr-green never becomes an item, when it stands beside the merge item, or when its line says that a check failed.
  const green = (pr: number): HomeStall => ({ kind: 'pr-green', subject: `PR ${pr}`, board: null, sentence: 'Ready and not landed.', certainty: 'guessed', sinceMs: NOW - HOUR });
  const view = buildHome(sources({ pulls: ok([pull(17), pull(18)]), landAsks: ok([landPr(18)]), taps: ok([tap({ label: 'Land now' })]), stalls: ok([green(17), green(18), green(19)]) }), plain);
  expect(itemsOf(view).map(({ id, section, opens }) => [id, section, opens?.ref])).toEqual([['land:18', 'pulls', '18'], ['stall:pr-green:PR 17', 'pulls', '17']]);
  expect(view.sections.find(({ key }) => key === 'pulls')?.line).toBe('1 ready to merge, 1 stuck');
  expect(itemsOf(buildHome(sources({ pulls: { ok: false, lastOkMs: null }, taps: ok([tap({ label: 'Land now' })]), stalls: ok([green(17)]) }), plain)), 'an unread feed holds nothing').toEqual([]);
  // The feed is up to 15 minutes old: a land that worked after its last read still stands open in it.
  const landing = (minutes: number) => itemsOf(buildHome(sources({ pulls: ok([pull(17)], { atMs: NOW - 10 * MIN }), taps: ok([tap({ label: 'Land now', atMs: NOW - minutes * MIN })]), stalls: ok([green(17)]) }), plain)).length;
  expect([landing(5), landing(16), landing(18)], 'an answer that is newer than the list of the feed proves no stuck land').toEqual([0, 0, 1]);
});

test('21 an answer of more than 7 days ago closes nothing while the pull request stands open at that head', () => {
  // Breaks when an old answer counts for ever: the store forgets an open offer after 7 days, so nothing says any more that the question was asked again.
  const at = (days: number) => itemsOf(buildHome(sources({
    pulls: ok([pull(17), pull(18)]), landAsks: ok([landPr(17, { atMs: NOW - 6 * DAY - HOUR }), landPr(18)]),
    typed: ok([typedRow({ id: 'review:18', kind: 'question' })]), taps: ok([tap({ label: 'Land now', atMs: NOW - days * DAY }), tap({ step: 'review', pr: 18, atMs: NOW - days * DAY })]),
    stalls: ok([{ kind: 'pr-green', subject: 'PR 17', board: null, sentence: 'Ready and not landed.', certainty: 'guessed', sinceMs: NOW - HOUR }]),
  }), plain)).map(({ id }) => id).sort();
  expect([at(6), at(8)]).toEqual([['land:18', 'stall:pr-green:PR 17'], ['land:17', 'land:18', 'review:18']]);
});

test('17 a time more than 6 days away has its date', () => {
  // Breaks when only the weekday stands there: "Thu 16:54" of last week reads as today.
  expect([0, 1, 6, 7, 21, -7].map((days) => centralTime(NOW - days * DAY, NOW))).toEqual(['16:54', 'Wed 16:54', 'Fri 16:54', '17 Dec 16:54', '3 Dec 16:54', '31 Dec 16:54']);
  expect(centralTime(Date.parse('2026-09-08T14:05:00Z'), NOW)).toBe('8 Sep 09:05');
});

test('18 a spend reading from before the last weekly reset is not checked', async () => {
  // Breaks when the number of last week stands for this week, or when a reading with no reset time passes as one of this week.
  const { weekOf } = await import('../src/lib/home-sessions');
  const reading = (percentUsed: number, resetsAtMs: number | null, lastUsedAt = NOW - HOUR) => shot('a', { cache: { lastUsedAt, resumed: false } as StateSnapshot['cache'], hud: { costUsd: 1, limits: [{ kind: 'seven_day', percentUsed, resetsAtMs }] } });
  const read = (one: StateSnapshot, ids = ['a']) => weekOf([one], new Set(ids), NOW);
  expect(read(reading(33, NOW + DAY))).toEqual({ value: { weekPct: 33, resetsAtMs: NOW + DAY }, atMs: NOW - HOUR });
  expect([read(reading(97, NOW - MIN)), read(reading(97, NOW)), read(reading(97, null))]).toEqual(Array(3).fill({ value: null, atMs: NOW - HOUR }));
  expect([read(reading(33, NOW + DAY), []), read(shot('a'))], 'no live session, no reading').toEqual([null, null]);
});

test('19 the server log gets one line when a source goes away, with its name and the class of the error', async () => {
  // Breaks when each poll writes a line, when the first read after a start writes one, or when a message or a path goes into the log.
  const { createReadMemory } = await import('../src/lib/home-reads');
  const lines: string[] = [];
  const { readOf } = createReadMemory((line: string) => lines.push(line));
  const bad = new TypeError('cannot read C:\\Users\\someone\\x.json');
  expect(readOf('asks', NOW, null, { error: bad })).toEqual({ ok: false, lastOkMs: null });
  expect(lines, 'it never was read, so nothing changed').toEqual([]);
  expect(readOf('asks', NOW, { value: [1] })).toEqual({ ok: true, value: [1], atMs: NOW, partial: false });
  for (let i = 1; i < 4; i += 1) expect(readOf('asks', NOW + i, null, { error: bad })).toEqual({ ok: false, lastOkMs: NOW });
  readOf('asks', NOW + 9, { value: [], partial: true, atMs: NOW + 5 });
  expect(readOf('asks', NOW + 10, null)).toEqual({ ok: false, lastOkMs: NOW + 5 });
  expect(readOf('asks', NOW + 11, null, { madeMs: NOW + 2 }), 'data that is too old has its own time').toEqual({ ok: false, lastOkMs: NOW + 2 });
  expect(lines).toEqual(['/api/home: asks was not read (TypeError)', '/api/home: asks was not read (no data)']);
});

test('20 the read of all sources uses these rules, also while the database is away', async () => {
  // Breaks when home.ts goes round one of the functions above. No database answers here, so every session is one that nobody looked up.
  test.setTimeout(60_000);
  withServerFiles();
  const env = { AGENTIC_OS_DATABASE_URL: 'postgresql://nobody@127.0.0.1:1/none', AGENTIC_OS_STATE_DIR: '<dir>/state', AGENTIC_OS_IDENTITY_DIR: '<dir>/names', AGENTIC_OS_LANE_DASH_DIR: '<dir>/dash', AGENTIC_OS_PAGES_DIR: '<dir>/pages', AGENTIC_OS_DECISIONS_FILE: '<dir>/taps/store.json' };
  const views = await withEnv(env, async (dir) => {
    const { getHomeView } = await import('../src/server/queries/home');
    const read = () => getHomeView(NOW, { ok: true, ids: IDS });
    const empty = await read();
    for (const name of ['state', 'names', 'dash', 'pages', 'taps']) mkdirSync(join(dir, name));
    const write = (name: string, value: unknown) => writeFileSync(join(dir, name), typeof value === 'string' ? value : JSON.stringify(value));
    write('state/a.json', { sessionId: '1111aaaa-0000-4000-8000-000000000000', at: NOW - 3 * HOUR, step: dialogStep(NOW - 3 * HOUR) });
    write('state/b.json', { sessionId: '2222bbbb-0000-4000-8000-000000000000', at: NOW - HOUR, brief: { updatedAt: NOW - HOUR, ask: [{ kind: 'question', text: 'Which color?' }] } });
    write('names/2222bbbb-0000-4000-8000-000000000000.json', { name: 'lion' });
    write('dash/open-prs.json', { schema: 1, repo: 'Rev4nchist/Continuous-Claude-v3', rows: [{ pr: 17, headRef: 'card/x', head: HEAD, draft: false, ready: true, ci: [], status: 'ok' }] });
    write('taps/decision-log.jsonl', `${JSON.stringify({ v: 1, kind: 'tap', at: new Date(NOW - HOUR).toISOString(), step: 'land', repo: 'Rev4nchist/Continuous-Claude-v3', pr: 17, head: HEAD, label: 'Keep open' })}\n`);
    write('taps/store.json', { version: 1, offers: { a: { step: 'land', key: 'Rev4nchist/Continuous-Claude-v3#17', head: HEAD, at: new Date(NOW - MIN).toISOString(), open: true } }, decisions: {}, misses: {} });
    return { empty, full: await read() };
  });
  const problem = (view: HomeView, name: string) => view.problems.find((one) => one.name === name)?.text ?? 'read';
  expect(['Open questions', 'Dialog flags', 'Sessions'].map((name) => problem(views.empty, name)), 'no folder').toEqual(Array(3).fill('not read yet'));
  expect(itemsOf(views.full).map(({ id }) => id.replace(/^(ask:.*:).*/, '$1hash')).filter((id) => /^(ask|dialog|land):/.test(id))).toEqual(['ask:2222bbbb:hash', 'dialog:1111aaaa', 'land:17']);
  expect(itemsOf(views.full)[0]).toMatchObject({ answer_in: { name: 'lion', handle: '2222bbbb' }, project: null });
  expect(['Open questions', 'Dialog flags', 'Pull requests', 'Your answers'].map((name) => problem(views.full, name))).toEqual(['read in part', 'read in part', 'read in part', 'read']);
});

// ---------------------------------------------------------------- package A: the store reader (rows PA7, PA8 and guard PG9)

test('PA7 M8 reads a review-pick Land yes from the store with tapAt, dedupes a logged yes, and prints answered not landed', async () => {
  // Breaks when readAnswers or readTapSources ignores store land decisions, reads at instead of tapAt, accepts Keep open or review steps, or duplicates a logged yes.
  const at = (ms: number) => new Date(ms).toISOString();
  const key = (pr: number) => `Rev4nchist/Continuous-Claude-v3#${pr}`;
  const decision = (label: string, atMs: number, tapAtMs: number) => ({ label, at: at(atMs), tapAt: at(tapAtMs), entry: 'tap', tree: null, nonce: null });
  await withEnv({}, async (dir) => {
    const [log, store] = [join(dir, 'taps.jsonl'), join(dir, 'store.json')];
    writeFileSync(log, `${JSON.stringify({ v: 1, kind: 'tap', at: at(NOW - 15 * MIN), step: 'land', repo: 'Rev4nchist/Continuous-Claude-v3', pr: 23, head: HEAD, label: 'Land now' })}\n`);
    writeFileSync(store, JSON.stringify({
      version: 1,
      offers: {},
      decisions: {
        [`land\n${key(17)}\n${HEAD}`]: decision('Land when READY (from the review pick)', NOW - 5 * MIN, NOW - 12 * MIN),
        [`land\n${key(23)}\n${HEAD}`]: decision('Land now', NOW - 15 * MIN, NOW - 15 * MIN),
        [`land\n${key(29)}\n${HEAD}`]: decision('Keep open', NOW - 15 * MIN, NOW - 15 * MIN),
        [`review\n${key(31)}\n${HEAD}`]: decision('Land when READY', NOW - 15 * MIN, NOW - 15 * MIN),
      },
      misses: {},
    }));
    const fromAnswers = await readAnswers({ log, store });
    expect(fromAnswers.partial).toBe(false);
    expect([...fromAnswers.rows].sort((a, b) => a.pr - b.pr)).toEqual([
      { step: 'land', repo: REPO, pr: 17, head: HEAD, label: 'Land when READY (from the review pick)', atMs: NOW - 12 * MIN },
      { step: 'land', repo: REPO, pr: 23, head: HEAD, label: 'Land now', atMs: NOW - 15 * MIN },
    ]);
    const both = await readTapSources({ log, store }, NOW);
    expect(both).toEqual({ taps: fromAnswers, landAsks: { rows: [], partial: false } });
    const view = buildHome(sources({ pulls: ok([pull(17)]), taps: ok(both.taps?.rows ?? [], { partial: both.taps?.partial ?? true }) }, { pulls: ok({ open: 1, landedToday: 0 }) }), plain);
    expect(view.groups.find(({ key: k }) => k === 'merge')?.items).toEqual([]);
    expect(view.sections.find(({ key: k }) => k === 'pulls')).toMatchObject({ state: 'plain', line: '1 answered, not landed', more: ['1 open', '0 landed today'] });
  });
});

test('PA8 M8 reads a carried Land yes from the store even though the log holds only a carry line', async () => {
  // Breaks when readTapSources skips carried store decisions because parseTapLog ignores kind carry lines.
  const otherHead = 'f0e1d2c3'.repeat(5);
  const at = (ms: number) => new Date(ms).toISOString();
  await withEnv({}, async (dir) => {
    const [log, store] = [join(dir, 'taps.jsonl'), join(dir, 'store.json')];
    writeFileSync(log, `${JSON.stringify({ v: 1, kind: 'carry', at: at(NOW - 30 * MIN), key: 'Rev4nchist/Continuous-Claude-v3#17', from: HEAD, to: otherHead, steps: ['land'] })}\n`);
    writeFileSync(store, JSON.stringify({
      version: 1,
      offers: {},
      decisions: {
        [`land\nRev4nchist/Continuous-Claude-v3#17\n${otherHead}`]: { label: 'Land now', at: at(NOW - HOUR), tapAt: at(NOW - HOUR), entry: 'tap', tree: null, nonce: null, carriedFrom: HEAD },
      },
      misses: {},
    }));
    const both = await readTapSources({ log, store }, NOW);
    expect(both.taps).toEqual({
      rows: [{ step: 'land', repo: REPO, pr: 17, head: otherHead, label: 'Land now', atMs: NOW - HOUR }],
      partial: false,
    });
    const view = buildHome(sources({
      pulls: ok([{ pr: 17, head: otherHead, draft: false, ready: true, lane: null, branch: 'card/17' }]),
      taps: ok(both.taps?.rows ?? [], { partial: both.taps?.partial ?? true }),
    }, { pulls: ok({ open: 1, landedToday: 0 }) }), plain);
    expect(view.groups.find(({ key: k }) => k === 'merge')?.items).toEqual([]);
    expect(view.sections.find(({ key: k }) => k === 'pulls')).toMatchObject({ state: 'plain', line: '1 answered, not landed' });
  });
});

test('PG9 readTapSources reads a good store when the log is missing, and fails landAsks on an unreadable store', async () => {
  // Breaks when readTapSources throws on a missing log before reading the store, keeps closed, non-land, or over-7-day offers, or returns [] for a broken store.
  const at = (ms: number) => new Date(ms).toISOString();
  const offer = (step: string, key: string, agoMs: number, open = true, head = HEAD.toUpperCase()) => ({ step, key, head, at: at(NOW - agoMs), open });
  await withEnv({}, async (dir) => {
    const [log, missingLog, store] = [join(dir, 'taps.jsonl'), join(dir, 'none.jsonl'), join(dir, 'store.json')];
    writeFileSync(store, JSON.stringify({
      version: 1,
      offers: {
        ok: offer('land', 'Made-Up/Repo#17', MIN),
        closed: offer('land', 'Made-Up/Repo#23', MIN, false),
        review: offer('review', 'Made-Up/Repo#29', MIN),
        tooOld: offer('land', 'Made-Up/Repo#31', 7 * DAY + 1),
        olderDup: offer('land', 'Made-Up/Other#17', HOUR),
        newerDup: offer('land', 'Made-Up/Other#17', 2 * MIN),
      },
      decisions: {},
      misses: {},
    }));
    const noLog = await readTapSources({ log: missingLog, store }, NOW);
    expect(noLog.taps).toBeNull();
    expect(noLog.landAsks?.partial).toBe(false);
    expect(noLog.landAsks?.rows.sort((a, b) => a.repo.localeCompare(b.repo))).toEqual([
      { repo: 'made-up/other', pr: 17, head: HEAD, atMs: NOW - 2 * MIN },
      { repo: 'made-up/repo', pr: 17, head: HEAD, atMs: NOW - MIN },
    ]);
    await expect(readAnswers({ log: missingLog, store })).rejects.toThrow();

    writeFileSync(log, `${JSON.stringify({ v: 1, kind: 'tap', at: at(NOW - HOUR), step: 'review', repo: 'Made-Up/Repo', pr: 23, head: HEAD, label: 'Free review' })}\n`);
    expect(await readTapSources({ log, store: join(dir, 'absent.json') }, NOW)).toEqual({ taps: { rows: [], partial: true }, landAsks: null });
    for (const broken of ['{', '[]', '{"version":1,"offers":[]}', '{"version":2,"offers":{}}', ' '.repeat(1024 * 1024 + 1)]) {
      writeFileSync(store, broken);
      expect(await readTapSources({ log, store }, NOW), `store of length ${broken.length}`).toEqual({ taps: { rows: [], partial: true }, landAsks: null });
    }
  });
});

test('PA25 the reader uses no row that it cannot trust, and says that a part is missing', async () => {
  // Breaks when an answer dated in the future hides a question that waits, when an open Land row that cannot be used is lost in silence, or when the rows have no limit.
  const at = (ms: number) => new Date(ms).toISOString();
  const key = (pr: number | string, repo = 'Made-Up/Repo') => `${repo}#${pr}`;
  const offer = (patch: object = {}) => ({ step: 'land', key: key(17), head: HEAD, at: at(NOW - MIN), open: true, ...patch });
  const yes = (tapAtMs: number) => ({ label: 'Land now', at: at(NOW - MIN), tapAt: at(tapAtMs), entry: 'tap', tree: null, nonce: null });
  await withEnv({}, async (dir) => {
    const [log, store] = [join(dir, 'taps.jsonl'), join(dir, 'store.json')];
    const readWith = ({ offers = [], decisions = {}, taps = [] }: { offers?: object[]; decisions?: object; taps?: [number, number][] }) => {
      writeFileSync(log, taps.map(([pr, atMs]) => `${JSON.stringify({ v: 1, kind: 'tap', at: at(atMs), step: 'land', repo: 'Made-Up/Repo', pr, head: HEAD, label: 'Land now' })}\n`).join(''));
      writeFileSync(store, JSON.stringify({ version: 1, offers: Object.fromEntries(offers.map((one, i) => [i, one])), decisions, misses: {} }));
      return readTapSources({ log, store }, NOW);
    };

    // Two clocks can differ by some minutes. An answer of later than that is no answer yet.
    const ahead = await readWith({ taps: [[1, NOW - MIN], [2, NOW + 4 * MIN], [3, NOW + 6 * MIN]] });
    expect([ahead.taps?.rows.map(({ pr }) => pr), ahead.taps?.partial]).toEqual([[1, 2], true]);
    expect((await readWith({ decisions: { [`land\n${key(5)}\n${HEAD}`]: yes(NOW + DAY) } })).taps).toEqual({ rows: [], partial: true });
    expect((await readWith({ taps: [[1, NOW - MIN]] })).taps?.partial, 'control').toBe(false);

    const broken: [string, object][] = [
      ['a short head', { head: HEAD.slice(0, 12) }], ['no time', { at: 'no time' }], ['a branch', { key: 'Made-Up/Repo@feat/x' }], ['a pick key', { key: key('17!pick:x') }],
      ['8 digits', { key: key(12345678) }], ['a long name', { key: key(17, `Made-Up/${'a'.repeat(101)}`) }], ['a long owner', { key: key(17, `${'a'.repeat(40)}/repo`) }],
    ];
    const good = { repo: 'made-up/repo', pr: 18, head: HEAD, atMs: NOW - MIN };
    for (const [name, patch] of broken) {
      expect((await readWith({ offers: [offer({ key: key(18) }), offer(patch)] })).landAsks, name).toEqual({ rows: [good], partial: true });
      const settled = await readWith({ offers: [offer({ key: key(18) }), offer({ ...patch, open: false }), offer({ ...patch, step: 'review' })] });
      expect(settled.landAsks, `${name}, closed or of another step`).toEqual({ rows: [good], partial: false });
    }
    expect((await readWith({ decisions: { [`land\n${key('17!pick:x')}\n${HEAD}`]: yes(NOW - MIN) } })).taps?.rows, 'a pick key is no yes for the pull request').toEqual([]);

    // A broken row stands in the store until the next write. After 7 days it is no question any more, so it does not make the list a part for ever.
    const old = await readWith({ offers: [offer({ key: key(18) }), offer({ head: HEAD.slice(0, 12), at: at(NOW - 8 * DAY) })] });
    expect(old.landAsks).toEqual({ rows: [good], partial: false });

    // 101 questions, the newest first: the oldest one goes, and the list says so.
    const cut = (await readWith({ offers: Array.from({ length: 101 }, (_, i) => offer({ key: key(i + 1), at: at(NOW - (i + 1) * MIN) })) })).landAsks;
    expect([cut?.rows.length, cut?.partial, cut?.rows.some(({ pr }) => pr === 101)]).toEqual([100, true, false]);

    // The server log names the class of the error, so the reader hands it on.
    expect((await readTapSources({ log: join(dir, 'none.jsonl'), store }, NOW)).error).toBeInstanceOf(Error);
  });
});
