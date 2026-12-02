// Tests for scripts/github/local-review/summary.mjs (lane re-gate-summary-sample). Every test names the source change that would break it.
// Run: node --test scripts/github/local-review/summary.test.mjs
// A fake poster stands in for GitHub: no test posts a comment.
import assert from 'node:assert/strict';
import test from 'node:test';
import * as SUM from './summary.mjs'; // read through SUM so a missing export fails its own test, not the whole file

const BOT = 'ccv3-bot';
const H1 = 'a'.repeat(40);
const H2 = 'b'.repeat(40);
const major = (id, extra = {}) => ({ id, file: 'a.mjs', startLine: 5, severity: 'major', title: `t-${id}`, status: 'open', confidence: 4, ...extra });
const rec = (runId, head, findings = [], extra = {}) => ({ branch: 're/x', head, runId, status: 'ok', coverage: { complete: true }, findings, ts: '2026-12-01T10:00:00.000Z', ...extra });

/** A fake GitHub: it keeps the comments, counts every create and update, and hands out ascending ids. */
function fakePoster(start = []) {
  const comments = start.map((c) => ({ ...c }));
  const calls = { create: 0, update: 0 };
  let next = 100;
  return {
    comments, calls,
    create: (body) => { calls.create += 1; const c = { id: next += 1, body, author: BOT }; comments.push(c); return { id: c.id }; },
    update: (id, body) => { calls.update += 1; const c = comments.find((x) => x.id === id); if (!c) throw new Error('no such comment'); c.body = body; return { id }; },
  };
}

test('S1 marker: names the full lower-case head and starts the body (breaks if the marker drops the head or the body does not begin with it)', () => {
  assert.equal(SUM.summaryMarker(H1.toUpperCase()), `<!-- ccv3-engine-summary head=${H1} -->`);
  const body = SUM.renderSummary({ head: H1, records: [rec('r1', H1, [major('x')])] });
  assert.ok(body.startsWith(SUM.summaryMarker(H1)), 'the marker comes first');
});

test('S2 same SHA never posts twice: a second post of the same body creates and updates nothing (breaks if postSummary posts without reading the comments)', () => {
  const p = fakePoster();
  const body = SUM.renderSummary({ head: H1, records: [rec('r1', H1, [major('x')])] });
  assert.equal(SUM.postSummary({ comments: p.comments, head: H1, body, poster: p, authorLogin: BOT }).action, 'create');
  for (let i = 0; i < 3; i += 1) assert.equal(SUM.postSummary({ comments: p.comments, head: H1, body, poster: p, authorLogin: BOT }).action, 'skip');
  assert.deepEqual(p.calls, { create: 1, update: 0 });
  assert.equal(p.comments.length, 1);
});

test('S3 edited in place: a new run on the same SHA updates the one comment and creates none (breaks if a changed body creates a second comment)', () => {
  const p = fakePoster();
  const one = SUM.renderSummary({ head: H1, records: [rec('r1', H1, [major('x')])] });
  const two = SUM.renderSummary({ head: H1, records: [rec('r1', H1, [major('x')]), rec('r2', H1, [])] });
  assert.notEqual(one, two, 'a second run changes the text');
  SUM.postSummary({ comments: p.comments, head: H1, body: one, poster: p, authorLogin: BOT });
  const r = SUM.postSummary({ comments: p.comments, head: H1, body: two, poster: p, authorLogin: BOT });
  assert.equal(r.action, 'update');
  assert.deepEqual(p.calls, { create: 1, update: 1 });
  assert.equal(p.comments.length, 1);
  assert.equal(p.comments[0].body, two);
});

test('S4 a new head gets its own comment and leaves the old one alone (breaks if the match ignores the head in the marker)', () => {
  const p = fakePoster();
  const b1 = SUM.renderSummary({ head: H1, records: [rec('r1', H1)] });
  const b2 = SUM.renderSummary({ head: H2, records: [rec('r2', H2)] });
  SUM.postSummary({ comments: p.comments, head: H1, body: b1, poster: p, authorLogin: BOT });
  const r = SUM.postSummary({ comments: p.comments, head: H2, body: b2, poster: p, authorLogin: BOT });
  assert.equal(r.action, 'create');
  assert.equal(p.comments.length, 2);
  assert.equal(p.comments[0].body, b1, 'the old head comment is untouched');
});

test('S5 two comments already hold one marker (a race): the lowest id is edited, nothing new is created (breaks if a duplicate triggers a create)', () => {
  const marker = SUM.summaryMarker(H1);
  const p = fakePoster([{ id: 7, body: `${marker}\nold`, author: BOT }, { id: 3, body: `${marker}\nolder`, author: BOT }]);
  const body = SUM.renderSummary({ head: H1, records: [rec('r1', H1)] });
  const r = SUM.postSummary({ comments: p.comments, head: H1, body, poster: p, authorLogin: BOT });
  assert.equal(r.action, 'update');
  assert.equal(r.commentId, 3);
  assert.equal(p.calls.create, 0);
});

test('S6 a bad head is refused before any call (breaks if a short or non-hex head reaches the poster)', () => {
  for (const head of ['', 'abc', 'g'.repeat(40), null, undefined, 'a'.repeat(41)]) {
    const p = fakePoster();
    const r = SUM.postSummary({ comments: p.comments, head, body: 'x', poster: p, authorLogin: BOT });
    assert.equal(r.ok, false, String(head));
    assert.deepEqual(p.calls, { create: 0, update: 0 });
  }
});

