// Tests for band-state.mjs (card re-prepr-cli-consumer, part A). Run: node --test scripts/eval/review-eval/band-state.test.mjs
// How each part can fail, one row each (the source change that breaks it is in the row title):
//   BS1  a missing, damaged or foreign-shaped band-state file re-promotes a band or throws     (readBandState returns the parsed value unchecked)
//   BS2  a bad prepr_cli value is read as a list and skips the CLI                              (demotedBands returns the raw value)
//   BS3  a damaged proved list proves a version                                                 (readProvedVersions returns the parsed value)
//   BS4  the decisions.md line is read loosely: two lines, or a reworded line, still give a sha (readCountedSha takes the first loose match)
//   BS5  trigger rows: each trigger writes the band it fired in, and only that band             (a trigger fires for every band, or never)
//   BS6  limits: a trigger that needs severity or file lists fires without them                 (severity or filesOf ignored)
//   BS7  writeBandState replaces the file, drops another band, or moves an older "since"        (a plain write of the new entries)
//   BS8  savePair rewrites an existing pair, or throws on a copy problem                        (copyFileSync without COPYFILE_EXCL, no try)
//   BS9  refreshBandState reads the rows and writes the file end to end                         (refresh does not call the triggers)
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  demotedBands, evaluateTriggers, isRepromoted, readBandState, readCountedSha, readProvedVersions, refreshBandState, savePair,
  triggerCritical, triggerMajors, triggerRate, triggerSecurityTier, writeBandState,
} from './band-state.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..', '..');
const CONFIG = JSON.parse(readFileSync(path.join(REPO_ROOT, 'review-router.config.json'), 'utf8'));
const tmp = (name) => mkdtempSync(path.join(os.tmpdir(), `band-state-${name}-`));
const NOW = new Date('2026-12-01T12:00:00Z');
const daysAgo = (n) => new Date(NOW.getTime() - n * 86_400_000).toISOString();
const TIER_FILE = '.claude/hooks/src/pre-pr-gate.ts';

let seq = 0;
const row = (over = {}) => { seq += 1; return { mergeSha: `m${seq}`, pr: 900000 + seq, band: 'MID', blamedPr: 910000 + seq, blamedMergeSha: `b${seq}`, fixSha: `f${seq}`, fixMergedAt: daysAgo(1), cause: 'unclassified', ...over }; };
const ctx = (over = {}) => ({ demoted: ['MID'], now: NOW, config: CONFIG, ...over });

test('BS1: a missing, damaged or foreign-shaped band-state file changes nothing; only mode full re-promotes', () => {
  const dir = tmp('bs1');
  const file = path.join(dir, 'band-state.json');
  assert.deepEqual(readBandState(file), {}, 'missing file');
  writeFileSync(file, '{ not json');
  assert.deepEqual(readBandState(file), {}, 'damaged file');
  for (const body of ['[]', '"MID"', 'null', '3']) { writeFileSync(file, body); assert.deepEqual(readBandState(file), {}, body); }
  writeFileSync(file, JSON.stringify({ MID: { mode: 'full', since: 'x', reason: 'y' }, HIGH: { mode: 'shadow' }, ELEVATED: 'full' }));
  const state = readBandState(file);
  assert.equal(isRepromoted(state, 'MID'), true);
  assert.equal(isRepromoted(state, 'HIGH'), false, 'another mode');
  assert.equal(isRepromoted(state, 'ELEVATED'), false, 'a bare string is not an entry');
  assert.equal(isRepromoted(state, 'CRITICAL'), false, 'a band with no entry');
  assert.equal(isRepromoted({}, 'MID'), false);
});

