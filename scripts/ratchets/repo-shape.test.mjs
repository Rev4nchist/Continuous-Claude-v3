// The repo-state rules that a bot prompt held before (card llm-rules-to-semgrep). Each test builds a small git repo.
// Run: node --test scripts/ratchets/repo-shape.test.mjs
// Failure modes:
//   RS1 a file under .claude/rules/ passes, and every rule loads twice
//   RS2 a tracked .claude/settings.json passes, and its hooks drift from the template
//   RS3 a new hook source that the template does not register passes
//   RS4 a listed name that is registered or gone stays on the list, so the list never shrinks
//   RS5 a folder with no hook source passes (nothing was checked)
//   RS6 a PR adds a name to the baseline and the hook never gets registered (the list grows against the base branch)
//   RS7 .claude/Rules or .claude/Settings.json passes on a runner whose git matches case, and Windows loads it as the real folder
//   RS8 a hook named guard counts as registered because the template names package-install-guard.mjs
//   RS9 a hook that imports stdin by name is not seen as a hook that reads stdin
//   RS10 a flag with no value stops with a stack trace, not a "not checked" line
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'repo-shape.mjs');
const HOOK = 'process.stdin.on("data", () => {});\n';
const TEMPLATE = JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node a.mjs' }] }] } });
const CLEAN = { '.claude/settings.json.template': TEMPLATE, '.claude/hooks/src/a.ts': HOOK, '.claude/hooks/src/helper.ts': 'export const x = 1;\n' };

// base: the unregistered list of the base branch (the CI growth check); undefined: no base check.
function run(files, unregistered = [], base) {
  const dir = mkdtempSync(path.join(tmpdir(), 'repo-shape-'));
  try {
    const put = (rel, text) => {
      mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      writeFileSync(path.join(dir, rel), text);
    };
    for (const [rel, text] of Object.entries(files)) put(rel, text);
    put('baseline.json', JSON.stringify({ unregistered }));
    const args = [SCRIPT, '--repo', dir, '--baseline', path.join(dir, 'baseline.json')];
    if (base) {
      put('base.json', JSON.stringify({ unregistered: base }));
      args.push('--base', path.join(dir, 'base.json'));
    }
    for (const g of [['init', '-q'], ['add', '-f', '-A']]) assert.equal(spawnSync('git', g, { cwd: dir, windowsHide: true }).status, 0);
    const r = spawnSync(process.execPath, args, { encoding: 'utf8', windowsHide: true });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a clean repo passes', () => {
  const r = run(CLEAN);
  assert.equal(r.code, 0, r.out);
});

test('RS1 + RS2: a rules folder file and a tracked settings.json fail', () => {
  const rules = run({ ...CLEAN, '.claude/rules/x.md': '# x\n' });
  assert.equal(rules.code, 1);
  assert.match(rules.out, /\.claude\/rules\/x\.md/);
  const settings = run({ ...CLEAN, '.claude/settings.json': TEMPLATE });
  assert.equal(settings.code, 1);
  assert.match(settings.out, /settings\.json is tracked/);
});

test('RS3 + RS4: an unregistered hook fails unless listed, and the list may not go stale', () => {
  const files = { ...CLEAN, '.claude/hooks/src/b.ts': HOOK };
  const fresh = run(files);
  assert.equal(fresh.code, 1);
  assert.match(fresh.out, /NOT REGISTERED: b/);
  assert.equal(run(files, ['b']).code, 0);
  for (const stale of [run(CLEAN, ['a']), run(CLEAN, ['gone'])]) {
    assert.equal(stale.code, 1, 'a stale name must fail, not warn');
    assert.match(stale.out, /STALE: (a|gone)/);
  }
});

test('RS5: no hook source is not checked', () => {
  const r = run({ '.claude/settings.json.template': TEMPLATE });
  assert.equal(r.code, 1);
  assert.match(r.out, /not checked/);
});

test('RS6: a name that the base list does not hold fails; a name it holds passes', () => {
  const files = { ...CLEAN, '.claude/hooks/src/b.ts': HOOK };
  const grown = run(files, ['b'], []);
  assert.equal(grown.code, 1, grown.out);
  assert.match(grown.out, /GROWN: b/);
  assert.equal(run(files, ['b'], ['b']).code, 0, 'a name already on the base list is not growth');
  assert.equal(run(CLEAN, [], ['b', 'c']).code, 0, 'a list that shrank passes');
});

test('RS7: a rules folder or settings file in another letter case fails', () => {
  const rules = run({ ...CLEAN, '.claude/Rules/x.md': '# x\n' });
  assert.equal(rules.code, 1, rules.out);
  assert.match(rules.out, /Rules\/x\.md/);
  const settings = run({ ...CLEAN, '.claude/Settings.json': TEMPLATE });
  assert.equal(settings.code, 1, settings.out);
  assert.match(settings.out, /Settings\.json is tracked/);
});

test('RS8: a registered name inside a longer name does not register a shorter hook', () => {
  const template = JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node a.mjs' }, { type: 'command', command: 'node x-guard.mjs' }] }] } });
  const r = run({ ...CLEAN, '.claude/settings.json.template': template, '.claude/hooks/src/guard.ts': HOOK });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /NOT REGISTERED: guard/);
});

test('RS9: a hook that imports stdin by name is a hook that reads stdin', () => {
  const r = run({ ...CLEAN, '.claude/hooks/src/c.ts': "import { stdin } from 'node:process';\nstdin.on('data', () => {});\n" });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /NOT REGISTERED: c/);
});

test('RS10: a flag with no value is "not checked"', () => {
  const r = spawnSync(process.execPath, [SCRIPT, '--repo'], { encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /not checked/);
  assert.doesNotMatch(r.stderr, /TypeError/);
});
