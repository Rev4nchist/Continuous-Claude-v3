import { expect, test } from '@playwright/test';

import { maskSnapshot } from '../src/lib/snapshot-mask';
import { holderViews, outsideLaneNotes, withoutHolder } from './lane-notes-allowed';
import {
  NOTE_TEXT_LIMIT,
  buildLaneNotes,
  laneNotesForSession,
  parseLaneNote,
  scrubText,
  type LaneNoteRow,
} from '../src/server/queries/lane-notes-parse';

/**
 * Pure checks of the lane-note fields of the feed (card fleet-floor-lane-notes): the WAITS ON and NEXT texts of each held lane,
 * cut to about 300 characters and scrubbed of shas, PR numbers, session uuids and Notion urls. Pure Node: no server, no database,
 * no browser (playwright.pure.config.ts runs it). The note shape is the real one: "<time> CST <date> (clock read) <story> WAITS ON: <text> NEXT: <text> MS: <path>".
 * Each test names the source change that breaks it. Nothing here reads the machine's real lane notes.
 */

const SHA40 = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const SHA8 = '6148d9d1';
const UUID = '84b20362-a3da-405f-b833-f42333e11c54';
const NOTION = 'https://app.notion.com/p/43576fd7ac8281d197b3fa6623a5747e';
const LISTED = 'zz-canary-listed-id-5521';

function row(patch: Partial<LaneNoteRow> = {}): LaneNoteRow {
  return {
    id: 'some-lane',
    band: 'P1',
    owner_session_id: 'sess-1',
    note: '21:00 CST 12-12 (clock read) story. WAITS ON: the seat word. NEXT: run the build.',
    noted_epoch: Date.parse('2026-12-13T03:00:00.000Z') / 1000,
    ...patch,
  };
}

test.describe('parseLaneNote', () => {
  test('P1 WAITS ON and NEXT are parsed from a note with both markers, status ok', () => {
    // Breaks when a marker name is misspelled, matched case-sensitively wrong, or the status is not set to ok.
    const r = parseLaneNote('story first. WAITS ON: the seat word. NEXT: run the build.');
    expect(r.parse).toBe('ok');
    expect(r.waitsOn).toBe('the seat word.');
    expect(r.next).toBe('run the build.');
  });

  test('P2 WAITS ON ends at the next marker, and NEXT ends at a later marker such as MS:', () => {
    // Breaks when the end of a text is the end of the note instead of the next capital-letter marker.
    const r = parseLaneNote('x. WAITS ON: Dave /compact. NEXT: ask the tap. MS: .claudedocs/coordination/milestones/a.md');
    expect(r.waitsOn).toBe('Dave /compact.');
    expect(r.next).toBe('ask the tap.');
  });

  test('P3 a note with only NEXT gives waitsOn null and status ok', () => {
    // Breaks when a missing marker makes the whole parse fail or gives an empty string instead of null.
    const r = parseLaneNote('story. NEXT: merge main.');
    expect(r.parse).toBe('ok');
    expect(r.waitsOn).toBeNull();
    expect(r.next).toBe('merge main.');
  });

  test('P4 a note with no marker gives status no-markers and no text at all', () => {
    // Breaks when the whole note is used as a fallback text: the full note must never leave the feed.
    const r = parseLaneNote('21:00 CST HANDOFF written. Parked until Friday.');
    expect(r.parse).toBe('no-markers');
    expect(r.waitsOn).toBeNull();
    expect(r.next).toBeNull();
  });

  test('P5 a null, empty or blank note gives status empty', () => {
    // Breaks when null throws or a blank note counts as no-markers.
    expect(parseLaneNote(null).parse).toBe('empty');
    expect(parseLaneNote(undefined).parse).toBe('empty');
    expect(parseLaneNote('   \n ').parse).toBe('empty');
  });

  test('P6 a long text is cut at a word near the limit and ends with an ellipsis', () => {
    // Breaks when the cut is by raw length (a word split in half), when there is no ellipsis, or when the limit is ignored.
    const words = Array.from({ length: 120 }, (_, i) => `word${i}`).join(' ');
    const r = parseLaneNote(`WAITS ON: ${words}. NEXT: x.`);
    expect(r.waitsOn!.length).toBeLessThanOrEqual(NOTE_TEXT_LIMIT + 1);
    expect(r.waitsOn!.length).toBeGreaterThan(NOTE_TEXT_LIMIT - 20);
    expect(r.waitsOn!.endsWith('…')).toBe(true);
    const lastWord = r.waitsOn!.slice(0, -1).split(' ').pop()!;
    expect(words.split(' ')).toContain(lastWord);
  });

  test('P7 a text at or under the limit is not cut and gets no ellipsis', () => {
    // Breaks when every text gets an ellipsis, or the limit is applied off by one.
    const text = 'a'.repeat(NOTE_TEXT_LIMIT - 2);
    const r = parseLaneNote(`WAITS ON: ${text}`);
    expect(r.waitsOn).toBe(text);
  });
});

