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
// Card semgrep-ccv3-followups (counsel on llm-rules-to-semgrep), gaps 5 and 6:
//   RS11 a name that sits only outside the hook entries (statusLine, a status message) counts as a registration
//   RS12 a template that is not JSON is read as text and passes, so a broken template hides every unregistered hook
//   RS13 a hook entry with the file in args is not seen as a registration (over-narrowing of RS11)
//   RS14 a hook that reads fd 0 with readSync, or through process["stdin"], is not seen as a hook that reads stdin
//   RS15 a hook that reads stdin through a namespace or default import of node:process is not seen
//   RS16 a hook that reads stdin through a helper in another file is not seen; a helper that does not read stdin is a false alarm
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

const NODE_A = { type: 'command', command: 'node a.mjs' };
const templateWith = (extra, hooks = [NODE_A]) => JSON.stringify({ hooks: { Stop: [{ hooks }] }, ...extra });

test('RS11: a name outside the hook entries does not register a hook; a status message of an entry does not either', () => {
  const statusLine = run({ ...CLEAN, '.claude/settings.json.template': templateWith({ statusLine: { type: 'command', command: 'node z.mjs' } }), '.claude/hooks/src/z.ts': HOOK });
  assert.equal(statusLine.code, 1, statusLine.out);
  assert.match(statusLine.out, /NOT REGISTERED: z/);
  const message = run({ ...CLEAN, '.claude/settings.json.template': templateWith({}, [NODE_A, { type: 'command', command: 'node a.mjs', statusMessage: 'runs y.mjs later' }]), '.claude/hooks/src/y.ts': HOOK });
  assert.equal(message.code, 1, message.out);
  assert.match(message.out, /NOT REGISTERED: y/);
});

test('RS12: a template that is not JSON is "not checked"', () => {
  const r = run({ ...CLEAN, '.claude/settings.json.template': '{ "hooks": { "Stop": [ node a.mjs ] }' });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /not checked/);
});

test('RS13: a file named in the args of a hook entry, or in its command string, registers the hook', () => {
  const template = templateWith({}, [NODE_A, { type: 'command', command: 'node', args: ['{{CLAUDE_HOME}}/hooks/dist/args-hook.mjs'] }]);
  const r = run({ ...CLEAN, '.claude/settings.json.template': template, '.claude/hooks/src/args-hook.ts': HOOK });
  assert.equal(r.code, 0, r.out);
});

test('RS14: a hook that reads fd 0 with readSync, or through process["stdin"], reads stdin', () => {
  for (const [name, body] of [['sync', "import { readSync } from 'node:fs';\nreadSync(0, Buffer.alloc(8));\n"], ['fsns', "import fs from 'node:fs';\nfs.readSync(0, Buffer.alloc(8));\n"], ['bracket', "process['stdin'].on('data', () => {});\n"]]) {
    const r = run({ ...CLEAN, [`.claude/hooks/src/${name}.ts`]: body });
    assert.equal(r.code, 1, `${name}: ${r.out}`);
    assert.match(r.out, new RegExp(`NOT REGISTERED: ${name}`));
  }
});

test('RS15: a hook that reads stdin through a namespace or default import of node:process reads stdin', () => {
  for (const [name, body] of [['ns', "import * as proc from 'node:process';\nproc.stdin.on('data', () => {});\n"], ['dflt', "import p from 'process';\np.stdin.on('data', () => {});\n"]]) {
    const r = run({ ...CLEAN, [`.claude/hooks/src/${name}.ts`]: body });
    assert.equal(r.code, 1, `${name}: ${r.out}`);
    assert.match(r.out, new RegExp(`NOT REGISTERED: ${name}`));
  }
});

