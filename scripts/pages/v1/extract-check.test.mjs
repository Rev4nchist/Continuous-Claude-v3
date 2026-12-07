/**
 * extract-check.test.mjs -- card pages-v1-extract. The page is a synthetic fixture with invented filler text in the real shapes:
 * the v1 page itself is not in the repo and these tests never read it.
 * X1 to X14: dropping one row of each of the 14 arrays fails the check.
 * X15 to X16: a literal that names a variable or calls a function fails closed with the array name.
 * X17 to X18: ids are <areaKey>.<n>; an areas and garea name mismatch fails.
 * X19: the scanner passes quotes, brackets and comments inside strings. X20: a missing array. X21: a changed value.
 * X22: a wrong row shape. X23: the schema names exactly the 14 arrays. X24: the CLI never writes the page and refuses an
 * output path that git does not ignore. X25: --check reports a changed page.
 * X26 to X29 (CLI run 1): an output path equal to the page or with an .html extension is refused; all four stored counts are
 * checked; a declaration in a comment or string is not a second one; an edit just before the write fails.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SCHEMA, ARRAY_NAMES, extractV1, verifyData, runExtract, findLiteral } from './extract-check.mjs';
import { fixtureArrays, page } from './fixture.mjs';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), 'extract-check.mjs');

const throwsFor = (html, name) => {
  assert.throws(() => extractV1(html), (e) => e.array === name, `fails with the array name ${name}`);
};
const replaceDecl = (html, name, text) => html.replace(new RegExp(`const ${name}=.*;`), () => `const ${name}=${text};`);

describe('X1 to X14: a dropped row fails the check', () => {
  ARRAY_NAMES.forEach((name, i) => {
    it(`X${i + 1} dropping a row of ${name} fails`, () => {
      const html = page(fixtureArrays());
      const data = extractV1(html);
      assert.equal(verifyData(data, html).ok, true, 'an untouched extract passes');
      data.arrays[name] = data.arrays[name].slice(0, -1);
      const r = verifyData(data, html);
      assert.equal(r.ok, false);
      assert.ok(r.problems.some((p) => p.array === name), `the problem names ${name}`);
    });
  });
});

describe('X15 to X16: a literal that is not plain data fails closed', () => {
  it('X15 a literal naming a variable fails with the array name', () => {
    throwsFor(replaceDecl(page(fixtureArrays()), 'wins', '[[someVariable,"b","c"]]'), 'wins');
  });
  it('X16 a literal calling a function fails with the array name', () => {
    throwsFor(replaceDecl(page(fixtureArrays()), 'proc', '[[String(1),"b","c"]]'), 'proc');
  });
});

describe('X17 to X18: ids and the areas and garea join', () => {
  it('X17 ids are <areaKey>.<n> from garea order', () => {
    const { tests } = extractV1(page(fixtureArrays()));
    assert.equal(tests.length, SCHEMA.areaKeys.length * 2);
    assert.deepEqual(tests.slice(0, 3).map((t) => t.id), ['guards.1', 'guards.2', 'context.1']);
    assert.equal(tests[1].status, 'partial');
  });
  it('X18 a test name that differs between areas and garea fails', () => {
    const a = fixtureArrays();
    a.garea[2].t[1][0] = 'Renamed';
    throwsFor(page(a), 'areas');
  });
});

describe('X19 to X23: the scanner, missing arrays, changed values, shapes and the schema', () => {
  it('X19 quotes, brackets and comments inside strings do not end the literal', () => {
    const tricky = String.raw`[['it\'s a ] bracket','// not a comment','/* nor this */'], /* a real comment */ ['x','y','z']]`;
    const { scanCount } = findLiteral(`const wins=${tricky};\nlet other=[1];`, 'wins');
    assert.equal(scanCount, 2);
    const wins = extractV1(replaceDecl(page(fixtureArrays()), 'wins', tricky)).arrays.wins;
    assert.equal(wins.length, 2);
    assert.equal(wins[0][0], "it's a ] bracket");
  });
  it('X20 a missing array fails with its name', () => {
    throwsFor(page(fixtureArrays()).replace('const gms=', 'const gmsX='), 'gms');
  });
  it('X21 a changed value with the same row count fails the check', () => {
    const html = page(fixtureArrays());
    const data = extractV1(html);
    data.arrays.rev[0][1] = 'Changed';
    const r = verifyData(data, html);
    assert.equal(r.ok, false);
    assert.ok(r.problems.some((p) => p.array === 'rev'));
  });
  it('X22 a row of the wrong length fails with the array name', () => {
    const a = fixtureArrays();
    a.old[1] = ['only', 'three', 'cells'];
    throwsFor(page(a), 'old');
  });
  it('X23 the schema names exactly the 14 arrays', () => {
    assert.deepEqual(ARRAY_NAMES, ['cal', 'areas', 'wins', 'work', 'old', 'rev', 'dec', 'garea', 'phases', 'proc', 'rmdec', 'rmrisk', 'groute', 'gms']);
  });
});

