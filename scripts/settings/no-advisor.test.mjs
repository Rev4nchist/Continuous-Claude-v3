// Card advisor-replacement (Dave, 2026-12-20): the Claude Code advisor tool turns off 2027-01-05 UTC.
// No CCv3 surface may turn it on or tell a session to rely on it; the second-opinion skill takes its call points.
// Run: node --test scripts/settings/no-advisor.test.mjs
// Each test fails when its named change is made:
//   A1  advisorModel goes back into the settings template.
//   A2  a rule, agent or skill turns the advisor on, calls advisor(), or names Fable as the advisor.
//   A3  the scan list matches no file (a folder moved): the count check stops a vacuous pass.
//   A4  the second-opinion skill is deleted, or stops naming plan-reviewer, critic or Opus high.
//   A5  the model rule stops pointing at second-opinion. (It is path-scoped. The skill description, which every
//       session's skill listing shows, carries the call points that the engine used to inject.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLAUDE = join(ROOT, '.claude');
const TEMPLATE = join(CLAUDE, 'settings.json.template');
const SKILL = join(CLAUDE, 'skills', 'second-opinion', 'SKILL.md');
const RULE = join(CLAUDE, 'rules-src', 'agent-model-selection.md');

/** Markdown files of the surfaces that load into sessions. Vendored skills are not ours. */
const mdIn = (dir, depth = 0) => {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return depth === 0 && name !== '_vendor' ? mdIn(p, depth + 1) : [];
    return name.endsWith('.md') ? [p] : [];
  });
};
const SURFACES = () => [
  ...mdIn(join(CLAUDE, 'rules-src')),
  ...mdIn(join(CLAUDE, 'rules-ondemand')),
  ...mdIn(join(CLAUDE, 'agents')),
  ...mdIn(join(CLAUDE, 'skills')).filter((p) => p.endsWith('SKILL.md')),
];
// Turning it on, calling it, or naming a model as the advisor. "The advisor tool is off" stays allowed.
const ADVISOR_USE = /advisorModel|\badvisor\(\)|--advisor\b|ENABLE_DEPRECATED_ADVISOR|is the \*{0,2}advisor\*{0,2}/i;

test('A1 the settings template does not set advisorModel', () => {
  const settings = JSON.parse(readFileSync(TEMPLATE, 'utf8'));
  assert.equal(Object.hasOwn(settings, 'advisorModel'), false, 'advisorModel is set in .claude/settings.json.template');
  assert.equal(settings.env?.CLAUDE_CODE_ENABLE_DEPRECATED_ADVISOR, undefined, 'the template keeps the deprecated advisor on');
});

test('A2 + A3 no rule, agent or skill relies on the advisor tool', () => {
  const files = SURFACES();
  console.log(`no-advisor: scanned ${files.length} files`);
  assert.ok(files.length >= 50, `only ${files.length} files scanned: a surface folder moved`);
  const hits = files.flatMap((f) =>
    readFileSync(f, 'utf8').split(/\r?\n/).flatMap((line, i) => (ADVISOR_USE.test(line) ? [`${relative(ROOT, f)}:${i + 1}`] : [])));
  assert.deepEqual(hits, [], `advisor still relied on at: ${hits.join(', ')}`);
});

test('A4 the second-opinion skill sends the call points to Opus-high reviewers', () => {
  assert.ok(existsSync(SKILL), '.claude/skills/second-opinion/SKILL.md is missing');
  const text = readFileSync(SKILL, 'utf8');
  for (const word of ['plan-reviewer', 'critic', 'debug-agent', 'Opus', 'high']) assert.match(text, new RegExp(word), `SKILL.md does not name ${word}`);
  const description = text.match(/^description: (.*)$/m)?.[1] ?? '';
  assert.match(description, /before an approach or a done claim/, 'the description lost the call points every session sees');
});

test('A5 the model rule points at second-opinion', () => {
  assert.match(readFileSync(RULE, 'utf8'), /`second-opinion`/, 'agent-model-selection.md does not point at second-opinion');
});
