// Tests for pr-card-lint.mjs: the deterministic lint of the one-tap PR card (card prflow-one-tap, design note 01-pr-card-design.md). Shadow only: no model,
// no network, no store. Run: node --test scripts/github/pr-card-lint.test.mjs
//
// How the lint can fail, and the row that catches it (each bad card breaks exactly one rule, so a rule that stops working shows):
//   a card names a path that is not in the PR file list, also a bare file name or one with backslashes -> L1, L1b
//   a changed file is missing from the Surfaces lines, or listed under another surface   -> L2a, L2b
//   the band on the card is not the band bandOf gave (title band or Risk band)           -> L3
//   a count (files, plus, minus, tests, checks) is not the source number                 -> L4
//   the card leaves out a required job that did not run, or names another one             -> L4c
//   two lists of such jobs read the same after they are joined, or a wrong list throws   -> L4d, L0
//   the head or the number on the card is not the head or the number of the PR           -> L5
//   Rollback or Not checked is missing                                                   -> L6
//   the card has 150 words or more; a surface with many files and many renames count as one number -> L7, L7b, L7c
//   a HIGH or CRITICAL card, one with a critical file, or one with a red check offers a Recommended option -> L8, L8b
//   the card text holds a listed (holdout) id, or the agent names another PR             -> L9, L9b
//   the title, a file name or the agent text looks like a line that code writes (risk, checks, options) -> L10
//   a line of the agent is much longer than the 25 words that its prompt asks for        -> L11
//   a field is missing or has the wrong type                                             -> L0
//   the card text leaves out the counts, so a reader cannot check them                   -> L-text
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_WORDS, cardText, lintCard, surfaceOf } from './pr-card-lint.mjs';

const HEAD = 'a'.repeat(40);
const FILES = [
  { path: 'scripts/github/ship-ask.mjs', additions: 40, deletions: 5 },
  { path: 'scripts/github/ship-ask.test.mjs', additions: 30, deletions: 0 },
  { path: 'docs/coordination/standard.md', additions: 2, deletions: 1 },
];
const facts = (over = {}) => ({ pr: 42, head: HEAD, band: 'HIGH', files: FILES, checks: { total: 8, green: 8 }, tests: { run: 12, pass: 12, fail: 0 }, listedIds: ['987654321'], ...over });
const goodCard = (over = {}) => ({
  pr: 42,
  head: HEAD,
  band: 'HIGH',
  title: 'ship-ask says why it asks',
  does: 'When ship-ask asks the Open PR question, it prints one line with the reason.',
  effect: 'You see why a question comes. Nothing else you do changes.',
  surfaces: [
    { surface: 'scripts', files: ['scripts/github/ship-ask.mjs', 'scripts/github/ship-ask.test.mjs'] },
    { surface: 'docs', files: ['docs/coordination/standard.md'] },
  ],
  counts: { files: 3, plus: 72, minus: 6, tests: { run: 12, pass: 12, fail: 0 }, checks: { total: 8, green: 8 } },
  renames: [],
  critical: [],
  readAt: '2026-12-23T01:52:00.000Z',
  risk: { band: 'HIGH' },
  notChecked: 'The card prose is model-written. Stamp rows are local files.',
  rollback: 'Revert the merge commit.',
  options: [{ label: 'Hold' }, { label: 'Approve and merge' }],
  ...over,
});
const failsOf = (card, f = facts()) => lintCard({ card, facts: f }).fails.map((x) => x.rule);

test('L-good: a card that matches its facts passes with no fails', () => {
  const r = lintCard({ card: goodCard(), facts: facts() });
  assert.deepEqual(r.fails, []);
  assert.equal(r.ok, true);
});

test('L0: a missing field or a wrong type is a shape fail, never a throw', () => {
  for (const bad of [{ head: undefined }, { surfaces: 'scripts' }, { counts: null }, { options: [] }, { does: 5 }]) {
    assert.deepEqual(failsOf(goodCard(bad)), ['L0'], JSON.stringify(Object.keys(bad)));
  }
  assert.deepEqual(lintCard({ card: null, facts: facts() }).fails.map((x) => x.rule), ['L0']);
  for (const missing of [{ every: 5 }, {}, 5, true]) assert.deepEqual(failsOf(goodCard({ counts: { ...goodCard().counts, checks: { total: 8, green: 8, missing } } })), ['L0'], `missing ${JSON.stringify(missing)}`);
});

