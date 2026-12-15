// Guards the hooks skill against its old wrapper advice, on the real SKILL.md.
// Run: node --test scripts/skills/hooks-skill-template.test.mjs
// Registered hooks run the built dist/<name>.mjs with node (settings.json.template). tsx is not a declared
// dependency of .claude/hooks, so a skill that tells builders to run `npx tsx` gives them a hook that never runs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SKILL = fs.readFileSync(path.join(ROOT, '.claude', 'skills', 'hooks', 'SKILL.md'), 'utf8');

test('the hooks skill does not tell a builder to run npx tsx', () => {
  assert.doesNotMatch(SKILL, /npx\s+tsx/, 'SKILL.md still shows an npx tsx wrapper');
});

test('the hooks skill shows no shell wrapper template', () => {
  assert.doesNotMatch(SKILL, /^#+\s*Shell Wrapper/im, 'SKILL.md still has a Shell Wrapper section');
  assert.doesNotMatch(SKILL, /hooks\/[\w-]+\.sh\b/, 'SKILL.md still names a .sh hook file');
});

test('the registration example runs the built dist file with node', () => {
  assert.match(SKILL, /"command":\s*"node"/, 'the registration example does not use node');
  assert.match(SKILL, /dist\/[\w-]+\.mjs/, 'the registration example does not name a dist .mjs file');
});