test('RS16: a hook that reads stdin through a helper in another file reads stdin; a helper that does not is no hook that does', () => {
  const via = run({ ...CLEAN, '.claude/hooks/src/shared/hook-input.ts': 'export const readHookInput = () => new Promise((ok) => process.stdin.on("end", ok));\n', '.claude/hooks/src/e.ts': "import { readHookInput } from './shared/hook-input.js';\nreadHookInput();\n" });
  assert.equal(via.code, 1, via.out);
  assert.match(via.out, /NOT REGISTERED: e/);
  const chain = run({ ...CLEAN, '.claude/hooks/src/shared/deep.ts': 'export const d = () => process.stdin;\n', '.claude/hooks/src/shared/mid.ts': "export { d } from './deep.js';\n", '.claude/hooks/src/g.ts': "import { d } from './shared/mid.js';\nd();\n" });
  assert.equal(chain.code, 1, chain.out);
  assert.match(chain.out, /NOT REGISTERED: g/);
  const quiet = run({ ...CLEAN, '.claude/hooks/src/shared/plain.ts': 'export const p = 1;\n', '.claude/hooks/src/f.ts': "import { p } from './shared/plain.js';\nconsole.log(p);\n" });
  assert.equal(quiet.code, 0, quiet.out);
});

// Critic and aegis on bd58b541 (card semgrep-ccv3-followups):
//   RS17 a hook that reads stdin through a destructure, an optional chain, a require, a variable alias, a hex fd, a bracket chain or a dynamic import is not seen
//   RS18 a file reached first by a long import path is never read again by a short one, so its stdin read is missed
//   RS19 a tracked .semgrepignore removes files from every Semgrep scan and passes
//   RS20 a word in a command that only prints a file name, or a second .mjs argument, registers a hook that never runs
test('RS17: stdin reads through a destructure, an optional chain, a require, an alias, a hex fd, a bracket chain or a dynamic import are seen', () => {
  const forms = {
    destructure: 'const { stdin } = process;\nstdin.on("data", () => {});\n',
    optional: 'process?.stdin?.on("data", () => {});\n',
    required: "require('node:process').stdin.on('data', () => {});\n",
    alias: 'const p = process;\np.stdin.on("data", () => {});\n',
    hexfd: "import { readFileSync } from 'node:fs';\nreadFileSync(0x0, 'utf8');\n",
    glob: 'globalThis["process"]["stdin"].on("data", () => {});\n',
  };
  for (const [name, body] of Object.entries(forms)) {
    const r = run({ ...CLEAN, [`.claude/hooks/src/${name}.ts`]: body });
    assert.equal(r.code, 1, `${name}: ${r.out}`);
    assert.match(r.out, new RegExp(`NOT REGISTERED: ${name}`));
  }
  const dyn = run({ ...CLEAN, '.claude/hooks/src/shared/io.ts': 'export const io = () => process.stdin;\n', '.claude/hooks/src/dyn.ts': "const m = await import('./shared/io.js');\nm.io();\n" });
  assert.equal(dyn.code, 1, dyn.out);
  assert.match(dyn.out, /NOT REGISTERED: dyn/);
});

test('RS18: a file first reached by a long import path is read again by a shorter one', () => {
  const files = { ...CLEAN, '.claude/hooks/src/shared/io.ts': 'export const io = () => process.stdin;\n' };
  const chain = ['a', 'b', 'c', 'd', 'e'];
  chain.forEach((n, i) => { files[`.claude/hooks/src/shared/${n}.ts`] = i < 4 ? `export * from './${chain[i + 1]}.js';\n` : "export * from './io.js';\n"; });
  files['.claude/hooks/src/deep.ts'] = "import './shared/a.js';\nimport './shared/e.js';\n";
  const r = run(files);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /NOT REGISTERED: deep/);
});

test('RS19: a tracked .semgrepignore fails', () => {
  const r = run({ ...CLEAN, '.semgrepignore': '.claude/hooks/src/\n' });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /\.semgrepignore is tracked/);
  const nested = run({ ...CLEAN, 'scripts/.SemgrepIgnore': 'x\n' });
  assert.equal(nested.code, 1, nested.out);
});