test.describe('scrubText', () => {
  test('S1 a 40-character sha is replaced', () => {
    // Breaks when the sha pattern is limited to 7 to 12 characters.
    expect(scrubText(`merged ${SHA40} now`)).toBe('merged [sha] now');
  });

  test('S2 a short sha with a digit is replaced, also with a leading #', () => {
    // Breaks when the sha pattern needs 8 or more characters, or the # form (a session handle) is missed.
    expect(scrubText(`head ${SHA8} ok`)).toBe('head [sha] ok');
    expect(scrubText('Guard quote #0f967af1 holds it')).toBe('Guard quote [sha] holds it');
    expect(scrubText('sha 893e952 end')).toBe('sha [sha] end');
  });

  test('S3 a plain English word made only of a to f is kept', () => {
    // Breaks when the sha pattern has no digit rule: "defaced" and "effaced" are 7 hex letters.
    expect(scrubText('the defaced and effaced badge')).toBe('the defaced and effaced badge');
  });

  test('S4 PR numbers in every written form are replaced, other numbers stay', () => {
    // Breaks when a form is missed: "PR 1072", "PR #1072", "PRs 1070", "#1072", "PR1072", a pull url.
    expect(scrubText('PR 1072 landed')).toBe('[pr] landed');
    expect(scrubText('PR #1072 landed')).toBe('[pr] landed');
    expect(scrubText('PR1072 landed')).toBe('[pr] landed');
    expect(scrubText('see #1072 now')).toBe('see [pr] now');
    expect(scrubText('https://github.com/o/r/pull/1072 done')).toBe('[link] done');
    expect(scrubText('7 files at 21:30, load 63 percent')).toBe('7 files at 21:30, load 63 percent');
  });

  test('S5 a session uuid is replaced', () => {
    // Breaks when only the 32-character form is covered and the 8-4-4-4-12 form is not.
    expect(scrubText(`session ${UUID} adopt`)).toBe('session [id] adopt');
  });

  test('S6 a Notion url, with or without the scheme, is replaced as one piece', () => {
    // Breaks when only app.notion.com is covered, or when the url is cut in the middle and its id survives.
    expect(scrubText(`row ${NOTION} written`)).toBe('row [link] written');
    expect(scrubText('row notion.so/Page-43576fd7ac8281d197b3fa6623a5747e ok')).toBe('row [link] ok');
  });

  test('S7 a sha that sits on the cut line cannot survive in part', () => {
    // Breaks when the cut runs before the scrub: half of a sha is left in the text.
    const filler = 'x '.repeat(147).trim();
    const r = parseLaneNote(`WAITS ON: ${filler} ${SHA40} tail words here. NEXT: y.`);
    expect(r.waitsOn).not.toMatch(/[0-9a-f]{6,}/);
  });
});

