import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { countToday, main } from './publish-count.mjs';

const quiet = (fn) => { const w = [console.log, console.error]; console.log = () => {}; console.error = () => {}; try { return fn(); } finally { [console.log, console.error] = w; } };

function withBudget(rows, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pgu-budget-'));
  try {
    rows.forEach((r, i) => fs.writeFileSync(path.join(dir, `s${i}.json`), JSON.stringify(r)));
    return fn(dir);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('countToday sums only the files of the given UTC day and skips a bad file', () => {
  withBudget([{ day: '2026-12-01', n: 5 }, { day: '2026-12-01', n: 7 }, { day: '2026-11-30', n: 99 }, { day: '2026-12-01', n: -1 }], (dir) => {
    fs.writeFileSync(path.join(dir, 'broken.json'), '{not json');
    assert.deepEqual(countToday(dir, '2026-12-01'), { total: 12, files: 2, skipped: 1 });
  });
});

test('the run stops with exit 3 at the cap and passes below it', () => {
  withBudget([{ day: '2026-12-01', n: 150 }], (dir) => {
    assert.equal(quiet(() => main(['--dir', dir, '--now', '2026-12-01T12:00:00Z'])), 3);
    assert.equal(quiet(() => main(['--dir', dir, '--now', '2026-12-01T12:00:00Z', '--cap', '151'])), 0);
  });
});

test('an invalid --cap or --now is a controlled error, never a pass', () => {
  withBudget([{ day: '2026-12-01', n: 150 }], (dir) => {
    for (const bad of [['--cap', 'abc'], ['--cap', '0'], ['--cap'], ['--now', 'invalid']]) {
      const withNow = bad.includes('--now') ? [] : ['--now', '2026-12-01T12:00:00Z'];
      assert.equal(quiet(() => main(['--dir', dir, ...withNow, ...bad])), 1, bad.join(' '));
    }
  });
});
