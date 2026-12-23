// Card fourth-status-tools-removal: the status card engine and the mobile brief stay retired.
// Run: node --test scripts/skills/retired-status-tools.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCHEDULE } from '../report-registry/watchdog.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SELF = 'scripts/skills/retired-status-tools.test.mjs';
const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim().split('\n');

// The four shared library files and their tests. Other tools import them, so they stay.
const KEPT = ['.gitignore', 'lib/config.mjs', 'lib/notion.mjs', 'lib/page-lock.mjs', 'lib/util.mjs',
  'test/notion-create.test.mjs', 'test/notion-query.test.mjs', 'test/notion-section.test.mjs',
  'test/page-lock.test.mjs', 'test/util.test.mjs'].map((f) => `scripts/project-cards/${f}`);

const NAMES = 'CCv3-Project-Cards|/project-card([^s]|$)|`project-card`|mobile cockpit|'
  + 'project-cards/(sweep|refresh|cockpit|mobile-brief|assembler|run-sweep|bind-row|experiment|template)';

// Test data of the kept library, and one dated note.
const HISTORY = ['scripts/project-cards/test/notion-section.test.mjs', 'scripts/sync-tasks-dashboard-README.md'];

test('only the shared library and its tests are left of the card engine', () => {
  assert.deepEqual(git('ls-files', 'scripts/project-cards', '.claude/skills/project-card').sort(), [...KEPT].sort());
});

test('no live rule, skill or script names the retired tools', () => {
  let lines = [];
  try {
    lines = git('grep', '-n', '-i', '-I', '-E', NAMES, '--', '.claude/skills', '.claude/rules-ondemand', 'scripts', '.github',
      ':!.claude/skills/_archive', `:!${SELF}`, ':!scripts/project-cards/lib/config.mjs', ...HISTORY.map((f) => `:!${f}`));
  } catch (err) {
    if (err.status !== 1) throw err;
  }
  // A line that points into the archive is not a live use.
  lines = lines.filter((l) => !l.includes('_archive/'));
  assert.deepEqual(lines.map((l) => l.split(':').slice(0, 2).join(':')), []);
});

test('the portfolio report type is retired and not scheduled', () => {
  const ids = JSON.parse(readFileSync(join(ROOT, 'scripts/report-registry/report-runs.ids.json'), 'utf8'));
  assert.ok(ids.retiredTypes.includes('Project Portfolio'));
  assert.equal(SCHEDULE.some((entry) => entry.type === 'Project Portfolio'), false);
});
