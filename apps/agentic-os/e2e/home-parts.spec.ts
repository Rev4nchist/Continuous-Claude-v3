import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { buildHome } from '../src/lib/home-items';
import type { HomeFacts, HomeRead, HomeSources } from '../src/lib/home-types';
import { maskString } from '../src/lib/listed-id-mask';
import { askSince, noteOf } from '../src/server/queries/home-lane-asks';
import { readTapLog } from '../src/server/sources/tap-log';
import { IDS, IDS_WITH_WORD, PR, WORD_ID } from './listed-id-fixtures';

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
  nowMs: NOW, feedRepo: 'rev4nchist/continuous-claude-v3', asks: ok([]), dialogs: ok([]), laneAsks: ok([]), typed: ok([]), finish: ok([]), pulls: ok([]), taps: ok([]), reminders: ok([]), stalls: ok([]),
  silent: [], facts: { ...FACTS, ...facts }, ...patch,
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
  const pull = { pr: Number(PR), head: null, draft: false, ready: true, lane: null, branch: null };
  const typed = { id: `review:${PR}`, text: 'Pick a review.', recommend: null, kind: null, when: null, condition: null, untilMs: null };
  const view = buildHome(sources({ pulls: ok([pull]), typed: ok([typed]) }), mask);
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
  const ask = (text: string, minutes: number) => ({ sid8: 'aaaa1111', session: 'lion #aaaa1111', project: 'x', text, recommend: null, sinceMs: NOW - minutes * MIN, lastSignMs: NOW });
  const mark = (lane: string, days: number) => ({ board: 'x', lane, title: `Card ${lane}`, ask: 'Dave picks', sinceMs: NOW - days * DAY, atLeast: false, holderSid8: 'aaaa1111' });
  const view = buildHome(sources({ asks: ok([ask('new', 5), ask('first', 50)]), laneAsks: ok([mark('young', 1), mark('old', 8)]) }), plain);
  const [question, old] = [view.groups[0].items, view.groups[4].items];
  expect(question.map(({ sentence, detail, answer_in }) => [sentence, detail, answer_in])).toEqual([['first', 'Lane x/young, Card young: Dave picks', 'lion #aaaa1111'], ['new', null, 'lion #aaaa1111']]);
  expect(old.map(({ id }) => id)).toEqual(['lane:x/old']);
});

test('7 a listed word id does not go out beside a colon that the code writes', () => {
  // Breaks when the code joins a raw text or an id with ":" and masks after it: the matcher takes a word with a colon at its side for a part of a longer key.
  const mark = (lane: string, holderSid8: string | null) => ({ board: 'x', lane, title: `Card ${WORD_ID}`, ask: 'Dave picks', sinceMs: NOW - DAY, atLeast: false, holderSid8 });
  const view = buildHome(sources({
    asks: ok([{ sid8: 'aaaa1111', session: 'lion #aaaa1111', project: 'x', text: 'Which one?', recommend: null, sinceMs: NOW, lastSignMs: NOW }]), laneAsks: ok([mark('held', 'aaaa1111'), mark('free', null)]),
    typed: ok([{ id: `todo:${WORD_ID}`, text: 'Look at it.', recommend: null, kind: null, when: null, condition: null, untilMs: null }]), finish: ok([{ id: WORD_ID, question: 'Old one?', recommend: null }]),
    reminders: ok([{ board: WORD_ID, lane: 'pass', title: 'Renew', dueMs: NOW }]), stalls: ok([{ kind: 'lease-ran-out', subject: WORD_ID, sentence: 'It stands.', certainty: 'sure', sinceMs: NOW }]),
  }), (text) => maskString(text, IDS_WITH_WORD).text);
  const items = view.groups.flatMap((group) => group.items);
  expect(items.map(({ id, sentence, opens }) => [id.replace(/^(ask:.*:).*/, '$1hash'), sentence, opens !== null])).toEqual([
    ['ask:aaaa1111:hash', 'Which one?', true], ['lane:x/free', 'Card masked-id: Dave picks', true], ['remind:masked-id/pass', 'Reminder: Renew', false], ['todo:masked-id', 'Look at it.', false],
    ['stall:lease-ran-out:masked-id', 'masked-id: It stands.', false], ['finish:masked-id', 'Old one?', false],
  ]);
  expect(JSON.stringify(view)).not.toContain(WORD_ID);
});
