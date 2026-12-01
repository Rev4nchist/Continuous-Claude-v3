import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { compare, record, main } from './csv-changes.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pgu-csv-'));

test('a new file and an edited file are CHANGED, an untouched file is UNCHANGED', () => {
  const dir = tmp();
  try {
    fs.writeFileSync(path.join(dir, 'a.csv'), 'x\n1\n');
    fs.writeFileSync(path.join(dir, 'b.csv'), 'x\n2\n');
    const base = record(dir, {}, ['a', 'b']);
    fs.writeFileSync(path.join(dir, 'b.csv'), 'x\n3\n');
    fs.writeFileSync(path.join(dir, 'c.csv'), 'x\n4\n');
    assert.deepEqual(compare(dir, base).map((r) => [r.id, r.state]), [['a', 'UNCHANGED'], ['b', 'CHANGED'], ['c', 'CHANGED']]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a check run writes no baseline, so the next real run still sees the change', () => {
  const dir = tmp();
  const baseFile = path.join(dir, 'state', 'hashes.json');
  try {
    fs.writeFileSync(path.join(dir, 'a.csv'), 'x\n1\n');
    const quiet = () => { const w = console.log; console.log = () => {}; try { return main(['--dir', dir, '--baseline', baseFile]); } finally { console.log = w; } };
    assert.equal(quiet(), 0);
    assert.equal(fs.existsSync(baseFile), false);
    assert.equal(main(['--dir', dir, '--baseline', baseFile, '--record', 'a']), 0);
    assert.equal(fs.existsSync(baseFile), true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('recording an id with no file is an error and writes nothing', () => {
  const dir = tmp();
  try {
    assert.throws(() => record(dir, {}, ['missing']), /no file for missing/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a file named __proto__.csv is recorded and then compares UNCHANGED', () => {
  const dir = tmp();
  try {
    fs.writeFileSync(path.join(dir, '__proto__.csv'), 'x\n1\n');
    const base = record(dir, {}, ['__proto__']);
    assert.deepEqual(compare(dir, base).map((r) => r.state), ['UNCHANGED']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('--record with no ids exits 2 and writes no baseline, a compare-only run stays 0', () => {
  const dir = tmp();
  const baseFile = path.join(dir, 'state', 'hashes.json');
  const quiet = (fn) => { const w = [console.log, console.error]; console.log = () => {}; console.error = () => {}; try { return fn(); } finally { [console.log, console.error] = w; } };
  try {
    fs.writeFileSync(path.join(dir, 'a.csv'), 'x\n1\n');
    assert.equal(quiet(() => main(['--dir', dir, '--baseline', baseFile, '--record'])), 2);
    assert.equal(quiet(() => main(['--dir', dir, '--baseline', baseFile, '--record', '--other'])), 2);
    assert.equal(fs.existsSync(baseFile), false);
    assert.equal(quiet(() => main(['--dir', dir, '--baseline', baseFile])), 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the baseline is written through a temp file: no temp file is left and an old baseline survives a failed write', async () => {
  const { writeBaseline } = await import('./csv-changes.mjs');
  const dir = tmp();
  const baseFile = path.join(dir, 'hashes.json');
  try {
    writeBaseline(baseFile, { a: '1' });
    assert.deepEqual(JSON.parse(fs.readFileSync(baseFile, 'utf8')), { a: '1' });
    assert.deepEqual(fs.readdirSync(dir), ['hashes.json']);
    const circular = {}; circular.self = circular;
    assert.throws(() => writeBaseline(baseFile, circular));
    assert.deepEqual(JSON.parse(fs.readFileSync(baseFile, 'utf8')), { a: '1' });
    assert.deepEqual(fs.readdirSync(dir), ['hashes.json']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