test('L1: a path in the card text that is not in the PR file list fails', () => {
  assert.deepEqual(failsOf(goodCard({ effect: 'It also changes scripts/github/land-pr.ps1 for you.' })), ['L1']);
  assert.deepEqual(failsOf(goodCard()), [], 'every named path is in the list');
});

test('L1b: a bare file name, a path with backslashes and an extra file on a Surfaces line must be in the list too', () => {
  assert.deepEqual(failsOf(goodCard({ effect: 'It also changes land-recheck.mjs for you.' })), ['L1'], 'a bare name');
  assert.deepEqual(failsOf(goodCard({ effect: 'It also changes scripts\\sync-wrapper.ps1 for you.' })), ['L1'], 'backslashes');
  assert.deepEqual(failsOf(goodCard({ effect: 'It also changes docs\\ship-ask.mjs for you.' })), ['L1'], 'a changed file name in another folder');
  assert.deepEqual(failsOf(goodCard({ effect: 'ship-ask.mjs, scripts\\github\\ship-ask.mjs and Node.js stay the same.' })), [], 'changed files and a product name');
  assert.deepEqual(failsOf(goodCard({ surfaces: [...goodCard().surfaces, { surface: 'opc', files: ['opc/extra.py'] }] })), ['L1'], 'an extra file');
  assert.deepEqual(failsOf(goodCard({ effect: 'It also changes decision-gate.ts for you.' })), ['L1'], 'a TypeScript file');
  assert.deepEqual(failsOf(goodCard({ title: 'Docs for land-recheck.mjs' })), [], 'the builder wrote the title, and the agent cannot change it');
  const odd = [{ path: '.coderabbit.yaml', additions: 1, deletions: 0 }, { path: '.claude/settings.json.template', additions: 1, deletions: 0 }];
  const card = goodCard({ does: 'It changes .coderabbit.yaml and settings.json.template.', surfaces: [{ surface: 'other', files: ['.coderabbit.yaml'] }, { surface: 'claude', files: ['.claude/settings.json.template'] }], counts: { ...goodCard().counts, files: 2, plus: 2, minus: 0 } });
  assert.deepEqual(failsOf(card, facts({ files: odd })).filter((r) => r === 'L1'), [], 'a name with two dots is one name');
});

test('L2a: a changed file that no Surfaces line lists fails', () => {
  const card = goodCard({ surfaces: [{ surface: 'scripts', files: ['scripts/github/ship-ask.mjs', 'scripts/github/ship-ask.test.mjs'] }] });
  assert.deepEqual(failsOf(card), ['L2a']);
});

test('L2b: a file listed under another surface than its own fails', () => {
  const card = goodCard({ surfaces: [{ surface: 'docs', files: ['scripts/github/ship-ask.mjs', 'scripts/github/ship-ask.test.mjs', 'docs/coordination/standard.md'] }] });
  assert.deepEqual(failsOf(card), ['L2b']);
  assert.equal(surfaceOf('scripts/github/ship-ask.mjs'), 'scripts');
  assert.equal(surfaceOf('.claude/hooks/src/decision-gate.ts'), 'hooks');
  assert.equal(surfaceOf('.claude/hooks/dist/decision-gate.mjs'), 'hooks');
  assert.equal(surfaceOf('.claude/rules-ondemand/seat-role.md'), 'rules');
  assert.equal(surfaceOf('.claude/skills/x/SKILL.md'), 'skills');
  assert.equal(surfaceOf('.claude/agents/critic.md'), 'agents');
  assert.equal(surfaceOf('apps/agentic-os/src/a.ts'), 'app');
  assert.equal(surfaceOf('.github/workflows/ccv3-checks.yml'), 'ci');
  assert.equal(surfaceOf('docs/coordination/standard.md'), 'docs');
  assert.equal(surfaceOf('review-router.config.json'), 'config');
});

test('L3: a band that is not the facts band fails, in the band field or in the Risk line', () => {
  assert.deepEqual(failsOf(goodCard({ band: 'LOW' })), ['L3']);
  assert.deepEqual(failsOf(goodCard({ risk: { band: 'MID' } })), ['L3']);
});

