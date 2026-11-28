import { expect, test } from '@playwright/test';

import { HANDOFF_OUTCOMES, handoffCandidates, parseHandoff, pickNewestHandoff, type HandoffFile } from '../src/lib/handoff-parse';

/**
 * Pure checks of the handoff check of the Seat page (card agentic-os-redesign, Phase D card 3).
 * The page shows when the seat last wrote a handoff and its outcome. It reads the front matter only (date, session_id, outcome),
 * never the body, which holds free text. The front matter date has no time of day: the time comes from the file name
 * (YYYY-MM-DD_HH-MM_<sid8>_<topic>.yaml, local time). Each test names the source change that breaks it.
 */

const SID = '3f08eeb1-5510-47fe-9368-0d62e28e17c6';
const NAME = '2026-11-28_13-16_3f08eeb1_seat-page.yaml';
const CANARY = 'HANDOFF_BODY_CANARY_77aa';
const front = (extra = '', sid = SID, outcome = 'PARTIAL_PLUS'): string =>
  `---\nsession: x\nsession_id: ${sid}\ndate: 2026-11-28\noutcome: ${outcome}\n${extra}---\n\ngoal: ${CANARY}\n`;

test.describe('parseHandoff', () => {
  // Breaks when the front matter is not read: the page would show no handoff for a good file.
  test('H1 reads session id and outcome, and the time from the file name', () => {
    const h = parseHandoff(front(), NAME);
    expect(h?.sessionId).toBe(SID);
    expect(h?.outcome).toBe('PARTIAL_PLUS');
    expect(h?.atMs).toBe(new Date(2026, 10, 28, 13, 16).getTime());
  });

  // Breaks when the body is parsed or returned: free text would reach the page.
  test('H2 the result never holds the body', () => {
    const h = parseHandoff(front(), NAME);
    expect(JSON.stringify(h)).not.toContain(CANARY);
  });

  // Breaks when a file with no front matter is accepted.
  test('H3 a file with no front matter is refused', () => {
    expect(parseHandoff(`goal: ${CANARY}\nsession_id: ${SID}\noutcome: SUCCEEDED\n`, NAME)).toBeNull();
  });

  // Breaks when a session_id line in the body counts: only lines between the first two --- lines are read.
  test('H4 a session id or outcome in the body is not read', () => {
    const text = `---\nsession: x\ndate: 2026-11-28\n---\n\nsession_id: ${SID}\noutcome: SUCCEEDED\n`;
    expect(parseHandoff(text, NAME)).toBeNull();
  });

  // Breaks when any word is shown as an outcome: a made-up word would reach the page.
  test('H5 an outcome outside the four words is refused', () => {
    expect(HANDOFF_OUTCOMES).toEqual(['SUCCEEDED', 'PARTIAL_PLUS', 'PARTIAL_MINUS', 'FAILED']);
    expect(parseHandoff(front('', SID, 'GREAT'), NAME)).toBeNull();
  });

  // Breaks when the session id is not a uuid: a bad id would match any file.
  test('H6 a session id that is not a uuid is refused', () => {
    expect(parseHandoff(front('', 'not-a-uuid'), NAME)).toBeNull();
  });

  // Breaks when a bad file name time is guessed: the time shows as unread, never made up.
  test('H7 a file name with no time gives a null time, not a guess', () => {
    const h = parseHandoff(front(), 'notes.yaml');
    expect(h?.outcome).toBe('PARTIAL_PLUS');
    expect(h?.atMs).toBeNull();
  });

  // Breaks when an impossible clock (25:99) is accepted.
  test('H8 an impossible time in the file name gives a null time', () => {
    expect(parseHandoff(front(), '2026-11-28_25-99_3f08eeb1_x.yaml')?.atMs).toBeNull();
  });

  // Breaks when a CRLF file is not read (the tree mixes CRLF and LF).
  test('H9 a CRLF file is read', () => {
    expect(parseHandoff(front().replace(/\n/g, '\r\n'), NAME)?.outcome).toBe('PARTIAL_PLUS');
  });
});