test('BS2: demotedBands is the empty list for a missing key or a bad value, and keeps only known bands', () => {
  assert.deepEqual(demotedBands(null), []);
  assert.deepEqual(demotedBands({}), []);
  assert.deepEqual(demotedBands({ coderabbit: {} }), []);
  assert.deepEqual(demotedBands({ coderabbit: { demoted: { prepr_cli: true } } }), [], 'the old boolean form');
  assert.deepEqual(demotedBands({ coderabbit: { demoted: { prepr_cli: 'MID' } } }), [], 'a string is not a list');
  assert.deepEqual(demotedBands({ coderabbit: { demoted: { prepr_cli: { 0: 'MID' } } } }), []);
  assert.deepEqual(demotedBands({ coderabbit: { demoted: { prepr_cli: [] } } }), []);
  assert.deepEqual(demotedBands({ coderabbit: { demoted: { prepr_cli: ['MID', 'mid', 7, null, 'NOPE', 'LOW', 'HIGH'] } } }), ['MID', 'LOW', 'HIGH'], 'unknown entries dropped, LOW kept for pre-pr to explain');
  assert.deepEqual(demotedBands(CONFIG), [], 'the shipped config is off');
});

test('BS3: readProvedVersions reads a list of strings; missing, damaged or foreign files prove nothing', () => {
  const dir = tmp('bs3');
  const file = path.join(dir, 'band-proved-versions.json');
  assert.deepEqual(readProvedVersions(file), []);
  writeFileSync(file, '{ nope');
  assert.deepEqual(readProvedVersions(file), []);
  for (const body of ['{"v1":true}', '"v1"', 'null']) { writeFileSync(file, body); assert.deepEqual(readProvedVersions(file), [], body); }
  writeFileSync(file, '[]');
  assert.deepEqual(readProvedVersions(file), []);
  writeFileSync(file, JSON.stringify(['v1', 7, null, '', 'v2']));
  assert.deepEqual(readProvedVersions(file), ['v1', 'v2']);
});

const LINE = (sha) => `- (b) DECIDED (Dave, 2026-11-10). The frozen engine SHA for path F is the \`main\` SHA right after \`re-critical-model-check\` lands. RECORDED (seat, 2026-11-11): \`${sha}\`. It is the merge commit of pull request #900001 on \`main\`.`;
function rootWithDecisions(text) {
  const root = tmp('bs4');
  if (text !== null) { mkdirSync(path.join(root, 'docs', 'review-engine'), { recursive: true }); writeFileSync(path.join(root, 'docs', 'review-engine', 'decisions.md'), text); }
  return root;
}

test('BS4: readCountedSha takes the one recorded sha40 and fails closed on anything else', () => {
  const sha = 'c'.repeat(40);
  assert.deepEqual(readCountedSha(rootWithDecisions(`# x\n\n${LINE(sha)}\n- (c) other\n`)), { sha });
  assert.match(readCountedSha(rootWithDecisions(null)).problem, /decisions\.md/, 'no file');
  assert.match(readCountedSha(rootWithDecisions(`${LINE(sha).replace('RECORDED', 'NOTED')}\n`)).problem, /decisions\.md/, 'a reworded line');
  assert.match(readCountedSha(rootWithDecisions(`${LINE('c'.repeat(39))}\n`)).problem, /decisions\.md/, 'a short sha');
  assert.match(readCountedSha(rootWithDecisions(`${LINE(sha)}\n${LINE('d'.repeat(40))}\n`)).problem, /decisions\.md/, 'two lines: no guess');
  assert.match(readCountedSha(rootWithDecisions(`  ${LINE(sha)}\n`)).problem, /decisions\.md/, 'not at the line start');
});

test('BS4b: the real decisions.md still holds one parsable line (a reword would turn the skip off without a sound)', () => {
  const r = readCountedSha(REPO_ROOT);
  assert.match(r.sha ?? `problem: ${r.problem}`, /^[0-9a-f]{40}$/);
});

test('BS5a: trigger 1 fires for an escape a model label rates Critical, in the band of the blamed PR', () => {
  const rows = [row({ severity: 'Critical', band: 'MID' }), row({ severity: 'minor', band: 'HIGH' })];
  const fires = triggerCritical(rows, ctx({ demoted: ['MID', 'HIGH'] }));
  assert.deepEqual(fires.map((f) => [f.band, f.trigger]), [['MID', 1]], 'only the Critical row, only its band');
  assert.deepEqual(triggerCritical([row({ severity: 'Critical', band: 'HIGH' })], ctx()), [], 'a band that is not demoted');
  assert.deepEqual(triggerCritical([row({ severity: 'critical', fixMergedAt: daysAgo(40) })], ctx()), [], 'older than the 4-week window');
});