test('L4: each count must be the source number', () => {
  const c = (counts) => goodCard({ counts: { ...goodCard().counts, ...counts } });
  assert.deepEqual(failsOf(c({ files: 4 })), ['L4'], 'files');
  assert.deepEqual(failsOf(c({ plus: 73 })), ['L4'], 'plus');
  assert.deepEqual(failsOf(c({ minus: 5 })), ['L4'], 'minus');
  assert.deepEqual(failsOf(c({ tests: { run: 12, pass: 11, fail: 1 } })), ['L4'], 'tests');
  assert.deepEqual(failsOf(c({ checks: { total: 8, green: 7 } })), ['L4'], 'checks');
});

test('L4b: a card with no test counts passes only when the source has none; made-up or dropped counts fail', () => {
  const none = goodCard({ counts: { ...goodCard().counts, tests: null } });
  assert.deepEqual(failsOf(none, facts({ tests: null })), [], 'none on both sides');
  assert.deepEqual(failsOf(goodCard(), facts({ tests: null })), ['L4'], 'made up');
  assert.deepEqual(failsOf(none), ['L4'], 'dropped');
});

test('L4c: the jobs that did not run must be the ones of the source, and the card text names them', () => {
  const at = (missing) => ({ total: 10, green: 8, ...(missing ? { missing } : {}) });
  const c = (missing) => goodCard({ counts: { ...goodCard().counts, checks: at(missing) } });
  const f = facts({ checks: at(['hooks', 'agentic-os']) });
  assert.deepEqual(failsOf(c(['hooks', 'agentic-os']), f), []);
  assert.match(cardText(c(['hooks', 'agentic-os'])), /8 of 10 checks are green\. Did not run: hooks, agentic-os\./);
  for (const bad of [null, [], ['hooks'], ['hooks', 'trivy']]) assert.deepEqual(failsOf(c(bad), f), ['L4'], JSON.stringify(bad));
  assert.deepEqual(failsOf(c('hooks'), f), ['L0'], 'a text is no list');
  assert.deepEqual(failsOf(c([5]), f), ['L0'], 'a number is no job name');
});

test('L4d: one job name that holds two names is not the list of the source, and a list of the source that is no list is a fail, never a throw', () => {
  const at = (missing) => ({ total: 10, green: 8, missing });
  const c = (missing) => goodCard({ counts: { ...goodCard().counts, checks: at(missing) } });
  assert.deepEqual(failsOf(c(['hooks agentic-os']), facts({ checks: at(['hooks', 'agentic-os']) })), ['L4']);
  for (const odd of [5, 'hooks', { join: 5 }]) assert.deepEqual(failsOf(c([]), facts({ checks: at(odd) })), ['L4'], JSON.stringify(odd));
  for (const none of [undefined, null, []]) assert.deepEqual(failsOf(c([]), facts({ checks: at(none) })), [], `control: ${JSON.stringify(none)} is an empty list`);
});

test('L5: a head that is not the PR head fails, also a short sha', () => {
  assert.deepEqual(failsOf(goodCard({ head: 'b'.repeat(40) })), ['L5']);
  assert.deepEqual(failsOf(goodCard({ head: HEAD.slice(0, 7) })), ['L5']);
  assert.deepEqual(failsOf(goodCard({ pr: 43 })), ['L5'], 'the number of another PR');
});

test('L6: an empty Rollback or Not checked line fails', () => {
  assert.deepEqual(failsOf(goodCard({ rollback: '' })), ['L6']);
  assert.deepEqual(failsOf(goodCard({ notChecked: '   ' })), ['L6']);
});

test('L7: 150 words or more fails; one word less passes', () => {
  assert.equal(MAX_WORDS, 150);
  const base = cardText(goodCard()).split(/\s+/).filter(Boolean).length;
  const filler = (n) => Array.from({ length: n }, (_, i) => `w${i}`).join(' ');
  assert.deepEqual(failsOf(goodCard({ notChecked: `${goodCard().notChecked} ${filler(MAX_WORDS - base)}` })), ['L7'], 'exactly 150');
  assert.deepEqual(failsOf(goodCard({ notChecked: `${goodCard().notChecked} ${filler(MAX_WORDS - base - 1)}` })), [], '149');
});

