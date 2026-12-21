// Card advisor-replacement (Dave, 2026-12-20): the Claude Code advisor tool turns off 2027-01-05 UTC.
// No CCv3 surface may turn it on or tell a session to rely on it; the second-opinion skill takes its call points.
// Run: node --test scripts/settings/no-advisor.test.mjs
// Each test fails when its named change is made:
//   A1  advisorModel goes back into the settings template.
//   A2  a rule, agent or skill turns the advisor on, calls advisor(), or names Fable as the advisor.
//   A3  a scanned folder moves or empties: a floor per folder stops a vacuous pass.
//   A6  the pattern is narrowed so "consult the advisor" or "/advisor pass" slips through, or widened so the
//       off notice or the trigger words fail.
//   A4  the second-opinion skill is deleted, or stops naming plan-reviewer, critic or Opus high.
//   A5  the model rule stops pointing at second-opinion. (It is path-scoped. The skill description, which every
//       session's skill listing shows, carries the call points that the engine used to inject.)
//   A7  card fable-pass-second-opinion (Dave, 2026-12-21): the Fable pass leaves the skill, loses its trigger words
//       in the description, stops spawning a read-only agent with `model: fable`, or turns on by topic (spend).
//   A8  the skill declares allowed-tools again, or the template allows it with no prompt. A skill with
//       allowed-tools is refused by claude -p (probes 2026-12-21: second-opinion and sync-drift refused, recall
//       loaded), and an allow rule would hand its grants to any unattended -p run: aegis 2026-12-21 found that
//       Bash(git log/diff:*) take --output=<any path> and --no-index (file write and read from injected text).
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

/** Markdown files of the surfaces that load into sessions, at any depth (skill references/ too). Vendored skills are not ours. */
const mdIn = (dir) => {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return name === '_vendor' || name === 'node_modules' ? [] : mdIn(p);
    return name.endsWith('.md') ? [p] : [];
  });
};
// Out of scope on purpose: .claude/plugins and .claude/hooks/src hold code that READS advisor state to draw the HUD
// and price old runs (display only); root CLAUDE.md, CONTEXT.md and AGENTS.md hold no reliance wording today
// (Sonnet scout and critic sweeps, 2026-12-20). skills/_vendor is third-party text (its only "advisor" lines are
// "Spark Advisor", a Fabric product name); it changes only by a vendor sync, not by a CCv3 edit.
const filesIn = (dir, ext) => (existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith(ext)).map((n) => join(dir, n)) : []);
/** Each surface with a floor: a folder that moves or empties fails A3 by name, not only the total. */
const SURFACE_SETS = () => [
  { name: 'rules-src', min: 5, files: mdIn(join(CLAUDE, 'rules-src')) },
  { name: 'rules-ondemand', min: 10, files: mdIn(join(CLAUDE, 'rules-ondemand')) },
  { name: 'agents', min: 20, files: [...mdIn(join(CLAUDE, 'agents')), ...filesIn(join(CLAUDE, 'agents'), '.json')] },
  { name: 'skills', min: 50, files: mdIn(join(CLAUDE, 'skills')) },
  { name: 'templates', min: 2, files: filesIn(join(CLAUDE, 'templates'), '.template') },
  // Source of ~/.claude/commands (scripts/sync-to-active.sh copies it there).
  { name: 'commands-src', min: 10, files: mdIn(join(CLAUDE, 'commands-src')) },
];
const SURFACES = () => SURFACE_SETS().flatMap((s) => s.files);
// Turning it on, calling it, telling a session to use it, or naming a model as the advisor.
// "The advisor tool is off" and the second-opinion triggers ("advisor pass" as words Dave says) stay allowed.
const ADVISOR_USE = new RegExp([
  'advisorModel', String.raw`\badvisor\(\)`, String.raw`--advisor\b`, 'ENABLE_DEPRECATED_ADVISOR',
  String.raw`is the \*{0,2}advisor\b`,
  String.raw`\b(call|consult|ask|use|run|turn(ing|ed)? on|enabl)(s|es|ed|ing|e)? (the |an? )?[\x60*]{0,2}\/?advisor\b(?! tool is off)`,
  String.raw`\/advisor (pass|team|check|on|fable|opus|sonnet)\b`,
  String.raw`\bconsult(s|ed|ing)? fable\b`,
].join('|'), 'i');