test('BS5b: trigger 1 fail closed: an unlabelled escape older than 2 days counts when its fix touches a security-tier file, and not otherwise', () => {
  const filesOf = (sha) => (sha === 'fix-tier' ? [TIER_FILE] : sha === 'fix-plain' ? ['src/a.mjs'] : null);
  const old = daysAgo(3);
  assert.equal(triggerCritical([row({ fixSha: 'fix-tier', fixMergedAt: old })], ctx({ filesOf })).length, 1, 'tier file, 3 days, no label');
  assert.equal(triggerCritical([row({ fixSha: 'fix-plain', fixMergedAt: old })], ctx({ filesOf })).length, 0, 'another file stays in the queue');
  assert.equal(triggerCritical([row({ fixSha: 'fix-tier', fixMergedAt: daysAgo(1) })], ctx({ filesOf })).length, 0, 'not yet 2 days old');
  assert.equal(triggerCritical([row({ fixSha: 'fix-tier', fixMergedAt: old, severity: 'minor' })], ctx({ filesOf })).length, 0, 'a label that is not Critical');
  assert.equal(triggerCritical([row({ fixSha: 'fix-unknown', fixMergedAt: old })], ctx({ filesOf })).length, 0, 'files unreadable: no fire');
});

test('BS5c: trigger 2 fires for any escape on a security-tier file, blamed or fixed, in the band of the blamed PR', () => {
  const filesOf = (sha) => ({ 'b-tier': [TIER_FILE], 'f-tier': [TIER_FILE], 'b-plain': ['src/a.mjs'], 'f-plain': ['src/b.mjs'] }[sha] ?? null);
  assert.deepEqual(triggerSecurityTier([row({ blamedMergeSha: 'b-tier', fixSha: 'f-plain' })], ctx({ filesOf })).map((f) => [f.band, f.trigger]), [['MID', 2]], 'blamed merge on the tier');
  assert.equal(triggerSecurityTier([row({ blamedMergeSha: 'b-plain', fixSha: 'f-tier' })], ctx({ filesOf })).length, 1, 'fix on the tier');
  assert.equal(triggerSecurityTier([row({ blamedMergeSha: 'b-plain', fixSha: 'f-plain' })], ctx({ filesOf })).length, 0, 'no tier file');
  assert.equal(triggerSecurityTier([row({ blamedMergeSha: 'b-tier', band: 'HIGH' })], ctx({ filesOf })).length, 0, 'a band that is not demoted');
});

test('BS5d: trigger 3 fires when the window escape rate of a band is over its baseline rate', () => {
  const baseline = [{ band: 'MID', prsMerged: 20, escapes: 1 }, { band: 'HIGH', prsMerged: 10, escapes: 1 }];
  const rows = [row({ band: 'MID', blamedPr: 910001 }), row({ band: 'MID', blamedPr: 910002 }), row({ band: 'HIGH', blamedPr: 910003 })];
  // MID: 2 of 10 = 0.2 over 0.05. HIGH: 1 of 20 = 0.05 under 0.1.
  const fires = triggerRate(rows, ctx({ demoted: ['MID', 'HIGH'], baseline, merges: { MID: 10, HIGH: 20 } }));
  assert.deepEqual(fires.map((f) => [f.band, f.trigger]), [['MID', 3]]);
  assert.equal(triggerRate(rows, ctx({ baseline, merges: { MID: 40 } })).length, 0, '2 of 40 = 0.05 is not over 0.05');
  assert.equal(triggerRate(rows, ctx({ baseline: [], merges: { MID: 10 } })).length, 0, 'no baseline for the band: nothing to compare');
  assert.equal(triggerRate(rows, ctx({ baseline, merges: {} })).length, 0, 'no merge count: no rate');
  assert.equal(triggerRate([row({ band: 'MID', blamedPr: 910005 }), row({ band: 'MID', blamedPr: 910005 })], ctx({ baseline, merges: { MID: 20 } })).length, 0, 'one blamed PR counts once: 1 of 20 is the baseline, not over');
  assert.equal(triggerRate([row({ band: 'MID', primary: false })], ctx({ baseline: [{ band: 'MID', prsMerged: 20, escapes: 0 }], merges: { MID: 10 } })).length, 0, 'a non-primary row is noise');
});