/** A temp git repo that ignores page.html, data.html, data.json and moved.json, so the write path is reached. */
function ignoredRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v1x-repo-'));
  spawnSync('git', ['init', '-q'], { cwd: dir });
  fs.writeFileSync(path.join(dir, '.gitignore'), 'page.html\ndata.html\ndata.json\nmoved.json\n');
  return dir;
}

describe('X26 to X29: the four findings of CLI run 1', () => {
  it('X26 an output path that is the page itself is refused before any write', () => {
    const dir = ignoredRepo();
    const src = path.join(dir, 'page.html');
    const html = page(fixtureArrays());
    fs.writeFileSync(src, html);
    const alias = process.platform === 'win32' ? src.toUpperCase() : src;
    for (const out of [src, alias]) {
      assert.throws(() => runExtract({ src, out }), (e) => e.array === 'out' && /same file/.test(e.message));
    }
    assert.equal(fs.readFileSync(src, 'utf8'), html, 'the page is unchanged');
  });
  it('X26b an output path with an .html extension is refused', () => {
    const dir = ignoredRepo();
    const src = path.join(dir, 'page.html');
    fs.writeFileSync(src, page(fixtureArrays()));
    assert.throws(() => runExtract({ src, out: path.join(dir, 'data.html') }), (e) => e.array === 'out' && /\.html/.test(e.message));
  });
  it('X27 a wrong stored arrays or leaves count fails the check', () => {
    const html = page(fixtureArrays());
    for (const field of ['arrays', 'leaves']) {
      const data = extractV1(html);
      data.counts.wins[field] = 999;
      const r = verifyData(data, html);
      assert.equal(r.ok, false, `stored ${field} is checked`);
      assert.ok(r.problems.some((p) => p.array === 'wins'));
    }
  });
  it('X28 a declaration inside a comment or a string is not a second declaration', () => {
    const base = page(fixtureArrays());
    for (const decoy of ['// const wins=[];', '/* const wins=[]; */', 'let s="const wins=[";']) {
      assert.equal(extractV1(`${decoy}\n${base}`).arrays.wins.length, 3, decoy);
    }
    throwsFor(`${base}\nconst wins=[];`, 'wins');
  });
  it('X29 an edit of the page between extraction and the write fails and writes nothing', () => {
    const dir = ignoredRepo();
    const src = path.join(dir, 'page.html');
    const out = path.join(dir, 'data.json');
    const html = page(fixtureArrays());
    fs.writeFileSync(src, html);
    const beforeWrite = () => fs.writeFileSync(src, html.replace('Alpha cal.0.0', 'Alpha cal.0.0 edited'));
    assert.throws(() => runExtract({ src, out, hooks: { beforeWrite } }), (e) => e.array === 'source');
    assert.equal(fs.existsSync(out), false);
  });
});