/**
 * The 1-based line numbers in `text` where ADVISOR_USE matches: a line alone, or a sentence wrapped over a line and the next one
 * (joined by one space; reported at its first line, only when neither line matches alone, so a hit is never counted twice).
 */
const scanText = (text) => {
  const lines = text.split(/\r?\n/);
  const alone = lines.map((l) => ADVISOR_USE.test(l));
  return lines.flatMap((line, i) => {
    if (alone[i]) return [i + 1];
    const next = lines[i + 1];
    return next !== undefined && !alone[i + 1] && ADVISOR_USE.test(`${line.trim()} ${next.trim()}`) ? [i + 1] : [];
  });
};

test('A1 the settings template does not set advisorModel', () => {
  const settings = JSON.parse(readFileSync(TEMPLATE, 'utf8'));
  assert.equal(Object.hasOwn(settings, 'advisorModel'), false, 'advisorModel is set in .claude/settings.json.template');
  assert.equal(settings.env?.CLAUDE_CODE_ENABLE_DEPRECATED_ADVISOR, undefined, 'the template keeps the deprecated advisor on');
});

test('A2 + A3 no rule, agent or skill relies on the advisor tool', () => {
  const sets = SURFACE_SETS();
  console.log(`no-advisor: scanned ${sets.map((s) => `${s.name} ${s.files.length}`).join(', ')}`);
  for (const s of sets) assert.ok(s.files.length >= s.min, `${s.name}: only ${s.files.length} files scanned (floor ${s.min}): the folder moved`);
  const files = SURFACES();
  const hits = files.flatMap((f) => scanText(readFileSync(f, 'utf8')).map((n) => `${relative(ROOT, f)}:${n}`));
  assert.deepEqual(hits, [], `advisor still relied on at: ${hits.join(', ')}`);
});

test('A6 the pattern catches a told-to-use line and allows the off notice and the trigger words', () => {
  for (const bad of ['Consult the advisor before done.', 'Run an /advisor pass first.', 'call advisor() when stuck', 'Fable is the **advisor**', 'use the /advisor team',
    'Run `/advisor opus` at start.', 'consulting the advisor at each step', 'use the `advisor` before done', 'Consult Fable before you commit.', 'enabled the advisor'])
    assert.match(bad, ADVISOR_USE, `missed: ${bad}`);
  for (const ok of ['The advisor tool is off from 2027-01-05.', "Use when the user says 'second opinion' or 'advisor pass'", '`[T3-ADVISOR]` DMs arrive', 'web-lookup-advisor'])
    assert.doesNotMatch(ok, ADVISOR_USE, `false hit: ${ok}`);
  // CLI review of 1861bc04: a sentence wrapped over two lines must still be caught, through the real scanner.
  assert.deepEqual(scanText('# Rule\n\nConsult the\nadvisor before done.\n'), [3], 'missed a told-to-use sentence wrapped over two lines');
  assert.deepEqual(scanText('Text.\n\nThe advisor tool\nis off from 2027-01-05.\n'), [], 'false hit on a wrapped off notice');
});

test('A4 the second-opinion skill sends the call points to Opus-high reviewers', () => {
  assert.ok(existsSync(SKILL), '.claude/skills/second-opinion/SKILL.md is missing');
  const text = readFileSync(SKILL, 'utf8');
  for (const word of ['plan-reviewer', 'critic', 'debug-agent', '`model: opus`', '`effort: high`']) assert.ok(text.includes(word), `SKILL.md does not name ${word}`);
  const description = text.match(/^description: (.*)$/m)?.[1] ?? '';
  for (const point of ['before an approach', 'after a repeated error', 'before a done claim']) {
    assert.ok(description.includes(point), `the description lost the call point "${point}" that every session sees`);
  }
});