test('RS20: a command that prints a file name, or a second .mjs argument, does not register a hook', () => {
  const echo = run({ ...CLEAN, '.claude/settings.json.template': templateWith({}, [NODE_A, { type: 'command', command: 'echo dead-guard.mjs' }]), '.claude/hooks/src/dead-guard.ts': HOOK });
  assert.equal(echo.code, 1, echo.out);
  assert.match(echo.out, /NOT REGISTERED: dead-guard/);
  const second = run({ ...CLEAN, '.claude/settings.json.template': templateWith({}, [NODE_A, { type: 'command', command: 'node', args: ['{{CLAUDE_HOME}}/hooks/dist/noop.mjs', 'my-guard.mjs'] }]), '.claude/hooks/src/my-guard.ts': HOOK });
  assert.equal(second.code, 1, second.out);
  assert.match(second.out, /NOT REGISTERED: my-guard/);
  const notCommand = run({ ...CLEAN, '.claude/settings.json.template': templateWith({}, [NODE_A, { type: 'prompt', command: 'node later.mjs' }]), '.claude/hooks/src/later.ts': HOOK });
  assert.equal(notCommand.code, 1, notCommand.out);
});

// CLI run 1 at 6c90d3d2: RS21 an `import type` of a file that reads stdin made the importer look like a hook; RS22 `node --check guard.mjs` counted as a registration.
test('RS21: a type-only import or re-export of a stdin reader does not make a hook', () => {
  const files = { ...CLEAN, '.claude/hooks/src/shared/io.ts': 'export type T = number;\nexport const io = () => process.stdin;\n' };
  const typeOnly = run({ ...files, '.claude/hooks/src/types.ts': "import type { T } from './shared/io.js';\nexport type U = T;\n", '.claude/hooks/src/reexp.ts': "export type { T } from './shared/io.js';\n" });
  assert.equal(typeOnly.code, 0, typeOnly.out);
  const value = run({ ...files, '.claude/hooks/src/uses.ts': "import { io } from './shared/io.js';\nio();\n" });
  assert.equal(value.code, 1, value.out);
  assert.match(value.out, /NOT REGISTERED: uses/);
});

test('RS22: a command that only checks syntax (node --check, node -c) does not register a hook', () => {
  for (const [name, command] of [['chk', 'node --check chk.mjs'], ['dashc', 'node -c dashc.mjs']]) {
    const r = run({ ...CLEAN, '.claude/settings.json.template': templateWith({}, [NODE_A, { type: 'command', command }]), [`.claude/hooks/src/${name}.ts`]: HOOK });
    assert.equal(r.code, 1, `${name}: ${r.out}`);
    assert.match(r.out, new RegExp(`NOT REGISTERED: ${name}`));
  }
});

// Card unhobble-w0-agent-hooks (seat ruling 12-17, option b): a "retired" list for a hook whose registration was removed on purpose and whose
// source stays. The unregistered list keeps "may only shrink".
//   RS23 a retired name with its source and no registration does not fail, and the run prints it
//   RS24 a retired name that the template registers again fails
//   RS25 a retired name whose source is gone fails, so the list shrinks by deletion
//   RS26 a retired entry with no reason or no date fails
//   RS27 a name in both lists fails
//   RS28 a name added to retired against the base branch passes only when the base template registered it (a removal in the same diff)
function runRetired(files, { unregistered = [], retired = [], base, baseTemplate } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'repo-shape-ret-'));
  try {
    const put = (rel, text) => { mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); writeFileSync(path.join(dir, rel), text); };
    for (const [rel, text] of Object.entries(files)) put(rel, text);
    put('baseline.json', JSON.stringify({ unregistered, retired }));
    const args = [SCRIPT, '--repo', dir, '--baseline', path.join(dir, 'baseline.json')];
    if (base) {
      put('base.json', JSON.stringify({ unregistered: base.unregistered ?? [], ...(base.retired ? { retired: base.retired } : {}) }));
      args.push('--base', path.join(dir, 'base.json'));
      if (baseTemplate) { put('base-template.json', baseTemplate); args.push('--base-template', path.join(dir, 'base-template.json')); }
    }
    for (const g of [['init', '-q'], ['add', '-f', '-A']]) assert.equal(spawnSync('git', g, { cwd: dir, windowsHide: true }).status, 0);
    const env = { ...process.env };
    delete env.BASE_SHA; // the CI fallback must not leak into a unit run
    const r = spawnSync(process.execPath, args, { encoding: 'utf8', windowsHide: true, env });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const RET = (name, extra = {}) => ({ name, reason: 'unhobble-w0-agent-hooks', date: '2026-12-17', ...extra });