describe('X30 to X32: the findings of CLI run 2 on PR 962 (carried into card pages-v1-join-count)', () => {
  it('X30 an output path that is a hard link to the page is refused and the page is unchanged', () => {
    const dir = ignoredRepo();
    const src = path.join(dir, 'page.html');
    const out = path.join(dir, 'data.json');
    const html = page(fixtureArrays());
    fs.writeFileSync(src, html);
    fs.linkSync(src, out);
    assert.throws(() => runExtract({ src, out }), (e) => e.array === 'out' && /same file/.test(e.message));
    assert.equal(fs.readFileSync(src, 'utf8'), html, 'the page is unchanged');
  });
  it('X31 an output path that is a symbolic link is refused and its target is unchanged', (t) => {
    const dir = ignoredRepo();
    const src = path.join(dir, 'page.html');
    const target = path.join(dir, 'tracked.json');
    const out = path.join(dir, 'data.json');
    fs.writeFileSync(src, page(fixtureArrays()));
    fs.writeFileSync(target, '{"keep":1}\n');
    try { fs.symlinkSync(target, out); } catch (e) { t.skip(`no permission to make a symbolic link here (${e.code})`); return; }
    assert.throws(() => runExtract({ src, out }), (e) => e.array === 'out' && /symbolic link/.test(e.message));
    assert.equal(fs.readFileSync(target, 'utf8'), '{"keep":1}\n');
  });
  it('X32 a literal with an arrow function or the word function fails with the array name', () => {
    const base = page(fixtureArrays());
    throwsFor(replaceDecl(base, 'wins', '[{toJSON:x=>["a","b","c"]}]'), 'wins');
    throwsFor(replaceDecl(base, 'proc', '[[function,"b","c"]]'), 'proc');
    assert.equal(extractV1(replaceDecl(base, 'proc', '[["a function here","b => c","d"]]')).arrays.proc.length, 1, 'the words inside a string are fine');
  });
});

describe('C1: finding of CLI run 2 on PR 966 (carried into card pages-v1-template)', () => {
  it('C1 an output path that is a dangling symbolic link is refused and its target is not created', (t) => {
    const dir = ignoredRepo();
    const src = path.join(dir, 'page.html');
    const target = path.join(dir, 'missing-target.json');
    const out = path.join(dir, 'data.json');
    fs.writeFileSync(src, page(fixtureArrays()));
    try { fs.symlinkSync(target, out); } catch (e) { t.skip(`no permission to make a symbolic link here (${e.code})`); return; }
    assert.throws(() => runExtract({ src, out }), (e) => e.array === 'out' && /symbolic link/.test(e.message));
    assert.equal(fs.existsSync(target), false, 'the write did not create the target');
  });
});

describe('X24 to X25: files', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'v1x-'));
  it('X24 the CLI leaves the page as it was and refuses an output path git does not ignore', () => {
    const src = path.join(tmp, 'page.html');
    fs.writeFileSync(src, page(fixtureArrays()));
    const before = fs.readFileSync(src);
    const out = path.join(tmp, 'v1-data.json');
    const r = spawnSync(process.execPath, [CLI, '--src', src, '--out', out], { encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /not git-ignored/);
    assert.equal(fs.existsSync(out), false);
    assert.deepEqual(fs.readFileSync(src), before);
    const dry = runExtract({ src, out, write: false });
    assert.equal(dry.tests.length, 16);
    assert.deepEqual(fs.readFileSync(src), before);
  });
  it('X25 the CLI reports a changed page on --check', () => {
    const src = path.join(tmp, 'page2.html');
    const html = page(fixtureArrays());
    fs.writeFileSync(src, html);
    const out = path.join(tmp, 'data2.json');
    fs.writeFileSync(out, JSON.stringify(extractV1(html)));
    assert.equal(spawnSync(process.execPath, [CLI, '--src', src, '--out', out, '--check'], { encoding: 'utf8' }).status, 0);
    fs.writeFileSync(src, html.replace('Alpha cal.0.0', 'Alpha cal.0.0 edited'));
    const r = spawnSync(process.execPath, [CLI, '--src', src, '--out', out, '--check'], { encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.match(r.stdout, /FAIL/);
  });
});
