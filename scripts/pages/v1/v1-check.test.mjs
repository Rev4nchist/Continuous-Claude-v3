/**
 * v1-check.test.mjs -- card pages-v1-template. build-pages.mjs --check --data <v1-data.json> --src <page.html>.
 * It compares the data file with the array counts (and a content hash) of the source page file. It never reads claude.ai and never compares live page text.
 * K1 equal data passes; a dropped row or a changed value fails. K2 a missing file or a missing flag.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { extractV1 } from './extract-check.mjs';
import { fixtureArrays, page } from './fixture.mjs';

const BUILD = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'build-pages.mjs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v1k-'));
const run = (...args) => spawnSync(process.execPath, [BUILD, ...args], { encoding: 'utf8' });

describe('K1 and K2: build-pages --check', () => {
  const html = page(fixtureArrays());
  const src = path.join(dir, 'page.html');
  fs.writeFileSync(src, html);
  const write = (name, data) => { const f = path.join(dir, name); fs.writeFileSync(f, JSON.stringify(data)); return f; };

  it('K1 data equal to the source passes; a dropped row fails; a changed value fails', () => {
    const ok = run('--check', '--data', write('ok.json', extractV1(html)), '--src', src);
    assert.equal(ok.status, 0, ok.stderr + ok.stdout);
    assert.match(ok.stdout, /PASS/);
    const dropped = extractV1(html);
    dropped.arrays.wins = dropped.arrays.wins.slice(0, -1);
    const r1 = run('--check', '--data', write('dropped.json', dropped), '--src', src);
    assert.equal(r1.status, 1);
    assert.match(r1.stdout + r1.stderr, /wins/);
    const changed = extractV1(html);
    changed.arrays.rev[0][1] = 'Changed';
    assert.equal(run('--check', '--data', write('changed.json', changed), '--src', src).status, 1);
  });
  it('K3 --check compares the 14 arrays only: a page edit outside the arrays or a stale tests list still passes, a changed array fails', () => {
    const edited = path.join(dir, 'edited.html');
    fs.writeFileSync(edited, `${html}\n<!-- a prose edit outside the arrays -->\n`);
    const stale = extractV1(html);
    stale.source.sha256 = '0'.repeat(64);
    stale.tests = stale.tests.slice(0, -1);
    const r = run('--check', '--data', write('stale.json', stale), '--src', edited);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const changed = extractV1(html);
    changed.arrays.rev[0][1] = 'Changed';
    assert.equal(run('--check', '--data', write('changed2.json', changed), '--src', edited).status, 1);
  });
  it('K2 a missing file fails with one line and a missing flag is a usage error', () => {
    const r = run('--check', '--data', path.join(dir, 'nope.json'), '--src', src);
    assert.equal(r.status, 1);
    assert.equal((r.stderr + r.stdout).trim().split('\n').length, 1);
    assert.equal(run('--check', '--src', src).status, 2);
  });
});
