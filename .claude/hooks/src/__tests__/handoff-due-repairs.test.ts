/**
 * Card compact-auto-handoff, the repairs before the live registration. One block for each of R1 to R6, from the binding
 * wording in .claudedocs/e2e-compact-auto-handoff/later-list.md (seat ruling 2026-12-29, with its four additions).
 * Rows marked "guard" hold today; they stop a repair from going too far.
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import { fallbackYaml, recallPass, rememberPass, takeNotice } from '../shared/handoff-due.js';
import { handoffClear, handoffGate } from '../handoff-due-gate.js';
import { runDispatcher, type DispatchDeps, type Safety } from '../pre-compact-dispatcher.js';

const SID = 'aaaaaaaa-1111-2222-3333-444444444444';
const made: string[] = [];
const temp = (): string => { const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'handoff-rep-'))); made.push(d); return d; };
afterEach(() => { for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
const put = (file: string, text: string, mtime = Date.now()): string => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  fs.utimesSync(file, mtime / 1000, mtime / 1000);
  return file;
};
const git = (cwd: string, ...args: string[]): void => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'core.hooksPath=', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
};

const ENV = { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '400000' };
const line = (o: unknown): string => JSON.stringify(o);
const reply = (content: unknown[], input_tokens = 995_000, over: Record<string, unknown> = {}): string =>
  line({ type: 'assistant', message: { model: 'claude-opus-5-5', usage: { input_tokens }, content }, ...over });
const use = (name: string, input: unknown, id = 'tu', over: Record<string, unknown> = {}): string => reply([{ type: 'tool_use', id, name, input }], 995_000, over);
const create = (useId: string, taskId: string, subject: string, over: Record<string, unknown> = {}): string[] => [
  use('TaskCreate', { subject }, useId, over),
  line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: useId, content: 'ok' }] }, toolUseResult: { task: { id: taskId } }, ...over }),
];
/** A TaskUpdate with its answer, as a real transcript holds them: the call and the next user line. */
let updates = 0;
const update = (input: Record<string, unknown>, answer: { error?: true; result?: unknown } = {}): string[] => {
  const id = `up${++updates}`;
  return [
    use('TaskUpdate', input, id),
    line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok', is_error: answer.error }] }, toolUseResult: answer.result ?? { success: true } }),
  ];
};
const todos = (items: [string, string][]): string => use('TodoWrite', { todos: items.map(([content, status]) => ({ content, status })) });

/** The YAML that code writes when the compact passes at the ceiling. Code writes it at the top of the checkout (root). */
const yamlOfCode = (cwd: string, lines: string[], root = cwd): string => {
  handoffGate({ session_id: SID, cwd }, { home: temp(), env: ENV, tail: [...lines, reply([])].join('\n') });
  const dir = path.join(root, 'thoughts', 'shared', 'handoffs', 'general');
  return fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), 'utf8');
};
const listOf = (yaml: string, name: string): string[] => {
  const at = yaml.split('\n').findIndex((l) => l.startsWith(`${name}:`));
  const out: string[] = [];
  for (const l of yaml.split('\n').slice(at + 1)) {
    if (!l.startsWith('  - ')) break;
    out.push(JSON.parse(l.slice(4)) as string);
  }
  return out;
};

// Built at run time: no line of this file may look like a credential.
const SECRET_PART = `${['pass', 'word'].join('')}=`;
const LONG_NAME = 'feature-login-page-2026-12-29-second-try';