test('S7 a poster that throws is reported, not thrown (breaks if postSummary lets a GitHub failure escape into the checkpoint)', () => {
  const poster = { create: () => { throw new Error('HTTP 502'); }, update: () => { throw new Error('HTTP 502'); } };
  const r = SUM.postSummary({ comments: [], head: H1, body: SUM.renderSummary({ head: H1, records: [] }), poster, authorLogin: BOT });
  assert.equal(r.ok, false);
  assert.match(r.error, /502/);
});

test('S8 render counts open Majors over all runs of the head and names the run ids (breaks if only the last run is read)', () => {
  const body = SUM.renderSummary({ head: H1, records: [rec('run-1', H1, [major('x'), major('y')]), rec('run-2', H1, [major('y'), major('z', { status: 'fixed' })])] });
  assert.match(body, /open Majors?:? 2/i, body);
  assert.match(body, /run-1/);
  assert.match(body, /run-2/);
});

test('S9 render with no record says so and never throws (breaks if an empty list or a non-array crashes the render)', () => {
  for (const records of [[], null, undefined, 'x']) {
    const body = SUM.renderSummary({ head: H1, records });
    assert.match(body, /no engine run/i);
    assert.ok(body.startsWith(SUM.summaryMarker(H1)));
  }
});

test('S10 render carries no finding text and no path: counts only (breaks if a finding title or file name reaches a public comment)', () => {
  const body = SUM.renderSummary({ head: H1, records: [rec('r1', H1, [major('x', { title: 'SECRET-TITLE-MARK', file: 'private/SECRET-PATH-MARK.mjs' })])] });
  assert.ok(!body.includes('SECRET-TITLE-MARK'));
  assert.ok(!body.includes('SECRET-PATH-MARK'));
});

test('S11 render is stable and bounded: the same input gives the same text, and a huge run list stays under 60000 characters (breaks if the text carries a clock or grows without a cap)', () => {
  const records = Array.from({ length: 5000 }, (_, i) => rec(`run-${i}`, H1, [major(`f${i}`)]));
  const a = SUM.renderSummary({ head: H1, records });
  assert.equal(a, SUM.renderSummary({ head: H1, records }));
  assert.ok(a.length < 60000, `length ${a.length}`);
});

test('S12a a run with status failed is named in the not-finished line (breaks if the status guard stops working: the incomplete run alone must not satisfy this row)', () => {
  const body = SUM.renderSummary({ head: H1, records: [rec('only-failed', H1, [], { status: 'failed' })] });
  assert.match(body, /Runs not finished: 1 \(only-failed failed/, body);
});

test('S12b a run with coverage.complete false is named in the not-finished line (breaks if the coverage guard stops working: the failed run alone must not satisfy this row)', () => {
  const body = SUM.renderSummary({ head: H1, records: [rec('only-partial', H1, [], { coverage: { complete: false } })] });
  assert.match(body, /Runs not finished: 1 \(only-partial incomplete/, body);
});

test('S13 a foreign comment that quotes the head marker is never the update target (breaks if planSummary matches on the marker alone)', () => {
  const marker = SUM.summaryMarker(H1);
  const p = fakePoster([{ id: 1, body: `${marker}\nforged by a PR commenter`, author: 'attacker' }]);
  const body = SUM.renderSummary({ head: H1, records: [rec('r1', H1)] });
  const r = SUM.postSummary({ comments: p.comments, head: H1, body, poster: p, authorLogin: BOT });
  assert.equal(r.action, 'create');
  assert.deepEqual(p.calls, { create: 1, update: 0 });
  assert.equal(p.comments[0].body.includes('forged'), true, 'the foreign comment is left as it was');
  assert.equal(SUM.postSummary({ comments: p.comments, head: H1, body, poster: p, authorLogin: BOT }).action, 'skip', 'the next post finds the bot own comment');
});

test('S14 no author login means refuse before any call (breaks if a missing or blank authorLogin falls back to matching every author)', () => {
  const body = SUM.renderSummary({ head: H1, records: [rec('r1', H1)] });
  for (const authorLogin of [undefined, null, '', '   ', 42]) {
    const p = fakePoster();
    const r = SUM.postSummary({ comments: p.comments, head: H1, body, poster: p, authorLogin });
    assert.equal(r.ok, false, String(authorLogin));
    assert.match(r.error, /author/i);
    assert.deepEqual(p.calls, { create: 0, update: 0 });
  }
});

test('S15 the author match ignores case, as GitHub logins do, and a comment with no author never matches (breaks if the compare is case-sensitive or an author-less comment is taken)', () => {
  const marker = SUM.summaryMarker(H1);
  const body = SUM.renderSummary({ head: H1, records: [rec('r1', H1)] });
  const own = fakePoster([{ id: 5, body: `${marker}\nold`, author: 'CCV3-Bot' }]);
  assert.equal(SUM.postSummary({ comments: own.comments, head: H1, body, poster: own, authorLogin: 'ccv3-bot' }).action, 'update');
  const anon = fakePoster([{ id: 5, body: `${marker}\nold` }]);
  assert.equal(SUM.postSummary({ comments: anon.comments, head: H1, body, poster: anon, authorLogin: 'ccv3-bot' }).action, 'create');
});

test('S16 a record with no status and no coverage reads as not finished (breaks if only an explicit failed or incomplete value counts)', () => {
  const body = SUM.renderSummary({ head: H1, records: [{ runId: 'bare', head: H1, findings: [] }] });
  assert.match(body, /Runs not finished: 1 \(bare /, body);
  const ok = SUM.renderSummary({ head: H1, records: [rec('good', H1)] });
  assert.ok(!/Runs not finished/.test(ok), 'a run with status ok and complete coverage stays clean');
});