const RETIRED_FILES = { ...CLEAN, '.claude/hooks/src/old.ts': HOOK };

test('RS23: a retired name with its source and no registration passes, and every run prints it', () => {
  const r = runRetired(RETIRED_FILES, { retired: [RET('old')] });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /retired.*old/s, 'the retired names must be printed, not silent');
  assert.match(r.out, /unhobble-w0-agent-hooks/, 'the reason is printed with the name');
  const without = runRetired(RETIRED_FILES, { retired: [] });
  assert.equal(without.code, 1, 'with no retired entry the same source is NOT REGISTERED');
  assert.match(without.out, /NOT REGISTERED: old/);
});

test('RS24: a retired name that the template registers fails', () => {
  const template = templateWith({}, [NODE_A, { type: 'command', command: 'node old.mjs' }]);
  const r = runRetired({ ...RETIRED_FILES, '.claude/settings.json.template': template }, { retired: [RET('old')] });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /RETIRED BUT REGISTERED: old/);
});

test('RS25: a retired name whose source is gone fails', () => {
  const r = runRetired(CLEAN, { retired: [RET('gone')] });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /RETIRED STALE: gone/);
});

test('RS26: a retired entry with no reason, no date, a bad date or no name fails', () => {
  for (const bad of [RET('old', { reason: '' }), RET('old', { date: undefined }), RET('old', { date: 'yesterday' }), { reason: 'x', date: '2026-12-17' }, 'old']) {
    const r = runRetired(RETIRED_FILES, { retired: [bad] });
    assert.equal(r.code, 1, `${JSON.stringify(bad)}: ${r.out}`);
    assert.match(r.out, /RETIRED INVALID/);
  }
});

test('RS27: a name on both the unregistered list and the retired list fails', () => {
  const r = runRetired(RETIRED_FILES, { unregistered: ['old'], retired: [RET('old')] });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /RETIRED AND UNREGISTERED: old/);
});

test('RS28: growth of the retired list passes only with a template removal in the same diff', () => {
  const registeredBefore = templateWith({}, [NODE_A, { type: 'command', command: 'node old.mjs' }]);
  const removed = runRetired(RETIRED_FILES, { retired: [RET('old')], base: { unregistered: [], retired: [] }, baseTemplate: registeredBefore });
  assert.equal(removed.code, 0, `a registration removed in this diff: ${removed.out}`);
  const neverRegistered = runRetired(RETIRED_FILES, { retired: [RET('old')], base: { unregistered: [], retired: [] }, baseTemplate: TEMPLATE });
  assert.equal(neverRegistered.code, 1, neverRegistered.out);
  assert.match(neverRegistered.out, /GROWN: retired old/);
  const noBaseTemplate = runRetired(RETIRED_FILES, { retired: [RET('old')], base: { unregistered: [], retired: [] } });
  assert.equal(noBaseTemplate.code, 1, noBaseTemplate.out);
  assert.match(noBaseTemplate.out, /GROWN: retired old/);
  const already = runRetired(RETIRED_FILES, { retired: [RET('old')], base: { unregistered: [], retired: [RET('old')] } });
  assert.equal(already.code, 0, `a name already retired on the base branch is not growth: ${already.out}`);
  const oldBase = runRetired(RETIRED_FILES, { retired: [RET('old')], base: { unregistered: [] }, baseTemplate: registeredBefore });
  assert.equal(oldBase.code, 0, `a base baseline with no retired list counts as empty: ${oldBase.out}`);
});

