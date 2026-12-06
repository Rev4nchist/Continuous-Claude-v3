import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { main } from './pages-preflight.mjs';

// 2026-12-06T18:00:00Z is 12:00 in Chicago (CST, UTC-6).
const NOW = '2026-12-06T18:00:00Z';
const BASE = '2026-12-06T17:00:00Z';
const epoch = (iso) => Date.parse(iso);

/** Run main with captured output. Returns { code, lines }. */
function run(argv, opts = {}) {
  const lines = []; const w = [console.log, console.error];
  console.log = (s) => lines.push(String(s)); console.error = (s) => lines.push(String(s));
  const flag = process.env.PAGES_PREFLIGHT_TEST;
  if (!opts.noFlag) process.env.PAGES_PREFLIGHT_TEST = '1'; else delete process.env.PAGES_PREFLIGHT_TEST;
  try { return { code: main(argv), lines }; } finally {
    [console.log, console.error] = w;
    if (flag === undefined) delete process.env.PAGES_PREFLIGHT_TEST; else process.env.PAGES_PREFLIGHT_TEST = flag;
  }
}

/** A temp folder with a budget row and any page files; fn gets { dir, file(name, text), argv(extra) }. */
function withRun(n, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pgpf-'));
  const budget = path.join(dir, 'budget');
  fs.mkdirSync(budget);
  fs.writeFileSync(path.join(budget, 's0.json'), JSON.stringify({ day: '2026-12-06', n }));
  const file = (name, text) => { const p = path.join(dir, name); fs.writeFileSync(p, text); return p; };
  const argv = (...extra) => ['--now', NOW, '--base', BASE, '--budget-dir', budget, ...extra];
  try { return fn({ dir, file, argv }); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

const today = (title, asofIso) => `<html><head><title>${title}</title></head><body><script>var a=${epoch(asofIso)};var L=1;</script></body></html>`;
const progress = (title) => `<html><head><title>${title}</title></head><body>dashboard page, no marker</body></html>`;

test('a saved Today read whose as-of is newer than the base exits 1', () => {
  withRun(5, ({ file, argv }) => {
    const f = file('today.html', today('Today', '2026-12-06T17:30:00Z'));
    const r = run(argv('--page', `today=${f}`));
    assert.equal(r.code, 1);
    assert.match(r.lines.join('\n'), /newer than the base/);
  });
});

test('a saved read with the same or an older as-of passes that check', () => {
  withRun(5, ({ file, argv }) => {
    for (const iso of [BASE, '2026-12-06T16:00:00Z']) {
      const f = file('today.html', today('Today', iso));
      assert.equal(run(argv('--page', `today=${f}`)).code, 0, iso);
    }
  });
});

test('a title that differs from the pinned title exits 1', () => {
  withRun(5, ({ file, argv }) => {
    const f = file('today.html', today('Some other page', '2026-12-06T16:00:00Z'));
    const r = run(argv('--page', `today=${f}`));
    assert.equal(r.code, 1);
    assert.match(r.lines.join('\n'), /title/);
  });
});

test('the old Today title is accepted until the first Today publish', () => {
  withRun(5, ({ file, argv }) => {
    const f = file('today.html', today('Builder Day Plan', '2026-12-06T16:00:00Z'));
    assert.equal(run(argv('--page', `today=${f}`)).code, 0);
  });
});

test('a budget at the cap exits 3 through countToday, below it passes', () => {
  withRun(150, ({ file, argv }) => {
    const f = file('today.html', today('Today', '2026-12-06T16:00:00Z'));
    assert.equal(run(argv('--page', `today=${f}`)).code, 3);
  });
  withRun(149, ({ file, argv }) => {
    const f = file('today.html', today('Today', '2026-12-06T16:00:00Z'));
    assert.equal(run(argv('--page', `today=${f}`)).code, 0);
  });
});

test('exit 3 never comes from a parse error: a bad page with a low budget exits 1', () => {
  withRun(5, ({ file, argv }) => {
    const f = file('today.html', 'no title and no marker');
    assert.equal(run(argv('--page', `today=${f}`)).code, 1);
    assert.equal(run(argv('--page', `today=${path.join(os.tmpdir(), 'pgpf-missing-file.html')}`)).code, 1);
  });
});

test('a page with no title, or a Today page with no as-of marker, exits 1', () => {
  withRun(5, ({ file, argv }) => {
    const noTitle = file('a.html', '<script>var a=1796000000000;</script>');
    const noMarker = file('b.html', '<title>Today</title><body>no marker</body>');
    assert.equal(run(argv('--page', `today=${noTitle}`)).code, 1);
    assert.equal(run(argv('--page', `today=${noMarker}`)).code, 1);
  });
});

test('the retired Finish Line page is refused', () => {
  withRun(5, ({ file, argv }) => {
    const f = file('finish.html', today('Finish Line', '2026-12-06T16:00:00Z'));
    const r = run(argv('--page', `finish=${f}`));
    assert.equal(r.code, 1);
    assert.match(r.lines.join('\n'), /retired/);
  });
});

test('Lane Progress data is a title check only: a newer marker does not stop it, a wrong title does', () => {
  withRun(5, ({ file, argv }) => {
    const ok = file('p.html', progress('CCv3 Lane Progress') + `<script>var a=${epoch('2026-12-06T17:59:00Z')};</script>`);
    const bad = file('q.html', progress('Not the dashboard'));
    assert.equal(run(argv('--page', `progress=${ok}`)).code, 0);
    assert.equal(run(argv('--page', `progress=${bad}`)).code, 1);
  });
});

test('an unknown page name or a missing --base is a usage error, exit 2', () => {
  withRun(5, ({ file, argv }) => {
    const f = file('x.html', today('Today', '2026-12-06T16:00:00Z'));
    assert.equal(run(argv('--page', `weekly=${f}`)).code, 2);
    assert.equal(run(['--now', NOW, '--page', `today=${f}`]).code, 2);
  });
});

test('the happy path prints exactly one clock line from the clock and ends with PASS', () => {
  withRun(5, ({ file, argv }) => {
    const t = file('today.html', today('Today', '2026-12-06T16:00:00Z'));
    const p = file('progress.html', progress('CCv3 Lane Progress'));
    const r = run(argv('--page', `today=${t}`, '--page', `progress=${p}`));
    assert.equal(r.code, 0);
    const clock = r.lines.filter((l) => l.startsWith('clock:'));
    assert.deepEqual(clock, ['clock: 2026-12-06T18:00:00.000Z | Chicago 2026-12-06 12:00 | day 2026-12-06 (today)']);
    assert.equal(r.lines.at(-1), 'preflight: PASS');
  });
});

test('--now without the test flag is a usage error, so no caller can type a time', () => {
  withRun(5, ({ file, argv }) => {
    const f = file('today.html', today('Today', '2026-12-06T16:00:00Z'));
    const r = run(argv('--page', `today=${f}`), { noFlag: true });
    assert.equal(r.code, 2);
    assert.match(r.lines.join('\n'), /tests only/);
  });
});

test('a run with no --page is a usage error: the budget alone is not a preflight', () => {
  withRun(5, ({ argv }) => {
    const r = run(argv());
    assert.equal(r.code, 2);
    assert.match(r.lines.join('\n'), /at least one --page/);
  });
});

test('before 06:00 Chicago the clock line names the last work day', () => {
  withRun(5, ({ file, argv }) => {
    const f = file('today.html', today('Today', '2026-12-06T08:00:00Z'));
    const r = run(['--now', '2026-12-06T10:00:00Z', '--base', BASE, '--budget-dir', argv()[5], '--page', `today=${f}`]);
    assert.equal(r.code, 0);
    assert.ok(r.lines.includes('clock: 2026-12-06T10:00:00.000Z | Chicago 2026-12-06 04:00 | day 2026-12-05 (before 06:00, last work day)'), r.lines.join('\n'));
  });
});