describe('R1: the field repo holds the path through the path mask, without a cut', () => {
  const base = { sessionId: SID, date: '2027-01-01', goal: 'g', now: 'n', done: [], decisions: [], next: [], files: [] };
  const repoOf = (repo: string): string => JSON.parse(fallbackYaml({ ...base, repo }).split('\n').find((l) => l.startsWith('repo: '))!.slice(6)) as string;
  it('R1a: a long folder name with letters and digits stays whole', () => expect(repoOf(`C:/w/${LONG_NAME}`)).toBe(`C:/w/${LONG_NAME}`));
  it('R1b: a path of more than 300 characters is not cut', () => {
    const long = `C:/w/${'folder-one/'.repeat(40)}end`;
    expect(repoOf(long)).toBe(long);
  });
  it('R1c: two spaces in a row are not joined', () => expect(repoOf('C:/w/two  spaces')).toBe('C:/w/two  spaces'));
  it('R1e: project and branch keep a long name with letters and digits', () => {
    const yaml = fallbackYaml({ ...base, repo: `C:/w/${LONG_NAME}`, branch: LONG_NAME });
    const field = (name: string): unknown => JSON.parse(yaml.split('\n').find((l) => l.startsWith(`${name}: `))!.slice(name.length + 2));
    expect([field('project'), field('branch')]).toEqual([LONG_NAME, LONG_NAME]);
  });
  it('R1d (guard): a credential in the path is masked', () => expect(repoOf(`C:/w/${SECRET_PART}example`)).toBe(`C:/w/${SECRET_PART}***`));
});

describe('R2: done and next hold the last todo list and the tasks together', () => {
  const lists = (lines: string[]) => { const y = yamlOfCode(temp(), lines); return { done: listOf(y, 'done_this_session'), next: listOf(y, 'next') }; };
  it('R2a: a completed task is done, a task with no update is next', () => {
    expect(lists([...create('a', '1', 'read the code'), ...create('b', '2', 'write the fix'), ...update({ taskId: '1', status: 'completed' })]))
      .toEqual({ done: ['read the code'], next: ['write the fix'] });
  });
  it('R2b: a deleted task stands in no field, and a task in progress is next', () => {
    expect(lists([...create('a', '1', 'old idea'), ...create('b', '2', 'run the test'), ...update({ taskId: '1', status: 'deleted' }), ...update({ taskId: '2', status: 'in_progress' })]))
      .toEqual({ done: [], next: ['run the test'] });
  });
  it('R2c: an update for an unknown task counts only when it names a subject', () => {
    expect(lists([...update({ taskId: '7', status: 'completed' }), ...update({ taskId: '8', status: 'completed', subject: 'named task' })]))
      .toEqual({ done: ['named task'], next: [] });
  });
  it('R2d: the tasks of a subagent do not count', () => {
    expect(lists([...create('a', '1', 'main task'), ...create('b', '2', 'side task', { isSidechain: true })])).toEqual({ done: [], next: ['main task'] });
  });
  it('R2e: the two lists stand together and each text stands one time', () => {
    expect(lists([todos([['ship it', 'completed'], ['check it', 'pending']]), ...create('a', '1', 'ship it'), ...create('b', '2', 'tell the seat'), ...update({ taskId: '1', status: 'completed' })]))
      .toEqual({ done: ['ship it'], next: ['check it', 'tell the seat'] });
  });
  it('R2f: a text that is open in one list and done in the other stands only in next', () => {
    expect(lists([todos([['ship it', 'completed']]), ...create('a', '1', 'ship it')])).toEqual({ done: [], next: ['ship it'] });
  });
  it('R2l (guard): one odd line costs only that line, the handoff is still written', () => {
    expect(lists([use('TodoWrite', { todos: [null] }), ...create('a', '1', 'write the fix')])).toEqual({ done: [], next: ['write the fix'] });
  });
  const made1 = create('a', '1', 'write the fix');
  /** A task list with a refusal as its answer. */
  const refusedList = (name: string, input: unknown): string[] => [
    use(name, input, 'no'),
    line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'no', content: 'refused', is_error: true }] }, toolUseResult: 'Error: refused' }),
  ];
  it('R2j: a TodoWrite that was refused keeps the list before it', () => {
    const refused = refusedList('TodoWrite', { todos: [{ content: 'ship it', status: 'completed' }] });
    expect(lists([todos([['ship it', 'pending']]), ...refused])).toEqual({ done: [], next: ['ship it'] });
  });
  it('R2k: an update_plan that was refused keeps the list before it', () => {
    const refused = refusedList('mcp__ccd_turn__update_plan', { items: [{ content: 'ship it', status: 'completed' }] });
    expect(lists([todos([['ship it', 'pending']]), ...refused])).toEqual({ done: [], next: ['ship it'] });
  });
  it('R2g: a TaskUpdate that was refused does not mark the task done', () => {
    const refused = update({ taskId: '1', status: 'completed' }, { error: true, result: 'Error: refused' });
    expect(lists([...made1, ...refused])).toEqual({ done: [], next: ['write the fix'] });
  });
  it('R2h: a TaskUpdate answered with success false does not count', () => {
    const failed = update({ taskId: '1', status: 'completed' }, { result: { success: false, taskId: '1' } });
    expect(lists([...made1, ...failed])).toEqual({ done: [], next: ['write the fix'] });
  });
  it('R2i: a TaskUpdate with no answer in the tail does not count', () => {
    expect(lists([...made1, use('TaskUpdate', { taskId: '1', status: 'completed' }, 'alone')])).toEqual({ done: [], next: ['write the fix'] });
  });
});