test('BS5e: trigger 4 fires on 2 escapes a model label rates Major in the window, in one band', () => {
  const majors = [row({ severity: 'Major' }), row({ severity: 'major' })];
  assert.deepEqual(triggerMajors(majors, ctx()).map((f) => [f.band, f.trigger]), [['MID', 4]]);
  assert.equal(triggerMajors([majors[0]], ctx()).length, 0, 'one is not two');
  assert.equal(triggerMajors([row({ severity: 'Major', band: 'MID' }), row({ severity: 'Major', band: 'HIGH' })], ctx({ demoted: ['MID', 'HIGH'] })).length, 0, 'two bands, one each: per-band count');
  assert.equal(triggerMajors([row({ severity: 'Major' }), row({ severity: 'Major', fixMergedAt: daysAgo(30) })], ctx()).length, 0, 'the second is outside 4 weeks');
  assert.equal(triggerMajors([row({ severity: 'Major' }), row({ severity: 'minor' })], ctx()).length, 0, 'minor is not Major');
});

test('BS6: the limits are pinned: no severity field, no file lists, no baseline, so no trigger fires (part A has no label source)', () => {
  const plain = [row(), row(), row({ fixMergedAt: daysAgo(10) })];
  assert.equal(evaluateTriggers({ rows: [row({ severity: 'Critical' })], ...ctx() }).length, 1, 'control: the same setup fires once a label is on the row');
  assert.deepEqual(evaluateTriggers({ rows: plain, ...ctx() }), [], 'rows with no severity never fire 1 or 4; no filesOf, baseline or merges never fire 2 or 3');
  assert.deepEqual(evaluateTriggers({ rows: [], ...ctx() }), []);
  assert.deepEqual(evaluateTriggers({ rows: [row({ severity: 'Critical' })], ...ctx({ demoted: [] }) }), [], 'an empty list: no band is demoted');
  assert.deepEqual(evaluateTriggers({ rows: [row({ severity: 'Critical', band: 'LOW' })], ...ctx({ demoted: ['LOW'] }) }), [], 'LOW is never in play');
  assert.deepEqual(evaluateTriggers({ rows: [row({ severity: 'Critical' })], ...ctx({ demotedSince: daysAgo(0.5) }) }), [], 'a row from before the band was demoted');
});

test('BS5f: evaluateTriggers gives one entry per band with every trigger that fired there', () => {
  const rows = [row({ severity: 'Critical' }), row({ severity: 'Major' }), row({ severity: 'Major' }), row({ severity: 'Critical', band: 'HIGH' })];
  const fires = evaluateTriggers({ rows, ...ctx({ demoted: ['MID', 'HIGH'] }) });
  assert.deepEqual(fires.map((f) => f.band).sort(), ['HIGH', 'MID']);
  assert.deepEqual(fires.find((f) => f.band === 'MID').triggers, [1, 4]);
  assert.deepEqual(fires.find((f) => f.band === 'HIGH').triggers, [1]);
});

