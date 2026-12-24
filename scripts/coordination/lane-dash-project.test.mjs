/**
 * lane-dash-project.test -- the shared projectOf module for the lane dashboard export.
 *
 *   node --test scripts/coordination/lane-dash-project.test.mjs
 *
 * Pure tests: no database. Each test names the change that breaks it.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileRules, loadProjectRules, projectOf, UNASSIGNED } from './lane-dash-project.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RULES_FILE = path.join(HERE, 'lane-projects.json');
const compile = (projects) => compileRules({ version: 1, projects });

describe('projectOf: sparse rules never throw (defect e)', () => {
  it('a rule with only a key matches nothing and does not throw', () => {
    // Breaks if projectOf reads rule.ids.includes or new RegExp(rule.idRe) without a default.
    const rules = compile([{ key: 'only-key' }]);
    assert.equal(projectOf({ id: 'anything', track: 'x' }, rules), UNASSIGNED);
  });

  it('a missing idRe is skipped, it does not become new RegExp(undefined) that matches every id', () => {
    // Breaks if the code runs new RegExp(undefined): that is /(?:)/ and matches every id.
    const rules = compile([{ key: 'ids-only', ids: ['exact-id'] }, { key: 'other', idRe: '^other-' }]);
    assert.equal(projectOf({ id: 'exact-id' }, rules), 'ids-only');
    assert.equal(projectOf({ id: 'random-lane' }, rules), UNASSIGNED);
    assert.equal(projectOf({ id: 'other-1' }, rules), 'other');
  });

  it('tracks given as a string is treated as no tracks (no substring match)', () => {
    // Breaks if tracks is not normalized to an array: 'review-engine'.includes('review') is true.
    const rules = compile([{ key: 'p', tracks: 'review-engine' }]);
    assert.equal(projectOf({ id: 'x', track: 'review' }, rules), UNASSIGNED);
  });

  it('a lane or rule set with missing fields returns unassigned', () => {
    // Breaks if projectOf dereferences lane.id or the rules object without a guard.
    const rules = compile([{ key: 'p', idRe: '^p-' }]);
    for (const lane of [undefined, null, {}, { id: 42 }, { id: null, track: null }]) {
      assert.equal(projectOf(lane, rules), UNASSIGNED);
    }
    assert.equal(projectOf({ id: 'p-1' }, undefined), UNASSIGNED);
    assert.equal(projectOf({ id: 'p-1' }, { projects: 'nope' }), UNASSIGNED);
  });
});

describe('compileRules: idRe must start with ^ (defect e)', () => {
  it('rejects an idRe that does not start with ^ and names the rule key', () => {
    // Breaks if the ^ check is removed: an unanchored regex matches mid-id.
    assert.throws(() => compile([{ key: 'loose', idRe: 'guard' }]), /loose.*\^/s);
  });

  it('rejects an empty idRe, a lone ^ and a non-string idRe', () => {
    // Breaks if the check is "truthy" instead of "string starting with ^ with a non-empty body".
    for (const idRe of ['', '^', 42, {}]) {
      assert.throws(() => compile([{ key: 'bad', idRe }]), /bad/, JSON.stringify(idRe));
    }
  });

  it('rejects an idRe that parses only because the wrapper balances it', () => {
    // Breaks if new RegExp(idRe) is not run alone first: '^a)|(b' becomes the valid ^(?:a)|(b) when wrapped.
    assert.throws(() => compile([{ key: 'wrapped', idRe: '^a)|(b' }]), /wrapped.*does not parse/s);
  });

  it('rejects a regex that does not parse, naming the rule key', () => {
    // Breaks if new RegExp errors escape without the rule key.
    assert.throws(() => compile([{ key: 'broken', idRe: '^(' }]), /broken/);
  });

  it('anchors every alternative: ^a|b does not match "xb"', () => {
    // Breaks if the module compiles the raw idRe: the second alternative would be unanchored.
    const rules = compile([{ key: 'p', idRe: '^foo-|bar-' }]);
    assert.equal(projectOf({ id: 'bar-1' }, rules), 'p');
    assert.equal(projectOf({ id: 'foo-1' }, rules), 'p');
    assert.equal(projectOf({ id: 'xbar-1' }, rules), UNASSIGNED);
  });

  it('rejects a rule without a key and a duplicate key', () => {
    // Breaks if a keyless rule is accepted: projectOf would return undefined.
    assert.throws(() => compile([{ idRe: '^a-' }]), /key/);
    assert.throws(() => compile([{ key: 'a' }, { key: 'a' }]), /duplicate/i);
  });

  it('rejects the reserved key unassigned', () => {
    // Breaks if a rule can claim the fallback key.
    assert.throws(() => compile([{ key: UNASSIGNED }]), /unassigned/);
  });
});

describe('projectOf: order', () => {
  it('first matching rule wins; ids and idRe run before tracks; tracks only after every rule', () => {
    // Breaks if the track pass is merged into the first pass (an earlier track would beat a later idRe).
    const rules = compile([
      { key: 'a', tracks: ['t'] },
      { key: 'b', idRe: '^b-' },
      { key: 'c', idRe: '^b-' },
    ]);
    assert.equal(projectOf({ id: 'b-1', track: 't' }, rules), 'b');
    assert.equal(projectOf({ id: 'z', track: 't' }, rules), 'a');
    assert.equal(projectOf({ id: 'z', track: 'u' }, rules), UNASSIGNED);
  });
});

describe('the committed lane-projects.json', () => {
  const rules = loadProjectRules(RULES_FILE);

  it('compiles, and no project is greymatter-design (its own board)', () => {
    // Breaks if the file gains a rule with a bad idRe, or the greymatter rule returns.
    assert.ok(rules.projects.length >= 8);
    assert.ok(!rules.projects.some((p) => p.key === 'greymatter-design'));
  });

  it('every terminal lane maps to its own project', () => {
    // Breaks if an idRe edit (for example the guard regex rewrite) drops a terminal lane out of its project.
    for (const p of rules.projects) {
      for (const id of p.terminalLanes) assert.equal(projectOf({ id, track: 'unsorted' }, rules), p.key, `${id} -> ${p.key}`);
    }
  });

  it('every ids entry reaches its own rule, and prepr-coord reaches pr-flow', () => {
    // Breaks if an earlier rule (for example review-engine prepr-) captures an id that a later rule lists.
    for (const p of rules.projects) {
      for (const id of p.ids) assert.equal(projectOf({ id, track: 'unsorted' }, rules), p.key, `ids ${id} -> ${p.key}`);
    }
    for (const id of ['prepr-coord', 'prepr-coord-x']) assert.equal(projectOf({ id, track: 'unsorted' }, rules), 'pr-flow', id);
    assert.equal(projectOf({ id: 'prepr-stamp', track: 'unsorted' }, rules), 'pr-flow');
  });

  it('the pre-pr cards belong to PR flow, and the open cards that no rule matched have a goal', () => {
    // Breaks if a rule edit leaves real cards unassigned again (card pages-v2-data-run-export, step 7).
    const map = {
      'prepr-worker-caps': 'pr-flow', 'pre-pr-run-lock': 'pr-flow', 'stamp-check-in-decision-gate': 'pr-flow', 'tap-spend-after-create': 'pr-flow',
      'pages-v2-data-run-export': 'agentic-os-bridge', 'pages-update-mode': 'agentic-os-bridge',
      'tla-ts-model-check-pilot': 'toolchain-gates', 'temp-reaper-apply-prep': 'toolchain-gates', 'tracker-hook-mcp-matcher': 'toolchain-gates', 'small-fixes-1223': 'toolchain-gates',
      'prompts-opus-5-6-update': 'memory-and-skills', 'fourth-design-removal': 'memory-and-skills', 'unhobble-w0-baseline': 'memory-and-skills',
      're-ready-enforce-flip': 'review-engine',
    };
    for (const [id, want] of Object.entries(map)) assert.equal(projectOf({ id, track: 'unsorted' }, rules), want, id);
  });

  it('guard ids still map after the idRe was anchored', () => {
    // Breaks if the guard idRe rewrite loses the (^|-)guard(-|$) behaviour.
    for (const id of ['guard-prompt-text-fp', 'package-guard-residuals', 'x-guard', 'a-b-guard-c', 'guard-x']) {
      assert.equal(projectOf({ id, track: 'unsorted' }, rules), 'guard-hardening', id);
    }
    assert.equal(projectOf({ id: 'safeguard-x', track: 'unsorted' }, rules), UNASSIGNED);
  });

  it('a few real ids land where the project map put them', () => {
    // Breaks if a prefix is dropped from a rule.
    const map = { 're-cr-retire-gate': 'review-engine', 'trex-verify': 'trex', 'lane-dashboard': 'lane-board', 'sdlc-os': 'agentic-os-bridge', 'zzz-new-thing': UNASSIGNED };
    for (const [id, want] of Object.entries(map)) assert.equal(projectOf({ id, track: 'unsorted' }, rules), want, id);
  });

  it('loadProjectRules throws a clear error for a missing file and for bad JSON', () => {
    // Breaks if a read error escapes as an unrelated message.
    assert.throws(() => loadProjectRules(path.join(HERE, 'no-such-rules.json')), /no-such-rules/);
    const tmp = path.join(fs.mkdtempSync(path.join(fs.realpathSync.native(process.env.TEMP || '/tmp'), 'dash-rules-')), 'r.json');
    fs.writeFileSync(tmp, '{not json');
    assert.throws(() => loadProjectRules(tmp), /r\.json/);
  });
});

// lane-progress-goal-map: the lanes made 2026-11-23 to 2026-12-01 had no rule and counted as Unassigned.
// Each family below is one prefix rule. A row lists real ids and one invented future id of the same family.
describe('the committed lane-projects.json: the cards of 2026-11-23 to 12-01 have a project', () => {
  const rules = loadProjectRules(RULES_FILE);
  const families = {
    'software-factory': ['factory-eval', 'factory-first-customer', 'factory-gate-list', 'factory-repo-config', 'factory-next-card-x'],
    coordination: ['seat-friction-counts', 'seat-wrap-all-skill', 'seat-clear-breakpoint', 'wrap-all-limits-2', 'night-wrap-skill', 'scan-listed-overlap-mask', 'listed-id-scan-tool', 'changed-files-renames', 'rename-readers-both-paths', 'run-lock-heavy-4', 'run-lock-memory-only', 'friction-counts-kind', 'friction-counts-lock-snapshot', 'head-report-fail-closed', 'post-land-followups', 'cascade-target-fixes'],
    'toolchain-gates': ['semgrep-size-skip', 'semgrep-timeout-large-files', 'settings-template-load-fail', 'canon-home-twin-flake', 'atomic-write-lock-timeout', 'shell-parser-pwsh-budget', 'claim-sql-5b-flake', 'wk14-ready-state', 'fix-cr-paid-post-clock-rows', 'hg5-no-store-link', 'crlf-worktree-repair', 'machine-sleep-fix', 'machine-hygiene-tool', 'ccv3-system-map-generator', 'ccv3-system-map-followups', 'ccv3-upgrades-status-page', 'map-writer-race', 'embedding-daemon-idle-exit', 'impeccable-update', 'zizmor-decision-1110', 'cs-semgrep-triage-trial', 'ops-state-backup-nightly', 'ops-backup-drill-deadline-cleanup', 'main-ci-no-cancel', 'wait-ci-c4-timing', 'tooling-quick-wins-1127', 'rules-budget-trim'],
    'pr-flow': ['shipask-killed-run-slot', 'lockfile-prepr-skip', 'ccv3-ready-flag-first', 'app-pr-ready-land', 'gh-graphql-file-query-gate', 'decision-append-log', 'decision-store-stale-offers', 'repo-from-folder'],
    'review-engine': ['cli-cap-remove', 'judge-calibrate-minors', 'answer-key-lists-in-step', 'review-pick-answer-key-filter', 'review-autoconfirm-below-high'],
    'agentic-os-bridge': ['aos-tracker', 'aos-tracker-b', 'aos-plain-lines', 'aos-seat-minors-795', 'pages-update', 'plugin-gpaa-p1-p4', 'mods-noask-closing-lines'],
    'memory-and-skills': ['rule-router-mark-per-session', 'rule-router-inject-cap', 'auto-compact-facts-probe', 'builder-autocompact-trial', 'clear-breakpoint-name-match'],
    'lane-board': ['apply-kanban-0004-test', 'phone-push-trial-read'],
  };
  for (const [project, ids] of Object.entries(families)) {
    it(`${project}: ${ids.length} ids map to it`, () => {
      // Breaks if a prefix of this family is dropped from its idRe, or an earlier project captures one of these ids.
      for (const id of ids) assert.equal(projectOf({ id, track: 'unsorted' }, rules), project, id);
    });
  }

  it('software-factory is a project row, and pr-flow is open again', () => {
    // Breaks if the factory row is removed, or pr-flow loses its open terminal lanes and shows Done.
    const factory = rules.projects.find((p) => p.key === 'software-factory');
    assert.ok(factory && factory.goal && factory.done, 'software-factory row with goal and done');
    const prFlow = rules.projects.find((p) => p.key === 'pr-flow');
    for (const id of ['shipask-killed-run-slot', 'ccv3-ready-flag-first']) assert.ok(prFlow.terminalLanes.includes(id), `pr-flow terminal ${id}`);
  });

  it('a lane with no project stays Unassigned', () => {
    // Breaks if a rule grows so wide that it takes any id: the Unassigned count would hide new cards.
    for (const id of ['video-intake', 'zzz-new-thing']) assert.equal(projectOf({ id, track: 'unsorted' }, rules), UNASSIGNED, id);
  });
});

describe('compileRules: next_goal (fleetops-category-expand)', () => {
  it('keeps a next_goal string and turns anything else into an empty string', () => {
    // Breaks if the rules reader drops next_goal: it never reaches projects.json.
    const r = compile([{ key: 'a', next_goal: 'Ship it.' }, { key: 'b', next_goal: 7 }, { key: 'c' }]);
    assert.deepEqual(r.projects.map((p) => p.next_goal), ['Ship it.', '', '']);
  });
});

describe('dated rules in the one loader (counsel T2, card si-project-map)', () => {
  const dated = [
    { key: 'p', idRe: '^land-', until: '2026-06-01T00:00:00-05:00' },
    { key: 'p', idRe: '^land-', since: '2026-06-01T00:00:00-05:00' },
    { key: 'q', idRe: '^other-', since: '2026-03-01T00:00:00-06:00', until: '2026-04-01T00:00:00-06:00' },
  ];

  it('one key with two non-overlapping ranges compiles, and projectOf takes the time of the claim', () => {
    // Breaks if compileRules throws duplicate key for dated rules, or ignores since and until.
    const rules = compile(dated);
    assert.equal(projectOf({ id: 'land-x' }, rules, Date.parse('2026-05-01T00:00:00-05:00')), 'p');
    assert.equal(projectOf({ id: 'other-1' }, rules, Date.parse('2026-03-15T00:00:00-06:00')), 'q');
    assert.equal(projectOf({ id: 'other-1' }, rules, Date.parse('2026-04-02T00:00:00-06:00')), UNASSIGNED);
  });

  it('overlapping ranges of one key, and a date with no offset, are refused', () => {
    // Breaks if the loader skips the overlap check or reads a bare date as local time.
    assert.throws(() => compile([{ key: 'p', idRe: '^a' }, { key: 'p', idRe: '^b' }]), /duplicate key/);
    assert.throws(() => compile([{ key: 'p', idRe: '^a', until: '2026-06-01T00:00:00Z' }, { key: 'p', idRe: '^b', since: '2026-05-01T00:00:00Z' }]), /overlap/);
    assert.throws(() => compile([{ key: 'p', idRe: '^a', since: '2026-06-01T00:00:00' }]), /offset/);
  });

  it('without a time, projects holds only the rules in force now, so the dashboard export never sees a duplicate key', () => {
    // Breaks if rules.projects keeps every dated copy of a key.
    const rules = compile(dated);
    assert.equal(rules.projects.filter((p) => p.key === 'p').length, 1);
    assert.equal(rules.projects.some((p) => p.key === 'q'), false);
  });
});
