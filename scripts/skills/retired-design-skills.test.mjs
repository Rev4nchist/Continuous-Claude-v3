// Card fourth-design-removal: the retired design skills, weekly job and report type stay retired.
// Run: node --test scripts/skills/retired-design-skills.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCHEDULE } from '../report-registry/watchdog.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SELF = 'scripts/skills/retired-design-skills.test.mjs';
const NAMES = 'fourth-brand-guidelines|fourth-presentation-suite|fourthos-weekly|references/fourth\\.md|generate-fourth-theme';

const LIVE_PATHS = ['.claude/skills', '.claude/rules-ondemand', '.claude/hooks/src', '.claude/settings.json.template',
  'scripts', '.github', 'machine', 'docs/architecture/system-visualization',
  '.claude/rules-src', '.claude/agents', '.claude/templates', 'opc', 'CLAUDE.md', 'CONTEXT.md'];
const HISTORY = [':!.claude/skills/_archive', ':!docs/architecture/system-visualization/archive', `:!${SELF}`];

// Lines that stay, by file: history, the account-skill override, and lines that point into the archive.
const ALLOWED = {
  '.claude/settings.json.template': 1,
  '.claude/hooks/src/__tests__/settings-template-validation.test.ts': 1,
  'scripts/__tests__/dashboard-sync.Tests.ps1': 1,
  'scripts/lib/api-credits-callers.mjs': 1,
  'scripts/report-registry/config.mjs': 1,
  'scripts/report-registry/report-runs.ids.json': 1,
  'scripts/sync-tasks-dashboard-README.md': 1,
};

/** `git grep` lines, or [] when nothing matches (exit 1). Any other exit is an error. */
function gitGrep(args) {
  try {
    return execFileSync('git', ['grep', '-n', '-i', '-I', '-E', ...args], { cwd: ROOT, encoding: 'utf8' })
      .trim().split('\n');
  } catch (err) {
    if (err.status === 1) return [];
    throw err;
  }
}

test('no live file names a retired design skill, job or theme script', () => {
  const counts = {};
  for (const line of gitGrep([NAMES, '--', ...LIVE_PATHS, ...HISTORY])) {
    const file = line.split(':')[0];
    counts[file] = (counts[file] || 0) + 1;
  }
  const extra = Object.entries(counts).filter(([file, n]) => n > (ALLOWED[file] || 0));
  assert.deepEqual(extra, []);
});

test('no tracked file holds a work address', () => {
  const files = gitGrep(['[A-Za-z0-9._%+-]+@fourth\\.com']).map((line) => line.split(':')[0]);
  assert.deepEqual([...new Set(files)], []);
});

test('the sponsor report type is retired and not scheduled', () => {
  const ids = JSON.parse(readFileSync(join(ROOT, 'scripts/report-registry/report-runs.ids.json'), 'utf8'));
  assert.ok(ids.retiredTypes.includes('FourthOS Sponsor'));
  assert.equal(SCHEDULE.some((entry) => entry.type === 'FourthOS Sponsor'), false);
});