test.describe('pickNewestHandoff', () => {
  const file = (name: string, sid = SID, outcome = 'SUCCEEDED'): HandoffFile => ({ name, text: front('', sid, outcome) });

  // Breaks when the oldest file wins.
  test('P1 the newest file of the session wins', () => {
    const pick = pickNewestHandoff(
      [file('2026-11-28_11-25_3f08eeb1_a.yaml', SID, 'FAILED'), file('2026-11-28_13-16_3f08eeb1_b.yaml', SID, 'PARTIAL_PLUS')],
      SID,
    );
    expect(pick?.outcome).toBe('PARTIAL_PLUS');
  });

  // Breaks when the session check is gone: the handoff of another session would show for the seat.
  test('P2 a file of another session is not picked', () => {
    const other = '11111111-2222-3333-4444-555555555555';
    expect(pickNewestHandoff([file('2026-11-28_13-16_11111111_a.yaml', other)], SID)).toBeNull();
  });

  // Breaks when the file name alone decides: a file named with the sid8 but holding another session id must not count.
  test('P3 the session_id in the file must equal the full id, not only the name', () => {
    const other = '3f08eeb1-0000-0000-0000-000000000000';
    expect(pickNewestHandoff([file('2026-11-28_13-16_3f08eeb1_a.yaml', other)], SID)).toBeNull();
  });

  // Breaks when an unreadable newest file hides an older good one, or an empty list throws.
  test('P4 a bad newest file is skipped and an empty list gives null', () => {
    const bad: HandoffFile = { name: '2026-11-28_14-00_3f08eeb1_bad.yaml', text: 'no front matter' };
    expect(pickNewestHandoff([bad, file('2026-11-28_13-16_3f08eeb1_a.yaml')], SID)?.outcome).toBe('SUCCEEDED');
    expect(pickNewestHandoff([], SID)).toBeNull();
  });

  // Breaks when a file with no time in its name beats a file with a time.
  test('P5 a file with a time beats a file with none', () => {
    const pick = pickNewestHandoff([{ name: 'z.yaml', text: front('', SID, 'FAILED') }, file('2026-11-28_13-16_3f08eeb1_a.yaml')], SID);
    expect(pick?.outcome).toBe('SUCCEEDED');
  });
});

test.describe('handoffCandidates (minor 2 of PR 795)', () => {
  const SID8 = '3f08eeb1';
  // 450 older files of other sessions sort BEFORE the three newest files of the seat (names start with the date), so a cut by count in
  // directory order keeps the old files and drops the new ones.
  const old = Array.from({ length: 450 }, (_, i) => `2026-10-${String((i % 28) + 1).padStart(2, '0')}_${String(i).padStart(3, '0')}_aaaaaaaa_x${i}.yaml`);
  const mine = ['2026-11-28_13-16_3f08eeb1_a.yaml', '2026-11-28_14-18_3f08eeb1_b.yaml', '2026-11-27_09-00_3f08eeb1_c.yaml'];

  // Breaks when the cap is taken before the filter: the three newest files of the seat sit after index 400 and are dropped.
  test('C1 the cap counts only the files of the seat: the newest are kept however many other files come first', () => {
    const names = [...old].sort().concat(mine.slice().sort());
    expect(names.length).toBeGreaterThan(400);
    expect(handoffCandidates(names, SID8, 400).sort()).toEqual(mine.slice().sort());
  });

  // Breaks when the order is oldest first, so a small cap keeps the old files.
  test('C2 newest first, and a cap of 2 keeps the 2 newest', () => {
    expect(handoffCandidates(mine, SID8, 2)).toEqual(['2026-11-28_14-18_3f08eeb1_b.yaml', '2026-11-28_13-16_3f08eeb1_a.yaml']);
  });

  // Breaks when the sid8 is matched without its underscores, in another case, or on a file that is not .yaml.
  test('C3 only .yaml files with _sid8_ in the name; the sid8 matches in any case; a part of a longer id does not', () => {
    const names = ['2026-11-28_13-16_3F08EEB1_a.yaml', '2026-11-28_13-16_3f08eeb1_a.md', '2026-11-28_13-16_x3f08eeb1y_a.yaml', '2026-11-28_13-16_3f08eeb1a_a.yaml'];
    expect(handoffCandidates(names, SID8, 10)).toEqual(['2026-11-28_13-16_3F08EEB1_a.yaml']);
  });
});
