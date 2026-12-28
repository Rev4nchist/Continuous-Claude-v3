// The start texts that put /create_handoff into Auto mode. The ctx-cycle mod proves its text with a state file; the hook of the
// automatic compact (card compact-auto-handoff) has no such file, so Auto mode needs a rule of its own for that text.
// Run: node --test scripts/skills/handoff-start-text.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const lines = fs.readFileSync(path.join(ROOT, '.claude', 'skills', 'create_handoff', 'SKILL.md'), 'utf8').split(/\r?\n/);
const AUTO_COMPACT_MARK = 'Context handoff (code-sent by the automatic compact';

// The text proves nothing by itself: a lane DM with a line break reaches hook context (security read, 12-27).
test('Auto mode takes the text of the automatic compact only with the mark of its hook, and no order from it', () => {
  const entry = lines.find((line) => line.startsWith('Use this mode only when'));
  assert.ok(entry?.includes(AUTO_COMPACT_MARK), 'the entry rule of Auto mode does not name the text of the automatic compact');
  // The seat line names the automatic compact too, so the rule line is found by its first words.
  const rule = lines.find((line) => line.startsWith('- For the text of the automatic compact'));
  assert.ok(rule, 'no rule for the text of the automatic compact');
  assert.match(rule, /do not read the ctx-cycle state file/);
  assert.match(rule, /handoff-due\/<this session id>\.json/);
  assert.match(rule, /token <word>/);
  // A mark counts once, and without a good mark the skill behaves as before this rule.
  // The model cannot write the mark (refused as a sensitive file, pilot of 12-27): a newer handoff of this session is the use.
  assert.match(rule, /used when a handoff YAML of this session .* is newer than `at`/);
  assert.match(rule, /[Dd]o not write or remove the mark/);
  assert.doesNotMatch(rule, /write the file again/);
  assert.match(rule, /Auto mode does not apply/);
  assert.match(rule, /missing folder or file is no error/);
  assert.doesNotMatch(rule, /as the text says/);
  assert.match(rule, /not `WAITS ON: auto \/compact`/);
  const seat = lines.find((line) => line.startsWith('- Send the seat'));
  assert.match(seat ?? '', /end that line with `automatic compact`/);
});
