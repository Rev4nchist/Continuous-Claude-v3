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