describe('R3: files names each file one time, from the top of the checkout', () => {
  const checkout = (): string => {
    const top = temp();
    git(top, 'init', '-q');
    put(path.join(top, '.gitignore'), 'thoughts/\n');
    put(path.join(top, 'src', 'old.ts'), 'export const a = 1;\n'.repeat(5));
    git(top, 'add', '-A');
    git(top, 'commit', '-q', '-m', 'base');
    return top;
  };
  const edit = (file: string): string => use('Edit', { file_path: file });
  const files = (cwd: string, lines: string[], root = cwd): string[] => listOf(yamlOfCode(cwd, lines, root), 'files');

  it('R3a: an absolute edit and the same file from git stand one time, as a path with /', () => {
    const top = checkout();
    const file = put(path.join(top, 'src', 'new.ts'), 'x');
    expect(files(top, [edit(file)])).toEqual(['src/new.ts']);
  }, 30_000);
  it('R3b: a notebook edit is in the list', () => {
    const top = temp();
    expect(files(top, [use('NotebookEdit', { notebook_path: path.join(top, 'nb', 'a.ipynb') })])).toEqual(['nb/a.ipynb']);
  });
  it('R3c: after a rename only the new path is there, also when an edit named the old one', () => {
    const top = checkout();
    git(top, 'mv', 'src/old.ts', 'src/renamed file.ts');
    expect(files(top, [edit(path.join(top, 'src', 'old.ts'))])).toEqual(['src/renamed file.ts']);
  }, 30_000);
  it('R3d: an untracked folder gives its files, not the folder', () => {
    const top = checkout();
    put(path.join(top, 'fresh', 'one.ts'), 'x');
    put(path.join(top, 'fresh', 'two.ts'), 'x');
    expect(files(top, []).sort()).toEqual(['fresh/one.ts', 'fresh/two.ts']);
  }, 30_000);
  it('R3e: from a subfolder the base is still the top of the checkout', () => {
    const top = checkout();
    const file = put(path.join(top, 'src', 'new.ts'), 'x');
    expect(files(path.join(top, 'src'), [edit(file)], top)).toEqual(['src/new.ts']);
  }, 30_000);
  it('R3f: a file outside the checkout stays absolute, with /', () => {
    const top = checkout();
    const other = path.join(temp(), 'note.md');
    expect(files(top, [edit(other)])).toEqual([other.split(path.sep).join('/')]);
  }, 30_000);
  it.skipIf(process.platform !== 'win32')('R3g: on Windows two paths that differ only in case are one', () => {
    const top = temp();
    expect(files(top, [edit(path.join(top, 'a.ts')), edit(path.join(top, 'A.ts'))])).toHaveLength(1);
  });
  it('R3h: a long file name stays whole and a credential in a path is masked', () => {
    const top = temp();
    expect(files(top, [edit(path.join(top, `${LONG_NAME}.ts`)), edit(path.join(top, `${SECRET_PART}example`))]))
      .toEqual([`${LONG_NAME}.ts`, `${SECRET_PART}***`]);
  });
  it('R3i: the own edits come first and the cut at 40 comes last', () => {
    const top = checkout();
    for (let i = 0; i < 45; i++) put(path.join(top, 'gen', `g${i}.txt`), 'x');
    const mine = put(path.join(top, 'zz-mine.ts'), 'x');
    const got = files(top, [edit(mine)]);
    expect([got.length, got[0]]).toEqual([40, 'zz-mine.ts']);
  }, 30_000);
  it('R3l: with more than 40 own edits the newest 40 stay, by the last edit of a file', () => {
    const top = temp();
    const names = Array.from({ length: 45 }, (_, i) => `f${i}.ts`);
    const got = files(top, [...names, names[0]].map((n) => edit(path.join(top, n))));
    expect(got).toEqual([...names.slice(6), names[0]]);
  });
  it('R3n: one file under two spellings counts by its last edit, also with more than 40 own edits', () => {
    const top = temp();
    const names = Array.from({ length: 45 }, (_, i) => `f${i}.ts`);
    const got = files(top, [...names.map((n) => edit(path.join(top, n))), edit(names[0])]);
    expect(got).toEqual([...names.slice(6), names[0]]);
  });
  it('R3m: git status does not run the fsmonitor program of the checkout', () => {
    const top = checkout();
    git(top, 'config', 'core.fsmonitor', 'echo ran > fsmonitor-ran #');
    files(top, []);
    expect(fs.existsSync(path.join(top, 'fsmonitor-ran'))).toBe(false);
  }, 30_000);
  // A "git status" that takes the optional lock rewrites the index here. Stopped by its timeout, it leaves index.lock.
  it('R3k: git status takes no optional lock, so the index stays as it is', () => {
    const top = checkout();
    fs.utimesSync(path.join(top, 'src', 'old.ts'), 1_000_000, 1_000_000);
    const index = path.join(top, '.git', 'index');
    const before = fs.readFileSync(index);
    files(top, []);
    expect(fs.readFileSync(index).equals(before)).toBe(true);
  }, 30_000);
  // A broken index: Git still names the top of the checkout, but "status" fails.
  it('R3j (guard): when git status fails, the own edits stand alone', () => {
    const top = checkout();
    put(path.join(top, 'src', 'unsaid.ts'), 'x');
    const mine = put(path.join(top, 'src', 'mine.ts'), 'x');
    put(path.join(top, '.git', 'index'), 'not an index');
    expect(files(top, [edit(mine)])).toEqual(['src/mine.ts']);
  }, 30_000);
});