// Critic and aegis on eee32ca8 (seat ruling 12-17): the retired check reads the template more strictly than the registration check.
//   RS28b a removal of another name, or a move from the unregistered list, does not license a new retired name
//   RS29 a retired name registered in another letter case (Old.mjs) fails
//   RS30 a retired name in any .mjs word of any hook entry fails, after an echo or a first command
//   RS31 a retired source that can answer permissionDecision deny or ask fails: a guard cannot be retired by this list
test('RS28b: a removal of another name or a move from the unregistered list is not growth that passes', () => {
  const base = templateWith({}, [NODE_A, { type: 'command', command: 'node other.mjs' }]);
  const other = runRetired(RETIRED_FILES, { retired: [RET('old')], base: { unregistered: [], retired: [] }, baseTemplate: base });
  assert.equal(other.code, 1, other.out);
  assert.match(other.out, /GROWN: retired old/);
  const moved = runRetired(RETIRED_FILES, { retired: [RET('old')], base: { unregistered: ['old'], retired: [] }, baseTemplate: TEMPLATE });
  assert.equal(moved.code, 1, moved.out);
  assert.match(moved.out, /GROWN: retired old/);
});

test('RS29: a retired name registered in another letter case fails', () => {
  for (const command of ['node Old.mjs', 'node C:\\hooks\\OLD.MJS']) {
    const template = templateWith({}, [NODE_A, { type: 'command', command }]);
    const r = runRetired({ ...RETIRED_FILES, '.claude/settings.json.template': template }, { retired: [RET('old')] });
    assert.equal(r.code, 1, `${command}: ${r.out}`);
    assert.match(r.out, /RETIRED BUT REGISTERED: old/);
  }
});

test('RS30: a retired name in any .mjs word of a hook entry fails, also after echo or a first command', () => {
  const commands = ['echo x && node old.mjs', 'node a.mjs && node old.mjs', 'echo old.mjs', 'node --check old.mjs'];
  for (const command of commands) {
    const template = templateWith({}, [NODE_A, { type: 'command', command }]);
    const r = runRetired({ ...RETIRED_FILES, '.claude/settings.json.template': template }, { retired: [RET('old')] });
    assert.equal(r.code, 1, `${command}: ${r.out}`);
    assert.match(r.out, /RETIRED BUT REGISTERED: old/);
  }
  const inArgs = templateWith({}, [NODE_A, { type: 'command', command: 'node', args: ['a.mjs', 'old.mjs'] }]);
  const viaArgs = runRetired({ ...RETIRED_FILES, '.claude/settings.json.template': inArgs }, { retired: [RET('old')] });
  assert.equal(viaArgs.code, 1, viaArgs.out);
  assert.match(viaArgs.out, /RETIRED BUT REGISTERED: old/);
});

test('RS31: a retired source that answers deny or ask fails, one that only allows passes', () => {
  for (const body of ["console.log(JSON.stringify({ permissionDecision: 'deny' }));", 'out.permissionDecision = "ask";', "const d = { hookSpecificOutput: { permissionDecision: 'deny' } };"]) {
    const r = runRetired({ ...CLEAN, '.claude/hooks/src/old.ts': `${HOOK}${body}\n` }, { retired: [RET('old')] });
    assert.equal(r.code, 1, `${body}: ${r.out}`);
    assert.match(r.out, /RETIRED GUARD: old/);
  }
  const allow = runRetired({ ...CLEAN, '.claude/hooks/src/old.ts': `${HOOK}console.log(JSON.stringify({ permissionDecision: 'allow' }));\n` }, { retired: [RET('old')] });
  assert.equal(allow.code, 0, allow.out);
});