test('A5 the model rule and the always-loaded CLAUDE.md template point at second-opinion', () => {
  assert.match(readFileSync(RULE, 'utf8'), /`second-opinion`/, 'agent-model-selection.md does not point at second-opinion');
  // Dave 2026-12-20: with the advisor off, a session with no trigger words never loaded the skill (advisor-off run A).
  // The template's "Skills to load first" list is loaded in every session, so it carries the call points.
  const skillsFirst = readFileSync(join(CLAUDE, 'templates', 'CLAUDE.md.template'), 'utf8').split(/^## /m).find((s) => s.startsWith('Skills to load first')) ?? '';
  assert.match(skillsFirst, /before the approach[\s\S]{0,40}before done[\s\S]{0,20}`second-opinion`/, 'CLAUDE.md template "Skills to load first" does not route multi-step work to second-opinion');
});

test('A7 the second-opinion skill runs a read-only Fable pass on Dave\'s words only', () => {
  const text = readFileSync(SKILL, 'utf8');
  const description = text.match(/^description: (.*)$/m)?.[1] ?? '';
  // The only Fable clause in the description: a topic added to it (spend with no ask) changes this exact text.
  assert.ok(description.includes("(Opus high; Fable only on 'Fable pass' or 'Fable review')"), 'the description changed the Fable trigger clause');
  // 5 = "Fable only on" plus the two trigger phrases in the clause and again in "Use when".
  assert.equal(description.match(/fable/gi)?.length, 5, 'the description names Fable outside the trigger clause and the trigger words');
  const section = text.split(/^## /m).find((s) => s.startsWith('Fable pass')) ?? '';
  assert.ok(section, 'SKILL.md has no "## Fable pass" section');
  assert.match(section, /^Run it only when Dave says "Fable pass" or "Fable review"\. A topic alone never starts it\.$/m, 'the Fable pass is not limited to Dave\'s words (a topic trigger spends without an ask)');
  assert.match(section, /^Spawn `critic` with `model: fable` at every point/m, 'the Fable pass does not spawn `critic` with `model: fable`');
  assert.match(section, /agentType: 'critic', model: 'fable', effort: 'high'/, 'the Workflow form does not run critic on fable at high effort');
  // critic must stay read-only: a Fable pass inherits whatever tools the agent has.
  const critic = readFileSync(join(CLAUDE, 'agents', 'critic.md'), 'utf8').match(/^tools: (.*)$/m)?.[1] ?? '';
  assert.ok(critic && !/\b(Bash|Write|Edit|PowerShell|NotebookEdit|Agent)\b/.test(critic), `critic is no longer read-only: tools ${critic}`);
});

/** A told-to-run git diff --output, in the = form or the space form (both write to any path). */
const GIT_OUTPUT = /git diff --output(=|\s+\S)/;

test('A8 the skill grants no tools and no settings rule pre-approves it, so -p loads it with its own permissions', () => {
  const front = readFileSync(SKILL, 'utf8').split(/^---$/m)[1] ?? '';
  assert.doesNotMatch(front, /^allowed-tools:/m, 'second-opinion declares allowed-tools: -p refuses the load, and an allow rule would hand the grants to unattended runs');
  assert.doesNotMatch(readFileSync(SKILL, 'utf8'), GIT_OUTPUT, 'SKILL.md tells a session to run git diff --output (writes to any path)');
  // CLI review of ac6dd5a2: both forms of the option write a file; the prohibition line must stay allowed.
  for (const bad of ['run `git diff --output=.claude/cache/e2e/x.diff <base>`', 'Run git diff --output /tmp/review.diff <base>'])
    assert.match(bad, GIT_OUTPUT, `missed: ${bad}`);
  assert.doesNotMatch('Never use `git diff --output`: it writes to any path.', GIT_OUTPUT, 'false hit on the prohibition line');
  const settings = JSON.parse(readFileSync(TEMPLATE, 'utf8'));
  const rules = ['allow', 'ask', 'deny'].flatMap((k) => settings.permissions?.[k] ?? []).filter((r) => /^Skill\(second-opinion/.test(r));
  assert.deepEqual(rules, [], `the template carries a rule for the skill: ${rules.join(', ')}`);
});