test('BS7: writeBandState writes the B8 shape per band, keeps other bands, and keeps the first "since" of a band', () => {
  const dir = tmp('bs7');
  const file = path.join(dir, 'state', 'band-state.json');
  const first = writeBandState(file, [{ band: 'MID', triggers: [1], reason: 'one' }], new Date('2026-12-01T00:00:00Z'));
  assert.deepEqual(first.written, ['MID']);
  const second = writeBandState(file, [{ band: 'MID', triggers: [4], reason: 'two' }, { band: 'HIGH', triggers: [2], reason: 'three' }], new Date('2026-12-02T00:00:00Z'));
  assert.deepEqual(second.written, ['HIGH'], 'MID is already re-promoted: not rewritten');
  const state = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(state.MID, { mode: 'full', since: '2026-12-01T00:00:00.000Z', reason: 'one', triggers: [1] });
  assert.deepEqual(state.HIGH, { mode: 'full', since: '2026-12-02T00:00:00.000Z', reason: 'three', triggers: [2] });
  assert.equal(isRepromoted(readBandState(file), 'MID'), true);
  assert.deepEqual(writeBandState(file, [], NOW).written, [], 'no fire: no write');
  writeFileSync(file, '{ damaged');
  assert.throws(() => writeBandState(file, [{ band: 'CRITICAL', triggers: [1], reason: 'x' }], NOW), /band-state/, 'a damaged file is never overwritten');
  assert.equal(readFileSync(file, 'utf8'), '{ damaged');
});

test('BS8: savePair copies once to <records>/cli-pairs/<pr>/<sha>.txt, never rewrites, and reports a failure without throwing', () => {
  const dir = tmp('bs8');
  const recordsRoot = path.join(dir, 'records');
  const src = path.join(dir, 'out.txt');
  writeFileSync(src, 'FIRST');
  const head = 'a'.repeat(40);
  const dst = path.join(recordsRoot, 'cli-pairs', 'none', `${head}.txt`);
  assert.equal(savePair({ file: src, head, recordsRoot }).status, 'saved');
  assert.equal(readFileSync(dst, 'utf8'), 'FIRST');
  writeFileSync(src, 'SECOND');
  assert.equal(savePair({ file: src, head, recordsRoot }).status, 'existing');
  assert.equal(readFileSync(dst, 'utf8'), 'FIRST', 'the second write of one head changes nothing');
  assert.equal(savePair({ file: src, head, recordsRoot, pr: 900042 }).status, 'saved');
  assert.ok(existsSync(path.join(recordsRoot, 'cli-pairs', '900042', `${head}.txt`)));
  const blocked = path.join(dir, 'blocked');
  mkdirSync(blocked);
  writeFileSync(path.join(blocked, 'cli-pairs'), 'a file where the folder goes');
  const bad = savePair({ file: src, head, recordsRoot: blocked });
  assert.equal(bad.status, 'failed');
  assert.ok(bad.error);
  assert.equal(savePair({ file: path.join(dir, 'gone.txt'), head: 'b'.repeat(40), recordsRoot }).status, 'failed', 'a source that is gone');
  for (const badHead of ['', 'xyz', '../../etc/x', 'A'.repeat(41)]) assert.equal(savePair({ file: src, head: badHead, recordsRoot }).status, 'failed', `head ${badHead}`);
  assert.equal(savePair({ file: src, head, recordsRoot, pr: '../x' }).status, 'failed', 'a pr name that leaves the folder');
});

test('BS9: refreshBandState reads escapes.jsonl from the state dir, applies the triggers and writes band-state.json', async () => {
  const dir = tmp('bs9');
  const stateDir = path.join(dir, 'review-engine');
  mkdirSync(stateDir);
  const rows = [row({ severity: 'Major' }), row({ severity: 'Major' }), row({ severity: 'Major', band: 'HIGH' })];
  writeFileSync(path.join(stateDir, 'escapes.jsonl'), `${rows.map((r) => JSON.stringify(r)).join('\n')}\nnot json\n`);
  const bandStatePath = path.join(dir, 'band-state.json');
  const out = await refreshBandState({ stateDir, bandStatePath, demoted: ['MID', 'HIGH'], now: NOW, config: CONFIG });
  assert.deepEqual(out.written, ['MID']);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(bandStatePath, 'utf8'))), ['MID']);
  const none = await refreshBandState({ stateDir: path.join(dir, 'nowhere'), bandStatePath: path.join(dir, 'other.json'), demoted: ['MID'], now: NOW, config: CONFIG });
  assert.deepEqual(none.written, []);
  assert.equal(existsSync(path.join(dir, 'other.json')), false, 'no rows: no file');
});
