// The guard is only useful if it counts what Claude Code counts. The end-to-end check is the
// guard's own run against ~/.claude, which matched Claude Code's warning (42 files, 153,689 chars).
// These tests cover the parsers and the import walk, one test per listed way they could miscount.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { findImports, isPathScoped, collect } from '../context-budget-guard.mjs';

test('an @path in inline code or a fenced block is not an import', () => {
  const text = 'Use `see @inline.md` here.\n```\n@RULES.md\n```\n@real.md\n';
  assert.deepEqual(findImports(text, 'user/CLAUDE.md'), ['user/real.md']);
});

test('a nested import resolves against the importing file folder, in its own scope', () => {
  assert.deepEqual(findImports('see @child.md and @../top.md\n', 'user/docs/architecture/INDEX.md'),
    ['user/docs/architecture/child.md', 'user/docs/top.md']);
  assert.deepEqual(findImports('@AGENTS.md\n', 'project/CLAUDE.md'), ['project/AGENTS.md']);
});

test('an email address is not an import', () => {
  assert.deepEqual(findImports('mail dkhayes44@gmail.com today\n', 'user/CLAUDE.md'), []);
});

test('@~/.claude/ imports count in the user scope; other home paths do not', () => {
  assert.deepEqual(findImports('@~/.claude/extra.md @~/other/file.md\n', 'project/CLAUDE.md'), ['user/extra.md']);
});

test('an import that climbs out of its scope is skipped', () => {
  assert.deepEqual(findImports('@../outside.md\n', 'project/CLAUDE.md'), []);
});

test('paths: frontmatter with CRLF endings marks the rule path-scoped', () => {
  assert.equal(isPathScoped('---\r\npaths:\r\n  - "**/*.ts"\r\n---\r\n# Rule\r\n'), true);
});

test('paths: in the body, not the frontmatter, does not exclude the rule', () => {
  assert.equal(isPathScoped('# Rule\n\npaths: are described here\n'), false);
  assert.equal(isPathScoped('---\ndescription: x\n---\npaths: y\n'), false);
});

test('a file first reached at the depth limit still has its imports counted via a shorter path', () => {
  // CLAUDE.md -> a1 -> a2 -> a3 -> a4 -> shared (depth 5, its child would be depth 6: cut).
  // A rule imports shared directly (depth 1), so leaf is within reach and must be counted once.
  const files = {
    'user/CLAUDE.md': '@a1.md\n', 'user/a1.md': '@a2.md\n', 'user/a2.md': '@a3.md\n',
    'user/a3.md': '@a4.md\n', 'user/a4.md': '@shared.md\n', 'user/shared.md': '@leaf.md\n',
    'user/leaf.md': 'x', 'user/rules/r.md': '@../shared.md\n',
  };
  const rows = collect({ read: (k) => files[k] ?? null, rules: () => ['user/rules/r.md'] });
  const keys = rows.map((r) => r.file).sort();
  assert.ok(keys.includes('user/leaf.md'));
  assert.equal(keys.length, new Set(keys).size);
});

// Zero-input fail-closed (card suite-floor-honest, fold-in of the 2026-12-05 ratchet audit, A2). A set of 0 files is
// 0 chars, under any budget: if the source folders are renamed or unreadable the guard must say so, not pass.
const CLI = fileURLToPath(new URL('../context-budget-guard.mjs', import.meta.url));
const cli = (home) => spawnSync(process.execPath, [CLI, '--home', home], { encoding: 'utf8' });

test('cli: an always-loaded set of 0 files fails, it is not a pass at 0 chars', () => {
  const r = cli(mkdtempSync(join(tmpdir(), 'cbg-empty-')));
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout + r.stderr, /0 files/);
});

test('cli: with --json an empty set prints one JSON failure line and still exits 1', () => {
  // CodeRabbit CLI run 1 on the first head: a JSON caller got plain text where it parses stdout.
  const r = spawnSync(process.execPath, [CLI, '--home', mkdtempSync(join(tmpdir(), 'cbg-empty-json-')), '--json'], { encoding: 'utf8' });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  const out = JSON.parse(r.stdout); // plain text throws here
  assert.equal(out.files, 0);
  assert.equal(out.empty, true);
  assert.equal(out.fail, true);
});

test('cli: a home with one CLAUDE.md still passes (control for the zero-file check)', () => {
  const home = mkdtempSync(join(tmpdir(), 'cbg-one-'));
  writeFileSync(join(home, 'CLAUDE.md'), '# one file\n');
  const r = cli(home);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /1 files/);
});