test.describe('buildLaneNotes', () => {
  test('B1 one view per held lane with lane, holder, band, note time and the two texts', () => {
    // Breaks when a field is dropped, the time is not ISO, or the holder is lost.
    const [v] = buildLaneNotes([row()]);
    expect(v).toEqual({
      lane: 'some-lane',
      holder: 'sess-1',
      band: 'P1',
      noteAt: '2026-12-13T03:00:00.000Z',
      parse: 'ok',
      waitsOn: 'the seat word.',
      next: 'run the build.',
    });
  });

  test('B2 a lane with no holder is dropped, and the list is capped', () => {
    // Breaks when an unheld lane shows, or when no cap protects the poll from a huge lane table.
    const held = Array.from({ length: 150 }, (_, i) => row({ id: `lane-${i}` }));
    const out = buildLaneNotes([row({ id: 'free', owner_session_id: '' }), ...held]);
    expect(out.find((v) => v.lane === 'free')).toBeUndefined();
    expect(out.length).toBe(100);
  });

  test('B3 the part of the note outside the two markers never reaches a field', () => {
    // Breaks when the story text before WAITS ON, or the text after MS:, is carried into a field.
    const secret = 'STORY-ONLY-CANARY';
    const out = buildLaneNotes([row({ note: `${secret} here. WAITS ON: a. NEXT: b. MS: path-canary-only` })]);
    const json = JSON.stringify(out);
    expect(json).not.toContain(secret);
    expect(json).not.toContain('path-canary-only');
  });

  test('B4 no sha, PR number, uuid or Notion url is left in any text of a built view', () => {
    // Breaks when the scrub is skipped on one of the two texts.
    const note = `WAITS ON: ${SHA8} and PR 1072 and ${UUID}. NEXT: read ${NOTION} then merge ${SHA40}.`;
    const json = JSON.stringify(buildLaneNotes([row({ note })]));
    for (const leak of [SHA8, SHA40, UUID, NOTION, '1072', '43576fd7']) expect(json).not.toContain(leak);
  });

  test('B5 a listed id inside a text is masked by the boundary mask of the snapshot', () => {
    // Breaks when the lane-note fields move out of the string walk of maskSnapshot (for example into a non-string value).
    const views = buildLaneNotes([row({ note: `WAITS ON: ${LISTED} review. NEXT: x.` })]);
    const { value } = maskSnapshot({ laneNotes: { status: 'ok', lanes: views } }, { ok: true, ids: [LISTED] });
    expect(JSON.stringify(value)).not.toContain(LISTED);
  });

  test('B6 a band outside P0, P1 and P2 reads as null, and a missing note time as null', () => {
    // Breaks when free text from the band column reaches the feed, or a null time throws.
    const [v] = buildLaneNotes([row({ band: 'weird text 4917', noted_epoch: null })]);
    expect(v.band).toBeNull();
    expect(v.noteAt).toBeNull();
  });

  test('B7 laneNotesForSession gives only the lanes of that holder', () => {
    // Breaks when the session detail shows a lane of another session.
    const views = buildLaneNotes([row({ id: 'a', owner_session_id: 's1' }), row({ id: 'b', owner_session_id: 's2' })]);
    expect(laneNotesForSession(views, 's2').map((v) => v.lane)).toEqual(['b']);
    expect(laneNotesForSession(views, 'nobody')).toEqual([]);
  });
});

test.describe('the allowed fields of the lane notes (card checks-fail-closed)', () => {
  const SID = '5e5e5e5e-0000-4000-8000-0123456789ab';
  const CANARY = 'ALLOWED_CANARY_44e1';
  const view = { lane: 'a', holder: SID, band: null, noteAt: null, parse: 'ok', waitsOn: CANARY, next: CANARY };

  test('B8 the holder id and the WAITS ON and NEXT texts of a lane view are taken out, in the feed and in the detail', () => {
    // Breaks when one of the three fields stays, so the browser specs fail on the allowed place.
    const rest = outsideLaneNotes(JSON.stringify({ laneNotes: { status: 'ok', lanes: [view] }, detail: { laneNotes: [view] } }));
    expect(rest).not.toContain(SID);
    expect(rest).not.toContain(CANARY);
  });

  test('B9 the same id or text in any other field stays', () => {
    // Breaks when the whole feed, the whole view or every field with the value is taken out.
    const elsewhere = [
      { stalls: [{ subject: SID, sentence: CANARY }] },
      { laneNotes: { status: 'ok', lanes: [{ ...view, lane: `${SID} ${CANARY}` }] } },
      { laneNotes: { status: 'ok', lanes: [view], holder: SID, waitsOn: CANARY } },
    ];
    for (const body of elsewhere) {
      const rest = outsideLaneNotes(JSON.stringify(body));
      expect(rest).toContain(SID);
      expect(rest).toContain(CANARY);
    }
  });

  test('B10 the page text loses only as many holder fields as the answer has', () => {
    // Breaks when every match goes, or when the id is taken out of a field that is not holder.
    const answer = JSON.stringify({ laneNotes: { status: 'ok', lanes: [view] } });
    expect(holderViews(answer, SID)).toBe(1);
    const escaped = `\\"holder\\":\\"${SID}\\"`;
    expect(withoutHolder(escaped, SID, 1)).toBe('');
    expect(withoutHolder(`${escaped} ${escaped}`, SID, 1)).toContain(SID);
    expect(withoutHolder(`"owner":"${SID}"`, SID, 1)).toContain(SID);
  });
});
