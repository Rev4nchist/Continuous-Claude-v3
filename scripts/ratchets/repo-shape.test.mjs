// The repo-state rules that a bot prompt held before (card llm-rules-to-semgrep). Each test builds a small git repo.
// Run: node --test scripts/ratchets/repo-shape.test.mjs
// Failure modes:
//   RS1 a file under .claude/rules/ passes, and every rule loads twice
//   RS2 a tracked .claude/settings.json passes, and its hooks drift from the template
//   RS3 a new hook source that the template does not register passes
//   RS4 a listed name that is registered or gone stays on the list, so the list never shrinks
//   RS5 a folder with no hook source passes (nothing was checked)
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

function run(files, unregistered = []) {
  const dir = mkdtempSync(path.join(tmpdir(), 'repo-shape-'));
  try {
    const put = (rel, text) => {
      mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      writeFileSync(path.join(dir, rel), text);
    };
    for (const [rel, text] of Object.entries(files)) put(rel, text);
    put('baseline.json', JSON.stringify({ unregistered }));
    for (const args of [['init', '-q'], ['add', '-f', '-A']]) assert.equal(spawnSync('git', args, { cwd: dir, windowsHide: true }).status, 0);
    const r = spawnSync(process.execPath, [SCRIPT, '--repo', dir, '--baseline', path.join(dir, 'baseline.json')], { encoding: 'utf8', windowsHide: true });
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
  assert.match(run(CLEAN, ['a']).out, /STALE: a/);
  assert.match(run(CLEAN, ['gone']).out, /STALE: gone/);
});

test('RS5: no hook source is not checked', () => {
  const r = run({ '.claude/settings.json.template': TEMPLATE });
  assert.equal(r.code, 1);
  assert.match(r.out, /not checked/);
});