test('L7b: the names of a surface with more than 10 files do not count as words', () => {
  const many = Array.from({ length: 200 }, (_, i) => ({ path: `docs/n${i}.md`, additions: 1, deletions: 0 }));
  const card = goodCard({ surfaces: [{ surface: 'docs', files: many.map((f) => f.path) }], counts: { ...goodCard().counts, files: 200, plus: 200, minus: 0 } });
  assert.deepEqual(failsOf(card, facts({ files: many })), []);
});

test('L7c: more than 3 renames show a number', () => {
  const renames = Array.from({ length: 4 }, (_, i) => ({ from: `docs/a${i}.md`, to: `docs/b${i}.md` }));
  assert.match(cardText(goodCard({ renames })), /\nRenamed: 4 files\n/);
  assert.match(cardText(goodCard({ renames: renames.slice(0, 3) })), /Renamed: docs\/a2\.md -> docs\/b2\.md/);
});

test('L8: a HIGH or CRITICAL card with a Recommended option fails; a LOW card may have one', () => {
  const rec = [{ label: 'Approve and merge (Recommended)' }, { label: 'Hold' }];
  assert.deepEqual(failsOf(goodCard({ options: rec })), ['L8']);
  assert.deepEqual(failsOf(goodCard({ band: 'CRITICAL', risk: { band: 'CRITICAL' }, options: rec }), facts({ band: 'CRITICAL' })), ['L8']);
  const low = facts({ band: 'LOW' });
  assert.deepEqual(failsOf(goodCard({ band: 'LOW', risk: { band: 'LOW' }, options: rec }), low), []);
});

test('L8b: a card with a critical file below HIGH may not have a Recommended option', () => {
  const rec = [{ label: 'Approve and merge (Recommended)' }, { label: 'Hold' }];
  assert.deepEqual(failsOf(goodCard({ band: 'ELEVATED', risk: { band: 'ELEVATED' }, options: rec }), facts({ band: 'ELEVATED', critical: ['scripts/github/pre-pr.mjs'] })), ['L8']);
  const red = { total: 8, green: 7 };
  assert.deepEqual(failsOf(goodCard({ band: 'LOW', risk: { band: 'LOW' }, options: rec, counts: { ...goodCard().counts, checks: red } }), facts({ band: 'LOW', checks: red })), ['L8'], 'a red check');
  const gone = { total: 8, green: 8, missing: ['hooks'] };
  assert.deepEqual(failsOf(goodCard({ band: 'LOW', risk: { band: 'LOW' }, options: rec, counts: { ...goodCard().counts, checks: gone } }), facts({ band: 'LOW', checks: gone })), ['L8'], 'a job that did not run, also when the total leaves it out');
});

test('L-text: the text of a card names the PR, the head, who wrote each line, and the file, line, check and test counts', () => {
  assert.match(cardText(goodCard()), /^Approve and merge PR 42 at aaaaaaa\?\nTitle, by the builder: ship-ask says why it asks\nDoes: When ship-ask.*\nEffect: You see why/);
  assert.match(cardText(goodCard()), /At 2026-12-22 19:52 Central: 3 files, \+72 -6\. 8 of 8 checks are green\. 12 of 12 tests pass\./);
  assert.doesNotMatch(cardText(goodCard({ counts: { ...goodCard().counts, tests: null } })), /tests pass/);
});

test('L9: a listed id in the card text fails, and the fail names a count, never the id', () => {
  const card = goodCard({ does: 'It is the same change as pull/987654321 for you.' });
  const r = lintCard({ card, facts: facts() });
  assert.deepEqual(r.fails.map((x) => x.rule), ['L9']);
  assert.ok(!JSON.stringify(r).includes('987654321'), 'the lint output never prints the id');
});

test('L9b: the agent may name this PR and no other one; the fail names a count, never the number', () => {
  assert.deepEqual(failsOf(goodCard({ does: 'PR 42 prints one line with the reason.' })), []);
  assert.deepEqual(failsOf(goodCard({ does: 'PR **42** prints one line with the reason.' })), []);
  // A screen draws "PR **7788**" as "PR 7788", so the text without the signs of Markdown counts too.
  for (const does of ['It finishes the work of PR #7788.', 'It follows pull/7788.', 'See #7788.', 'It follows pull request 7788.', 'See PR: 7788.', 'See PR **7788**.', 'See #`7788`.', 'It follows pull request __7788__.']) {
    const r = lintCard({ card: goodCard({ does }), facts: facts() });
    assert.deepEqual(r.fails.map((x) => x.rule), ['L9'], does);
    assert.ok(!JSON.stringify(r).includes('7788'), 'no number in the output');
  }
});

