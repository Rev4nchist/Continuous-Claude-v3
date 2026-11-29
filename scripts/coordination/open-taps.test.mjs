// open-taps.test.mjs (card coord-seat-taps). Every row uses a temp decision store (CCV3_DECISIONS_FILE), a temp open-prs.json and a temp ledger.
// The real store is never read or written. Run: node --test scripts/coordination/open-taps.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { offerWrite, decisionRecord } from '../github/lib/decisions.mjs';
import * as T from './open-taps.mjs';

const REPO = 'Rev4nchist/Continuous-Claude-v3';
const NOW = new Date('2026-11-28T18:00:00Z'); // Chicago day 2026-11-28
const SECRET = 'SECRET-QUESTION-TEXT-do-not-leak';
const spec = (labels) => ({ header: 'Land', question: SECRET, options: labels.map((label) => ({ label })) });
const HEAD_A = 'a'.repeat(40);
const HEAD_B = 'b'.repeat(40);

function fixture() {
  const dir = mkdtempSync(path.join(tmpdir(), 'open-taps-'));
  const store = path.join(dir, 'decisions.json');
  process.env.CCV3_DECISIONS_FILE = store;
  return {
    dir, store,
    openPrs: (rows) => { const f = path.join(dir, 'open-prs.json'); writeFileSync(f, JSON.stringify({ schema: 1, rows })); return f; },
    ledger: (lines) => { const f = path.join(dir, 'paid.jsonl'); writeFileSync(f, lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n'); return f; },
    done: () => { delete process.env.CCV3_DECISIONS_FILE; rmSync(dir, { recursive: true, force: true }); },
  };
}
const offer = (o) => {
  const r = offerWrite({ step: 'land', key: `${REPO}#${o.pr}`, head: o.head, spec: spec(o.labels ?? ['Land now (Recommended)', 'Keep open']), cwd: o.cwd ?? null });
  assert.equal(r.ok, true);
};
const at = (minutes) => new Date(NOW.getTime() + minutes * 60_000); // a read time that many minutes after the offers were written (they carry the real clock)

test('T1 an open offer shows its recommended label and its age', () => {
  const f = fixture();
  try {
    offer({ pr: 801, head: HEAD_A, cwd: 'C:/x/.claude/worktrees/sgr' });
    const r = T.tapsOf({ now: new Date(Date.now() + 7 * 60_000), openPrsFile: f.openPrs([{ pr: 801, headRef: 'coord/seat-go-row', head: HEAD_A, lastTap: null }]) });
    assert.equal(r.store, 'ok');
    assert.equal(r.offers.length, 1);
    assert.equal(r.offers[0].label, 'Land now (Recommended)');
    assert.equal(r.offers[0].step, 'land');
    assert.equal(r.offers[0].head7, 'aaaaaaa');
    assert.ok(r.offers[0].ageMin >= 7 && r.offers[0].ageMin < 8, `age ${r.offers[0].ageMin}`);
    assert.equal(r.offers[0].stale, false);
    assert.equal(r.offers[0].session, 'sgr');
  } finally { f.done(); }
});

test('T2 a head that moved shows STALE', () => {
  const f = fixture();
  try {
    offer({ pr: 801, head: HEAD_A });
    const r = T.tapsOf({ now: new Date(), openPrsFile: f.openPrs([{ pr: 801, headRef: 'x', head: HEAD_B, lastTap: null }]) });
    assert.equal(r.offers[0].stale, true);
    assert.match(T.renderText({ taps: r, spend: { state: 'ok', date: 'd', cliUsd: 0, prUsd: 0, capUsd: 3 } }), /STALE/);
  } finally { f.done(); }
});

test('T3 a used tap is absent', () => {
  const f = fixture();
  try {
    offer({ pr: 801, head: HEAD_A });
    assert.equal(decisionRecord({ step: 'land', key: `${REPO}#801`, head: HEAD_A, label: 'Land now (Recommended)' }).ok, true);
    const r = T.tapsOf({ now: new Date(), openPrsFile: f.openPrs([]) });
    assert.equal(r.offers.length, 0);
  } finally { f.done(); }
});

test('T4 an unreadable store prints not checked, never zero', () => {
  const f = fixture();
  try {
    writeFileSync(f.store, '{ this is not json');
    const r = T.tapsOf({ now: new Date(), openPrsFile: f.openPrs([]) });
    assert.equal(r.store, 'not checked');
    const text = T.renderText({ taps: r, spend: { state: 'ok', date: 'd', cliUsd: 0, prUsd: 0, capUsd: 3 } });
    assert.match(text, /not checked/);
    assert.doesNotMatch(text, /open taps: 0/);
  } finally { f.done(); }
});

test('T5 a missing store file is an honest zero, with its own words', () => {
  const f = fixture();
  try {
    const r = T.tapsOf({ now: new Date(), openPrsFile: f.openPrs([]) });
    assert.equal(r.store, 'ok');
    assert.equal(r.offers.length, 0);
  } finally { f.done(); }
});

test('T6 the word-only line is always there', () => {
  const f = fixture();
  try {
    writeFileSync(f.store, 'garbage');
    for (const taps of [T.tapsOf({ now: new Date(), openPrsFile: f.openPrs([]) }), { store: 'ok', offers: [], unused: [], prs: 'ok' }]) {
      assert.ok(T.renderText({ taps, spend: { state: 'not checked' } }).includes('word-only taps (new card, band, wrap, CLI run 2) have no store row: not counted'));
    }
  } finally { f.done(); }
});

test('T7 the spend line sums the seeded rows exactly, for today only', () => {
  const f = fixture();
  try {
    const ledger = f.ledger([
      { kind: 'cli', date: '2026-11-28', cost: 1.25, branch: 'a' },
      { kind: 'cli', date: '2026-11-28', cost: 0.75, branch: 'b' },
      { kind: 'cli', date: '2026-11-27', cost: 9.99, branch: 'c' },
      { date: '2026-11-28', pr: 5, cost: 0.5, files: 2, head: 'h' },
      { date: '2026-11-28', pr: 6, cost: 0.25, files: 1, head: 'h' },
      { date: '2026-11-20', pr: 7, cost: 4, files: 9, head: 'h' },
    ]);
    const s = T.spendOf({ now: NOW, ledgerPath: ledger, config: { coderabbit: { cli_daily_cap_usd: 3 } } });
    assert.deepEqual({ state: s.state, date: s.date, cliUsd: s.cliUsd, prUsd: s.prUsd, capUsd: s.capUsd }, { state: 'ok', date: '2026-11-28', cliUsd: 2, prUsd: 0.75, capUsd: 3 });
    assert.match(T.renderText({ taps: { store: 'ok', offers: [], unused: [], prs: 'ok' }, spend: s }), /CLI \$2\.00 of \$3\.00/);
  } finally { f.done(); }
});

test('T8 a bad ledger or a missing cap is not checked, never zero', () => {
  const f = fixture();
  try {
    const bad = f.ledger(['{ nope']);
    assert.equal(T.spendOf({ now: NOW, ledgerPath: bad, config: { coderabbit: { cli_daily_cap_usd: 3 } } }).state, 'not checked');
    const ok = f.ledger([{ kind: 'cli', date: '2026-11-28', cost: 1, branch: 'a' }]);
    const s = T.spendOf({ now: NOW, ledgerPath: ok, config: {} });
    assert.equal(s.state, 'ok');
    assert.equal(s.capUsd, null);
    assert.match(T.renderText({ taps: { store: 'ok', offers: [], unused: [], prs: 'ok' }, spend: s }), /no daily cap set/);
  } finally { f.done(); }
});

test('T9 an unused tap (given, action not run) shows from open-prs.json', () => {
  const f = fixture();
  try {
    const file = f.openPrs([
      { pr: 800, headRef: 'aos', head: HEAD_A, lastTap: { step: 'open-pr', label: 'Open draft PR (Recommended)', at: new Date(Date.now() - 9 * 60_000).toISOString(), headMatches: true } },
      { pr: 801, headRef: 'sgr', head: HEAD_B, lastTap: null },
    ]);
    const r = T.tapsOf({ now: new Date(), openPrsFile: file });
    assert.equal(r.unused.length, 1);
    assert.equal(r.unused[0].pr, 800);
    assert.equal(r.unused[0].step, 'open-pr');
    assert.ok(r.unused[0].ageMin >= 9);
  } finally { f.done(); }
});

test('T10 --ask-line names only taps open more than 5 minutes', () => {
  const f = fixture();
  try {
    offer({ pr: 801, head: HEAD_A, cwd: 'C:/x/.claude/worktrees/sgr' });
    const young = T.tapsOf({ now: new Date(Date.now() + 2 * 60_000), openPrsFile: f.openPrs([]) });
    assert.equal(T.askLine({ taps: young }), '');
    const old = T.tapsOf({ now: new Date(Date.now() + 8 * 60_000), openPrsFile: f.openPrs([]) });
    const line = T.askLine({ taps: old });
    assert.match(line, /sgr/);
    assert.match(line, /land/);
    assert.match(line, /8 min|9 min/);
  } finally { f.done(); }
});

test('T11 the json holds no question text, no title and no key outside the allowlist', () => {
  const f = fixture();
  try {
    offer({ pr: 801, head: HEAD_A });
    const taps = T.tapsOf({ now: new Date(), openPrsFile: f.openPrs([{ pr: 801, headRef: 'x', head: HEAD_A, title: 'A TITLE', lastTap: null }]) });
    const json = JSON.stringify(T.jsonOf({ taps, spend: { state: 'ok', date: '2026-11-28', cliUsd: 0, prUsd: 0, capUsd: 3 } }));
    assert.ok(!json.includes(SECRET));
    assert.ok(!json.includes('A TITLE'));
    assert.ok(!/"question"|"title"|"spec"|"cwd"/.test(json));
  } finally { f.done(); }
});

test('T12 a run never writes the decision store', () => {
  const f = fixture();
  try {
    offer({ pr: 801, head: HEAD_A });
    const before = readFileSync(f.store, 'utf8');
    T.tapsOf({ now: new Date(), openPrsFile: f.openPrs([]) });
    T.reportOf({ now: new Date(), openPrsFile: f.openPrs([]), ledgerPath: f.ledger([]), config: {} });
    assert.equal(readFileSync(f.store, 'utf8'), before);
  } finally { f.done(); }
});

test('T13 an unreadable open-prs.json marks stale as not checked, offers still show', () => {
  const f = fixture();
  try {
    offer({ pr: 801, head: HEAD_A });
    const r = T.tapsOf({ now: new Date(), openPrsFile: path.join(f.dir, 'missing.json') });
    assert.equal(r.prs, 'not checked');
    assert.equal(r.offers.length, 1);
    assert.equal(r.offers[0].stale, null);
  } finally { f.done(); }
});

// ---- CLI run 1 minors (seat ruling): rows 14 to 16 fail on b550f6d2 ----

test('T14 a branch key that ends in #801 is a branch key, not PR 801', () => {
  const f = fixture();
  try {
    const r0 = offerWrite({ step: 'ship', key: `${REPO}@fix/issue#801`, head: HEAD_A, spec: spec(['Commit and push (Recommended)', 'Keep open']) });
    assert.equal(r0.ok, true);
    const rows = [{ pr: 801, headRef: 'other-branch', head: HEAD_B, lastTap: null }];
    const r = T.tapsOf({ now: new Date(), openPrsFile: f.openPrs(rows) });
    assert.equal(r.offers.length, 1);
    assert.equal(r.offers[0].pr, null);
    assert.equal(r.offers[0].stale, null); // no PR row has this branch: unknown, not STALE
    const own = T.tapsOf({ now: new Date(), openPrsFile: f.openPrs([{ pr: 9, headRef: 'fix/issue#801', head: HEAD_B, lastTap: null }]) });
    assert.equal(own.offers[0].stale, true); // the row of the same branch still matches by branch
  } finally { f.done(); }
});

test('T15 a store whose sections are not plain objects is not checked; {} and empty sections are ok', () => {
  const f = fixture();
  try {
    for (const bad of ['{"offers":[]}', '{"offers":{},"decisions":[]}', '{"offers":"x"}', '[]', '{"misses":5}']) {
      writeFileSync(f.store, bad);
      assert.equal(T.tapsOf({ now: new Date(), openPrsFile: f.openPrs([]) }).store, 'not checked', bad);
    }
    for (const good of ['{}', '{"offers":{},"decisions":{},"misses":{}}']) {
      writeFileSync(f.store, good);
      assert.equal(T.tapsOf({ now: new Date(), openPrsFile: f.openPrs([]) }).store, 'ok', good);
    }
  } finally { f.done(); }
});

test('T16 an unreadable router config prints the cap as not checked, not "no daily cap set"', () => {
  const f = fixture();
  try {
    const ledger = f.ledger([{ kind: 'cli', date: '2026-11-28', cost: 1, branch: 'a' }]);
    const s = T.spendOf({ now: NOW, ledgerPath: ledger, config: null });
    assert.equal(s.capState, 'not checked');
    const text = T.renderText({ taps: { store: 'ok', offers: [], unused: [], prs: 'ok' }, spend: s });
    assert.match(text, /cap not checked/);
    assert.doesNotMatch(text, /no daily cap set/);
    const rep = T.reportOf({ now: NOW, openPrsFile: f.openPrs([]), ledgerPath: ledger, configFile: path.join(f.dir, 'missing-config.json') });
    assert.equal(rep.spend.capState, 'not checked');
    const okCfg = path.join(f.dir, 'cfg.json'); writeFileSync(okCfg, JSON.stringify({ coderabbit: {} }));
    assert.equal(T.reportOf({ now: NOW, openPrsFile: f.openPrs([]), ledgerPath: ledger, configFile: okCfg }).spend.capState, 'ok');
    assert.match(T.renderText({ taps: { store: 'ok', offers: [], unused: [], prs: 'ok' }, spend: T.reportOf({ now: NOW, openPrsFile: f.openPrs([]), ledgerPath: ledger, configFile: okCfg }).spend }), /no daily cap set/);
  } finally { f.done(); }
});
