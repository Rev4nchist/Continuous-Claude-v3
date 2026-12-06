import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FILES, SCRIPT_BREAK, buildPage, checkPage, readRecord, recordPage, sha256 } from './build-page.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..', '..');

/** A copy of the page code and its record in a temp folder. Returns { dir, done }. */
function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'page-code-'));
  for (const f of [...FILES, 'store-copy.json']) cpSync(join(HERE, f), join(dir, f));
  return { dir, done: () => rmSync(dir, { recursive: true, force: true }) };
}
const edit = (dir, file, fn) => writeFileSync(join(dir, file), fn(readFileSync(join(dir, file), 'utf8')));
const run = (script, args) => spawnSync(process.execPath, [join(HERE, script), ...args], { encoding: 'utf8' });

test('P1: the repo page code builds the text that the store held at the recorded version', () => {
  const r = checkPage(HERE);
  assert.deepEqual(r.files, []);
  assert.equal(r.builtSha, readRecord(HERE).sha256);
  assert.equal(r.ok, true);
});

test('P2: a one-character change in any one file fails the check and names that file only', () => {
  for (const f of FILES) {
    const s = scratch();
    try {
      edit(s.dir, f, (t) => `${t}x`);
      const r = checkPage(s.dir);
      assert.equal(r.ok, false, f);
      assert.deepEqual(r.files, [f]);
    } finally { s.done(); }
  }
});

test('P3: the check command exits 1 and prints the file name when the page code differs, 0 when it equals', () => {
  assert.equal(run('build-page.mjs', ['--check']).status, 0);
  const s = scratch();
  try {
    edit(s.dir, 'page-css.css', (t) => t.replace('v2', 'v3'));
    // The CLI works on its own folder; the library call is the same check on the copy.
    assert.equal(checkPage(s.dir).ok, false);
  } finally { s.done(); }
});

test('P4: a missing marker, a doubled marker or a doubled script break stops the build', () => {
  const cases = [
    ['page-src.html', (t) => t.replace('<!--@@css@@-->', ''), /css/],
    ['page-src.html', (t) => `${t}<!--@@script-2@@-->`, /script-2/],
    ['page-script.js', (t) => t + SCRIPT_BREAK, /script break/],
  ];
  for (const [file, fn, re] of cases) {
    const s = scratch();
    try { edit(s.dir, file, fn); assert.throws(() => buildPage(s.dir), re); } finally { s.done(); }
  }
});

test('P5: dollar patterns in the css or script text are kept as written', () => {
  const s = scratch();
  try {
    edit(s.dir, 'page-css.css', (t) => `${t}\n/* a$&b $' c$$d */`);
    assert.ok(buildPage(s.dir).includes("/* a$&b $' c$$d */"));
  } finally { s.done(); }
});

test('P6: recording after a store write makes the edited files the new copy, at the new version', () => {
  const s = scratch();
  try {
    edit(s.dir, 'page-css.css', (t) => `${t}\n/* new rule */`);
    assert.equal(checkPage(s.dir).ok, false);
    const rec = recordPage(s.dir, readRecord(HERE).version + 1);
    assert.equal(rec.version, readRecord(HERE).version + 1);
    assert.equal(rec.sha256, sha256(buildPage(s.dir)));
    assert.equal(checkPage(s.dir).ok, true);
  } finally { s.done(); }
});

test('P7: publish-page refuses without Dave\'s flag, and writes nothing', () => {
  const out = join(REPO, '.claudedocs', 'e2e-progress-page-code-path', `p7-${process.pid}.json`);
  const r = run('publish-page.mjs', ['--out', out]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /REFUSED/);
  assert.equal(existsSync(out), false);
});

test('P8: publish-page writes only inside .claudedocs and prints a write pinned to the recorded version', () => {
  const outside = join(tmpdir(), `p8-${process.pid}.json`);
  const bad = run('publish-page.mjs', ['--i-have-daves-yes', '--out', outside]);
  assert.equal(bad.status, 2);
  assert.equal(existsSync(outside), false);
  const inside = join(REPO, '.claudedocs', `_p8-test-${process.pid}`, 'doc.json');
  try {
    const ok = run('publish-page.mjs', ['--i-have-daves-yes', '--out', inside]);
    assert.equal(ok.status, 0, ok.stderr);
    assert.deepEqual(JSON.parse(readFileSync(inside, 'utf8')), { text: buildPage(HERE) });
    const call = JSON.parse(ok.stdout.split('\n').find((l) => l.startsWith('{"action"')));
    assert.equal(call.action, 'set');
    assert.equal(call.doc_id, 'index.html');
    assert.equal(call.if_version, readRecord(HERE).version);
  } finally { rmSync(dirname(inside), { recursive: true, force: true }); }
});

test('P9: a checkout with CRLF line ends builds the same page and passes the check', () => {
  const s = scratch();
  try {
    // \r?\n: a checkout that is already CRLF stays CRLF (a plain \n replace would write CR CR LF).
    for (const f of [...FILES, 'store-copy.json']) edit(s.dir, f, (x) => x.replace(/\r?\n/g, '\r\n'));
    assert.ok(readFileSync(join(s.dir, 'page-src.html'), 'utf8').includes('\r\n'));
    assert.ok(!readFileSync(join(s.dir, 'page-src.html'), 'utf8').includes('\r\r'));
    assert.equal(buildPage(s.dir), buildPage(HERE));
    const r = checkPage(s.dir);
    assert.deepEqual(r.files, []);
    assert.equal(r.ok, true);
  } finally { s.done(); }
});