describe('R4 and R5: the built notice hook', () => {
  const hook = fileURLToPath(new URL('../../dist/handoff-due-notice.mjs', import.meta.url));
  const run = (input: string, home: string): string =>
    spawnSync(process.execPath, [hook], { input, encoding: 'utf8', env: { ...process.env, CCV3_USER_HOME: home } }).stdout.trim();
  const marked = (): string => {
    const home = temp();
    put(path.join(home, '.claude', 'state', 'handoff-due', `${SID}.json`), line({ since: Date.now(), ctx: 1 }));
    return home;
  };
  it('R4: with no hook_event_name the answer is UserPromptSubmit', () => {
    expect(JSON.parse(run(line({ session_id: SID }), marked())).hookSpecificOutput.hookEventName).toBe('UserPromptSubmit');
  }, 30_000);
  it('R5a: no mark prints {}', () => expect(run(line({ session_id: SID, hook_event_name: 'UserPromptSubmit' }), temp())).toBe('{}'), 30_000);
  it('R5b: a subagent prints {}', () => expect(run(line({ session_id: SID, agent_id: 'a1' }), marked())).toBe('{}'), 30_000);
  it('R5c: an error prints {}', () => expect(run('not json', temp())).toBe('{}'), 30_000);
});

describe('R6: a handoff that let the gate pass stays good until the compact has run', () => {
  const MIN = 60_000;
  const UNSAFE: Safety = { landLock: 'unsafe', runLock: 'safe', startWithoutEnd: 'safe', pendingTap: 'safe', backgroundAgent: 'safe' };
  const SAFE: Safety = { ...UNSAFE, landLock: 'safe' };
  const TAIL = reply([{ type: 'text', text: 'work' }], 370_000);
  /** A stop, then the handoff, then the first pass with handoff-there. */
  const passed = () => {
    const rig = { home: temp(), cwd: temp(), t: Date.now() };
    const at = (now: number, tail = TAIL) => handoffGate({ session_id: SID, cwd: rig.cwd }, { home: rig.home, env: ENV, tail, now });
    expect(at(rig.t).stop).toBe(true);
    const file = put(path.join(rig.cwd, 'thoughts', 'shared', 'handoffs', 's', '2027-01-01_10-00_aaaaaaaa.yaml'), 'goal: x\n', rig.t + 1000);
    expect(at(rig.t + 2000)).toMatchObject({ stop: false, reason: 'handoff-there' });
    return { ...rig, file, at };
  };
  const dispatch = async (gate: () => ReturnType<typeof handoffGate>, safety: Safety, runHooks: () => Promise<string[]> = async () => []) =>
    (await runDispatcher({ trigger: 'auto', session_id: SID }, {
      env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '800000' }, now: () => Date.now(), readContextTokens: () => 10,
      readSafety: async () => safety, runHooks, logRow: () => {}, handoffGate: async () => gate(),
    } satisfies DispatchDeps)).exitCode;

  it('R6a: a later try passes again with handoff-there, and no second notice comes', () => {
    const r = passed();
    expect(r.at(r.t + 15 * MIN)).toMatchObject({ stop: false, reason: 'handoff-there' });
    expect(takeNotice(r.home, SID, r.t + 15 * MIN)).toBeNull();
  });
  it('R6b: a safety block does not use up the memory', async () => {
    const r = passed();
    expect(await dispatch(() => r.at(r.t + 12 * MIN), UNSAFE)).toBe(2);
    expect(r.at(r.t + 25 * MIN)).toMatchObject({ stop: false, reason: 'handoff-there' });
  });
  it('R6c (guard): the memory is gone when the dispatcher allows, before the four hooks', async () => {
    const r = passed();
    let inHooks: boolean | null = null;
    expect(await dispatch(() => r.at(r.t + 3000), SAFE, async () => { inHooks = r.at(r.t + 15 * MIN).stop; return []; })).toBe(0);
    expect(inHooks).toBe(true);
  });
  it('R6d (guard): a compact that is newer than the handoff ends the memory', () => {
    const r = passed();
    const boundary = line({ type: 'system', subtype: 'compact_boundary', timestamp: new Date(r.t + 5000).toISOString() });
    expect(r.at(r.t + 15 * MIN, `${boundary}\n${TAIL}`).stop).toBe(true);
  });
  it('R6e (guard): a handoff file that is gone ends the memory', () => {
    const r = passed();
    fs.rmSync(r.file);
    expect(r.at(r.t + 15 * MIN).stop).toBe(true);
  });
  it('R6f (guard): the memory ends after 2 hours', () => {
    const r = passed();
    expect(r.at(r.t + 121 * MIN).stop).toBe(true);
  });
  it('R6g (guard): a compact that is not automatic ends the memory', () => {
    const r = passed();
    handoffClear({ session_id: SID }, r.home);
    expect(r.at(r.t + 15 * MIN).stop).toBe(true);
  });
  it('R6h: a pass at the ceiling does not take the remembered handoff, so code writes one', () => {
    const r = passed();
    expect(r.at(r.t + 15 * MIN, reply([])).reason).toBe('ceiling');
    const dir = path.join(r.cwd, 'thoughts', 'shared', 'handoffs', 'general');
    expect(fs.existsSync(dir) ? fs.readdirSync(dir) : []).toHaveLength(1);
  });
  it('R6i: a memory from the future, after a clock step back, does not count', () => {
    const home = temp();
    const file = put(path.join(temp(), 'h.yaml'), 'goal: x\n');
    const now = Date.now();
    rememberPass(home, SID, file, now + 24 * 60 * MIN);
    expect(recallPass(home, SID, now, 0)).toBeNull();
  });
});