test('L9c: the name of a file in the diff is no reference to another PR, also when it holds "PR_" and a number; beside such a name a reference still fails', () => {
  const named = (does) => {
    const f = facts();
    f.files = [...f.files, ...['docs/PR_7788.md', 'docs/PR7788.md', 'docs/7788.md', 'docs/pull/7788.md', 'fixtures/PR7788'].map((path) => ({ path, status: 'added', additions: 1, deletions: 0 }))];
    return lintCard({ card: goodCard({ does }), facts: f }).fails.filter((x) => x.rule === 'L9').length;
  };
  for (const does of ['It updates docs/PR_7788.md for you.', 'It updates PR_7788.md for you.', 'It updates docs/PR7788.md, and PR 42 stays.', 'It opens the PR docs/PR_7788.md 3 times.', 'It updates docs/7788.md for you.', 'It updates docs/pull/7788.md for you.', 'It updates docs/PR_7788.md.', "It keeps docs/PR_7788.md's text."]) assert.equal(named(does), 0, does);
  for (const does of ['It updates docs/PR_7788.md of PR **7788**.', 'It follows PR_7788 for you.', 'It follows PR7788 for you.', 'It follows pull/7788 for you.', 'It updates PR **7788**.md for you.', 'It follows PR 7788.md for you.', 'It follows #7788.md for you.']) assert.equal(named(does), 1, does);
  // Only a complete name is the file: with more characters behind it the text names something else.
  for (const does of ['It updates docs/PR7788.md-backup for you.', 'It updates docs/PR_7788.md_backup for you.', 'It updates docs/PR_7788.md/old for you.', 'It updates docs/PR_7788.md@2 for you.', 'It updates docs/PR_7788.md+old for you.', 'It updates docs/PR_7788.md~ for you.']) assert.equal(named(does), 1, does);
});

test('L10: a title or an agent line that looks like a line of the code fails', () => {
  for (const claim of ['Small fix. Risk LOW.', 'A fix, 12 of 12 checks are green', 'Approve and merge this fix', 'A fix (Recommended)', 'A fix. Risk: low', 'Risk\u00a0 LOW', 'Risk is LOW', '50/50 tests pass', 'All checks are green', 'Recommended: approve now', '8 out of 8 checks green', 'A fix. Did not run: none.']) {
    assert.deepEqual(failsOf(goodCard({ title: claim })), ['L10'], claim);
    assert.deepEqual(failsOf(goodCard({ does: claim })), ['L10'], claim);
  }
  for (const plain of ['Two files join the list that forces risk band HIGH, and it marks the recommended option.', 'Step 2 of 3: a land waits for all checks', 'The card names a job that did not run']) {
    assert.deepEqual(failsOf(goodCard({ does: plain })), [], plain);
    assert.deepEqual(failsOf(goodCard({ title: plain })), [], plain);
  }
  const name = 'docs/x Risk LOW (Recommended).md';
  assert.ok(failsOf(goodCard({ surfaces: [...goodCard().surfaces, { surface: 'docs', files: [name] }] })).includes('L10'), 'a file name');
});

test('L11: a Does or Effect line of more than 30 words fails; one of 30 words passes, and a dash is no word', () => {
  const line = (n) => `It ${Array.from({ length: n - 1 }, (_, i) => `w${i}`).join(' ')}`;
  for (const key of ['does', 'effect']) {
    assert.deepEqual(failsOf(goodCard({ [key]: line(31) })), ['L11'], key);
    assert.deepEqual(failsOf(goodCard({ [key]: line(30) })), [], key);
    assert.deepEqual(failsOf(goodCard({ [key]: `${line(30)} -` })), [], key);
  }
  assert.match(lintCard({ card: goodCard({ does: line(31) }), facts: facts() }).fails[0].msg, /^Does has 31 words, the limit is 30$/);
  assert.deepEqual(failsOf(goodCard({ title: line(31) })), [], 'the builder wrote the title');
});
