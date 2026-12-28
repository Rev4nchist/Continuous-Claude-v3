/**
 * Card app-one-click (Dave's yes of 2026-12-27): an app pull request needs one click, the Land click.
 *   Step 2: a draft create in a registered app opens with no tap when its contract, its pushed head and its pre-pr stamp all match.
 *   Step 1: a Land tap for a pull request also allows the ready step of that pull request.
 *
 * Ways it can fail, one row each (the change that turns the row red stands beside it):
 *   O1  the allow does not fire, in Bash or PowerShell, or leaves no line in the log       -> drop the call of appStandingYes
 *   O2  a stamp that proves nothing opens a draft                                          -> drop one test of stampProves
 *   O3  the skip reason app-config counts where the contract does not allow it             -> accept app-config without the contract
 *   O4  an app with no contract, a broken one or one for another remote gets the allow     -> read the app's own config; skip one field
 *   O5  a create that is no lone plain draft into main gets the allow                      -> read only a part of the command
 *   O6  a head that is not on the contract remote gets the allow                           -> read the local branch alone; skip the push URL
 *   O7  a word of Dave at this head is overruled: "Not now", a question asked again         -> read the answers only; read one of the two keys
 *   O8  a CCv3 create gets easier                                                          -> accept app-config on the CCv3 path
 *   O9  the deny does not say what is missing, or names a CCv3 tool                         -> drop the hint
 *   O10 app-ask and the gate disagree: a dev goes in a circle, or Dave clicks for nothing    -> change one of the two checks
 *   L1  the Land tap does not allow the ready step, or is used up by it                    -> no land read; decisionUse on the land row
 *   L2  another answer, another PR, another repo or an older yes allows it                 -> any land row counts; skip the open questions or the ready answers
 *   L3  one tap covers two ready calls, or a subagent                                      -> return the allow before those tests
 *   L4  the ready deny sends a dev to a second click where one click covers both           -> drop the Land question from that text
 *   D1  the contract reader of the gate and appContractOf of review-status.mjs differ      -> change one of the two
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { decisionRecord, offerWrite, type Step } from '../shared/decisions-store.js';
import { readRegistry } from '../shared/tap-scope.js';
import * as standing from '../shared/standing-open.js';
import { decide, type Decision, type Deps } from '../decision-gate.js';
// @ts-ignore TS7016: review-status.mjs has no declaration file.
import { appContractOf } from '../../../../scripts/github/review-status.mjs';
// @ts-ignore TS7016: app-ask.mjs has no declaration file.
import * as appAsk from '../../../../scripts/github/app-ask.mjs';

const HEAD = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const NOW = Date.parse('2026-12-27T18:00:00Z');
const BODY = '## Evidence\nbody text\n';
const BODY_SHA = createHash('sha256').update(BODY).digest('hex');
const CCV3_URL = 'https://github.com/Rev4nchist/Continuous-Claude-v3.git';
const HOME = '/home/tester';
const CREATE = 'gh api repos/acme/app/pulls -X POST -F draft=true -F head=feat/x -F base=main -F body=@b.md -f title=t';
const READY = `gh pr ${'ready'} 7`;

/** The rows of a real app stamp (logtally 12cf134, 2026-12-26): the gates of the app, and a SKIP row for the CLI review. */
const APP_ROWS = [
  ...['summary', 'git:branch', 'git:clean', 'git:behind', 'changes', 'evidence', 'gate:tests', 'git:stable'].map((step) => ({ step, status: 'PASS', detail: 'ok' })),
  { step: 'coderabbit', status: 'SKIP', detail: 'not run' }, { step: 'engine', status: 'SKIP', detail: 'x' }, { step: 'zizmor', status: 'NOTE', detail: 'x' },
];
const without = (step: string) => APP_ROWS.filter((r) => r.step !== step);
const withStatus = (step: string, status: string) => APP_ROWS.map((r) => (r.step === step ? { ...r, status } : r));
const CONTRACT = { remote: 'origin', required_checks: ['checks'], reviewers: 'none', cli_review: false, migrations: 'none' };

let dir = '';
let storeFile = '';
let saved: string | undefined;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'app-one-click-'));
  storeFile = join(dir, 'decisions.json');
  saved = process.env.CCV3_DECISIONS_FILE;
  process.env.CCV3_DECISIONS_FILE = storeFile;
});
afterEach(() => {
  if (saved === undefined) delete process.env.CCV3_DECISIONS_FILE; else process.env.CCV3_DECISIONS_FILE = saved;
  rmSync(dir, { recursive: true, force: true });
});

interface World {
  /** Fields over a fresh app stamp at HEAD. null: no stamp file. */
  stamp?: Record<string, unknown> | null;
  /** The appRepos block on CCv3 main. A string: the raw text of the config. null: git cannot read it. */
  appRepos?: Record<string, unknown> | string | null;
  /** What <remote>/feat/x points at. null: not pushed. */
  pushed?: string | null;
  remotes?: Record<string, string>;
  pushUrl?: string;
  files?: Record<string, string>;
  /** Files that are there and cannot be read (another program holds them). */
  held?: string[];
  /** The folder is a CCv3 checkout, and every file of the stamp is there too. */
  ccv3?: boolean;
  registry?: object[];
}
const slash = (p: string): string => p.replace(/\\/g, '/').replace(/^[A-Za-z]:/, '');
/** /work/wt is a linked worktree of /work/app (a .git FILE). Every other folder has none. */
const GIT_FILES: Record<string, string> = { '/work/wt/.git': 'gitdir: /work/app/.git/worktrees/wt\n', '/work/app/.git/worktrees/wt/commondir': '../..\n' };
const gitFile = (p: string): string => { const text = GIT_FILES[slash(p)]; if (text === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); return text; };
/** The stamp of a passed app run at HEAD, with the fields of over in place of its own. */
const appStamp = (over: Record<string, unknown> = {}): string => JSON.stringify({
  head: HEAD, branch: 'feat/x', at: new Date(NOW - 60_000).toISOString(), cr_skipped: true, cr_skip_reason: 'app-config', cr_docs_only: false, docs_verified: false,
  summary_ok: true, body_sha256: BODY_SHA, results: APP_ROWS, ...over,
});

function answer(w: World, cwd: string, a: string): { status: number; stdout: string } {
  const ok = (s: string) => ({ status: 0, stdout: `${s}\n` });
  const no = { status: 1, stdout: '' };
  if (cwd === `${HOME}/continuous-claude`) {
    const repos = w.appRepos === undefined ? { 'acme/app': CONTRACT } : w.appRepos;
    if (a !== 'show refs/heads/main:review-router.config.json' || repos === null) return { status: 128, stdout: '' };
    return ok(typeof repos === 'string' ? repos : JSON.stringify({ appRepos: repos }));
  }
  const remotes: Record<string, string> = w.ccv3 ? { fork: CCV3_URL } : w.remotes ?? { origin: `https://github.com/Acme/${cwd === '/work/two' ? 'Two' : 'App'}.git` };
  const pushed = w.pushed === undefined ? HEAD : w.pushed;
  if (a === 'remote -v') return ok(Object.entries(remotes).map(([n, u]) => `${n}\t${u} (fetch)\n${n}\t${u} (push)`).join('\n'));
  if (a === 'remote') return ok(Object.keys(remotes).join('\n'));
  const url = /^remote get-url (--push --all )?(?:--end-of-options )?(\S+)$/.exec(a);
  if (url) return remotes[url[2]] ? ok(url[1] && w.pushUrl ? w.pushUrl : remotes[url[2]]) : { status: 2, stdout: '' };
  if (a === 'rev-parse --path-format=absolute --show-toplevel --git-common-dir') return ok(`${cwd}\n${cwd === '/work/wt' ? '/work/app' : cwd}/.git`);
  if (a === 'rev-parse --show-toplevel') return ok(cwd);
  if (a === 'branch --show-current') return ok('feat/x');
  if (a === 'rev-parse feat/x^{commit}') return ok(HEAD);
  const tracked = /^rev-parse --verify --quiet refs\/remotes\/([^/]+)\/feat\/x\^\{commit\}$/.exec(a);
  if (tracked) return remotes[tracked[1]] && pushed ? ok(pushed) : no;
  return no;
}

function deps(w: World = {}): Deps {
  const stamp = w.stamp === null ? null : appStamp(w.stamp);
  const files: Record<string, string | null> = {
    [`${HOME}/continuous-claude/review-router.config.json`]: JSON.stringify({ decisions: { enforce: true, enforcePush: true } }),
    '/work/review-router.config.json': JSON.stringify({ decisions: { enforce: true, enforcePush: true } }),
    '/work/app/.claude/cache/pre-pr/stamp.json': stamp,
    '/work/app/b.md': BODY,
    ...w.files,
  };
  const registry = JSON.stringify({ projects: w.registry ?? [{ key: 'app', path: '/work/app' }, { key: 'two', path: '/work/two' }, { key: 'old', path: '/work/old', status: 'inactive' }] });
  return {
    env: { ...process.env },
    home: HOME,
    now: () => NOW,
    // No GO row: an app needs none. The CCv3 rows of this file read the check that comes before it (the stamp).
    goRows: () => [],
    readFile: (p) => files[slash(p)] ?? null,
    fileExists: (p: string) => (files[slash(p)] ?? null) !== null || (w.held ?? []).includes(slash(p)),
    git: (cwd, args) => answer(w, slash(cwd), args.join(' ')),
    tapScope: { registry: () => readRegistry({ path: '/reg.json', deps: { readFile: () => registry, realpath: (p) => p } }), realpath: (p) => p, readFile: gitFile },
  } as Deps;
}

const bash = (command: string, cwd = '/work/app', extra: Record<string, unknown> = {}) => ({ session_id: 's', tool_name: 'Bash', tool_input: { command }, cwd, ...extra });
const pwsh = (command: string) => ({ session_id: 's', tool_name: 'PowerShell', tool_input: { command }, cwd: '/work/app' });
const verdict = (input: object, w?: World): Decision => decide(input, deps(w));
const patternOf = (input: object, w?: World): string => { const d = verdict(input, w); return d.action === 'deny' ? d.pattern : d.warn ? 'warn' : 'allow'; };
const auditOf = (input: object, w?: World): string => { const d = verdict(input, w); return d.action === 'allow' ? d.audit ?? '' : ''; };
const reasonOf = (input: object, w?: World): string => { const d = verdict(input, w); return d.action === 'deny' ? d.reason : ''; };

/** Writes the time of a row over the time of this test. */
function setTime(group: 'offers' | 'decisions', id: string, at: string | undefined): void {
  if (at === undefined) return;
  const store = JSON.parse(readFileSync(storeFile, 'utf8'));
  Object.assign(store[group][id], { at, ...(group === 'decisions' ? { tapAt: at } : {}) });
  writeFileSync(storeFile, JSON.stringify(store));
}
/** A question to Dave that he has not answered, by the real store. */
function ask(step: Step, key: string, head: string, at?: string, label = 'One option'): void {
  expect(offerWrite({ step, key, head, spec: { header: 'T', question: 'Q?', options: [{ label }, { label: 'Another option' }] } }).ok).toBe(true);
  setTime('offers', `${step}\n${key}\n${head}`, at);
}
/** A tap of Dave, by the real store. */
function tap(step: Step, key: string, head: string, label: string, at?: string): void {
  ask(step, key, head, undefined, label);
  expect(decisionRecord({ step, key, head, label })).toEqual({ ok: true });
  setTime('decisions', `${step}\n${key}\n${head}`, at);
}
/** A time of today, `minutes` ago (the store drops rows older than a week). */
const ago = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString();

describe('O1 a draft in a registered app opens with no tap', () => {
  it('allows the lone draft create in both shells, and the log line names the app and the head', () => {
    for (const input of [bash(CREATE), pwsh(CREATE)]) {
      expect(patternOf(input)).toBe('allow');
      expect(auditOf(input)).toContain('acme/app@feat/x');
      expect(auditOf(input)).toContain(HEAD.slice(0, 7));
    }
  });
  it('allows one quoted --jq field list', () => {
    expect(patternOf(bash(`${CREATE} --jq '.number,.html_url'`))).toBe('allow');
  });
  it('a worktree of the app needs its own stamp: the one of the main checkout does not count', () => {
    const own = (at: string): World => ({ files: { '/work/wt/b.md': BODY, [`/work/wt/.claude/cache/pre-pr/${at}`]: appStamp() } });
    expect(patternOf(bash(CREATE, '/work/wt'), own('stamp.json'))).toBe('allow');
    expect(patternOf(bash(CREATE, '/work/wt'), own('other.json'))).toBe('open-pr');
  });
  it('control: the tap of Dave still opens a draft that has no stamp', () => {
    expect(patternOf(bash(CREATE), { stamp: null })).toBe('open-pr');
    tap('open-pr', 'acme/app@feat/x:main', HEAD, 'Open draft PR (Recommended)');
    expect(patternOf(bash(CREATE), { stamp: null })).toBe('allow');
  });
});

describe('O2 a stamp that proves nothing keeps the tap', () => {
  const marker = (at: number): Record<string, string> => ({ '/work/app/.claude/cache/pre-pr/stamp.json.void': JSON.stringify({ void: true, at: new Date(at).toISOString() }) });
  it.each<[string, World]>([
    ['no stamp', { stamp: null }],
    ['another head', { stamp: { head: OTHER } }],
    ['older than 24 hours', { stamp: { at: new Date(NOW - 25 * 3_600_000).toISOString() } }],
    ['a time with no zone', { stamp: { at: '2026-12-27T17:59:00' } }],
    ['another body', { stamp: { body_sha256: 'f'.repeat(64) } }],
    ['a newer void marker', { files: marker(NOW) }],
    ['a void marker that is there and cannot be read', { held: ['/work/app/.claude/cache/pre-pr/stamp.json.void'] }],
    ['a failed row', { stamp: { results: [...APP_ROWS, { step: 'gate:gate-2', status: 'FAIL', detail: 'x' }] } }],
    ['no row of an app gate', { stamp: { results: without('gate:tests') } }],
    ['an app gate that did not run', { stamp: { results: withStatus('gate:tests', 'SKIP') } }],
    ['no row that says the CLI review was skipped', { stamp: { results: without('coderabbit') } }],
    ['evidence that is only a note', { stamp: { results: withStatus('evidence', 'NOTE') } }],
    ['no rows', { stamp: { results: [] } }],
  ])('%s', (_name, w) => expect(patternOf(bash(CREATE), w)).toBe('open-pr'));
});

describe('O3 app-config counts only when the contract says cli_review false', () => {
  const review = { 'acme/app': { ...CONTRACT, cli_review: true } };
  const reviewed = withStatus('coderabbit', 'PASS');
  it('keeps the tap when the contract asks for the CLI review and the stamp skipped it', () => {
    expect(patternOf(bash(CREATE), { appRepos: review })).toBe('open-pr');
  });
  it('allows a finished review under either contract', () => {
    const stamp = { cr_skipped: false, cr_skip_reason: null, results: reviewed };
    expect(patternOf(bash(CREATE), { appRepos: review, stamp })).toBe('allow');
    expect(patternOf(bash(CREATE), { stamp })).toBe('allow');
  });
  it.each(['flag', 'cap', 'cli-cap', 'cli-missing', 'cli-error', 'rate-limited', 'answer-key', 'docs-only', '', null])('keeps the tap for the skip reason %s', (reason) => {
    expect(patternOf(bash(CREATE), { stamp: { cr_skip_reason: reason } })).toBe('open-pr');
  });
});

describe('O4 only the contract on CCv3 main counts', () => {
  it.each<[string, World]>([
    ['no entry for this repo', { appRepos: {} }],
    ['an entry for another repo', { appRepos: { 'acme/other': CONTRACT } }],
    ['a contract that names another remote', { appRepos: { 'acme/app': { ...CONTRACT, remote: 'up' } } }],
    ['a missing field', { appRepos: { 'acme/app': { remote: 'origin', required_checks: ['checks'], reviewers: 'none', cli_review: false } } }],
    ['a field nobody knows', { appRepos: { 'acme/app': { ...CONTRACT, extra: 1 } } }],
    ['cli_review as a text', { appRepos: { 'acme/app': { ...CONTRACT, cli_review: 'false' } } }],
    ['two spellings of one repo', { appRepos: { 'acme/app': CONTRACT, 'Acme/App': CONTRACT } }],
    ['a config that does not parse', { appRepos: '{torn' }],
    ['a config that git cannot read', { appRepos: null }],
    ['a contract that only the config of the app holds', { appRepos: {}, files: { '/work/app/review-router.config.json': JSON.stringify({ appRepos: { 'acme/app': CONTRACT } }) } }],
  ])('%s keeps the tap', (_name, w) => expect(patternOf(bash(CREATE), w)).toBe('open-pr'));
  it('an entry that is switched off or not there leaves the folder as it was on main', () => {
    expect(patternOf(bash(CREATE, '/work/old'))).toBe('allow');
    expect(auditOf(bash(CREATE, '/work/old'))).toBe('');
  });
});

describe('O5 only a lone plain draft into main', () => {
  it.each([
    ['no draft field', CREATE.replace('-F draft=true ', '')],
    ['draft as a text', CREATE.replace('-F draft=true', '-f draft=true')],
    ['draft=false', CREATE.replace('draft=true', 'draft=false')],
    ['another base', CREATE.replace('base=main', 'base=dev')],
    ['no base', CREATE.replace('-F base=main ', '')],
    ['no body file', CREATE.replace('-F body=@b.md', '-f body=text')],
    ['a body from stdin', CREATE.replace('body=@b.md', 'body=@-')],
    ['the pull request command of gh', 'gh pr create --draft --head feat/x --base main --title t --body-file b.md'],
    ['a command before it', `git fetch origin && ${CREATE}`],
    ['a command after it', `${CREATE}; git status`],
    ['a cd before it', `cd /work/app && ${CREATE}`],
    ['a pipe', `${CREATE} | cat`],
    ['two creates', `${CREATE}\n${CREATE}`],
    ['fields from a file', `${CREATE} --input x.json`],
    ['a head of another owner', CREATE.replace('head=feat/x', 'head=someone:feat/x')],
    ['another repo', CREATE.replace('acme/app', 'acme/other')],
  ])('%s is not allowed', (_name, command) => expect(patternOf(bash(command))).not.toBe('allow'));
  it('a subagent and a Desktop Commander shell are not allowed', () => {
    expect(patternOf(bash(CREATE, '/work/app', { agent_id: 'a1' }))).toBe('subagent');
    expect(patternOf({ session_id: 's', tool_name: 'mcp__plugin_desktop-commander_desktop-commander__start_process', tool_input: { command: CREATE }, cwd: '/work/app' })).not.toBe('allow');
  });
});

describe('O6 the head is on the contract remote', () => {
  it.each<[string, World]>([
    ['not pushed', { pushed: null }],
    ['pushed at another commit', { pushed: OTHER }],
    ['a remote that pushes to another repo', { pushUrl: 'https://github.com/me/fork.git' }],
  ])('%s keeps the tap', (_name, w) => expect(patternOf(bash(CREATE), w)).not.toBe('allow'));
});

describe('O7 a word of Dave that is no yes stays', () => {
  const KEYS = ['acme/app@feat/x:main', 'acme/app@feat/x'];
  it.each(KEYS)('keeps the tap after "Not now" at this head, and while the question is asked again (%s)', (key) => {
    tap('open-pr', key, HEAD, 'Not now');
    expect(patternOf(bash(CREATE))).toBe('open-pr');
    // The same question once more: the store drops the "Not now" that it asks again.
    ask('open-pr', key, HEAD);
    expect(patternOf(bash(CREATE))).toBe('open-pr');
    expect(reasonOf(bash(CREATE))).not.toContain('No-tap form');
  });
  it('a word at another head does not count', () => {
    tap('open-pr', KEYS[0], OTHER, 'Not now');
    expect(patternOf(bash(CREATE))).toBe('allow');
    ask('open-pr', KEYS[1], OTHER);
    expect(patternOf(bash(CREATE))).toBe('allow');
  });
  it('a store that is there and cannot be read keeps the tap: a "Not now" may stand in it', () => {
    writeFileSync(storeFile, '{torn');
    expect(patternOf(bash(CREATE))).toBe('open-pr');
  });
});

describe('O8 a CCv3 create stays as it is', () => {
  const ccv3 = CREATE.replace('acme/app', 'Rev4nchist/Continuous-Claude-v3');
  const listed = { 'rev4nchist/continuous-claude-v3': { ...CONTRACT, remote: 'fork' } };
  it('an app-config stamp opens nothing in a CCv3 checkout, and a contract entry for CCv3 changes nothing', () => {
    expect(patternOf(bash(ccv3), { ccv3: true })).toBe('open-pr');
    expect(patternOf(bash(ccv3), { ccv3: true, appRepos: listed })).toBe('open-pr');
    expect(reasonOf(bash(ccv3), { ccv3: true, appRepos: listed })).toContain('standing yes: pre-pr stamp');
  });
  it('stampProves without the app rule refuses app-config', () => {
    const raw = JSON.stringify({ head: HEAD, at: new Date(NOW - 60_000).toISOString(), cr_skipped: true, cr_skip_reason: 'app-config', body_sha256: BODY_SHA, results: APP_ROWS });
    expect(standing.stampProves(raw, HEAD, BODY, NOW)).toBe(false);
  });
});

describe('O9 the deny says what is missing', () => {
  const BANNED = /land-pr|ship-ask|\bfork\b|parcadei|seat|GO row|tapGate|enforceAppPush|single quotes/i;
  it.each<[string, string, World, string]>([
    ['command form', `cd /work/app && ${CREATE}`, {}, 'Run the form alone, from the app folder.'],
    ['pushed head', CREATE, { pushed: null }, 'Push this head to the remote of the app contract first.'],
    ['body file', CREATE, { stamp: { body_sha256: 'f'.repeat(64) } }, 'run pre-pr again with this body file.'],
    ['pre-pr stamp', CREATE, { stamp: null }, 'Run pre-pr on the pushed head with this body file first.'],
  ])('names the check and its repair before the question to Dave: %s', (check, command, w, repair) => {
    const text = reasonOf(bash(command), w);
    expect(text).toContain(`No-tap form: ${check} did not pass. `);
    expect(text).toContain(repair);
    expect(text.indexOf(repair)).toBeLessThan(text.indexOf('Ask him first'));
    expect(text).toContain('gh api repos/acme/app/pulls -X POST -F draft=true -F head=<branch> -F base=main -F body=@<file>');
    expect(text).not.toMatch(BANNED);
  });
  it('says nothing about the no-tap form when the app has no contract, and for the pull request command of gh', () => {
    expect(reasonOf(bash(CREATE), { appRepos: {} })).not.toContain('No-tap form');
    expect(reasonOf(bash('gh pr create --draft --head feat/x --base main --title t --body-file b.md'))).not.toContain('No-tap form');
  });
  it('gives no no-tap form for a draft into another base: that form opens a draft into main', () => {
    const text = reasonOf(bash(CREATE.replace('base=main', 'base=dev')));
    expect(text).toContain('into dev');
    expect(text).not.toContain('No-tap form');
  });
  it('names the summary file, so that a run whose summary is only a note is not repeated for nothing', () => {
    const text = reasonOf(bash(CREATE), { stamp: { summary_ok: false, results: withStatus('summary', 'NOTE') } });
    expect(text).toContain('No-tap form: pre-pr stamp did not pass. ');
    expect(text).toContain('.claude/cache/pre-pr/summary.md');
  });
  it('control: a tool write of the app stamp is refused', () => {
    expect(patternOf({ tool_name: 'Write', tool_input: { file_path: '/work/app/.claude/cache/pre-pr/stamp.json' }, cwd: '/work/app' })).toBe('store-write');
  });
});

describe('O10 app-ask says "No question needed" only where the gate allows', () => {
  /** The light check of app-ask over the world of a row: true when it asks nothing. */
  const asksNothing = (w: World): boolean => {
    const stamp = w.stamp === null ? null : JSON.parse(appStamp(w.stamp));
    const marker = w.files?.['/work/app/.claude/cache/pre-pr/stamp.json.void'];
    const repos = w.appRepos === undefined ? { 'acme/app': CONTRACT } : w.appRepos;
    const standingReads = {
      enforced: true, held: appAsk.openHeld, stamp: () => stamp, voidAt: () => (marker ? Date.parse(JSON.parse(marker).at) : null),
      contract: (repo: string) => (typeof repos === 'object' && repos !== null ? appContractOf({ appRepos: repos }, repo).contract : null),
    };
    const git = (args: string[]) => answer(w, '/work/app', args.filter((x) => x !== '--end-of-options').join(' ').replace(/^rev-parse HEAD(\^\{tree\})?$/, 'rev-parse feat/x^{commit}'));
    try { appAsk.planWith({ sub: 'open-pr', remote: 'origin', base: 'main' }, { git, standing: standingReads, now: () => NOW }); return false; } catch (err) { return /No question needed/.test(String(err)); }
  };
  const step = (name: string, status: string): World => ({ stamp: { results: withStatus(name, status) } });
  it.each<[string, World, boolean]>([
    ['the good world', {}, true],
    ['a finished review', { stamp: { cr_skipped: false, cr_skip_reason: null, results: withStatus('coderabbit', 'PASS') } }, true],
    ['a summary note that pre-pr took', { stamp: { summary_ok: true, results: withStatus('summary', 'NOTE') } }, true],
    ['a summary note with no summary', { stamp: { summary_ok: false, results: withStatus('summary', 'NOTE') } }, false],
    ['a verified docs-only branch', { appRepos: { 'acme/app': { ...CONTRACT, cli_review: true } }, stamp: { cr_skip_reason: 'docs-only', cr_docs_only: true, docs_verified: true } }, true],
    ['docs-only that was not verified', { appRepos: { 'acme/app': { ...CONTRACT, cli_review: true } }, stamp: { cr_skip_reason: 'docs-only', cr_docs_only: true } }, false],
    ['no stamp', { stamp: null }, false], ['another head', { stamp: { head: OTHER } }, false], ['an old stamp', { stamp: { at: new Date(NOW - 25 * 3_600_000).toISOString() } }, false],
    ['a void marker', { files: { '/work/app/.claude/cache/pre-pr/stamp.json.void': JSON.stringify({ void: true, at: new Date(NOW).toISOString() }) } }, false],
    ['a flag skip', { stamp: { cr_skip_reason: 'flag' } }, false], ['no gate row', { stamp: { results: without('gate:tests') } }, false], ['a gate that did not run', step('gate:tests', 'SKIP'), false],
    ['evidence as a note', step('evidence', 'NOTE'), false], ['no git:behind row', { stamp: { results: without('git:behind') } }, false], ['no review row', { stamp: { results: without('coderabbit') } }, false],
    ['no contract', { appRepos: {} }, false], ['a contract for another remote', { appRepos: { 'acme/app': { ...CONTRACT, remote: 'up' } } }, false], ['not pushed', { pushed: null }, false], ['pushed elsewhere', { pushed: OTHER }, false],
    ['a remote that pushes to another repo', { pushUrl: 'https://github.com/me/fork.git' }, false],
  ])('%s', (_name, w, want) => {
    expect(asksNothing(w)).toBe(want);
    expect(patternOf(bash(CREATE), w)).toBe(want ? 'allow' : 'open-pr');
  });
  it('a word of Dave counts the same in both', () => {
    ask('open-pr', 'acme/app@feat/x', HEAD);
    expect(asksNothing({})).toBe(false);
    expect(patternOf(bash(CREATE))).toBe('open-pr');
    tap('open-pr', 'acme/app@feat/x', HEAD, 'Open draft PR (Recommended)');
    expect(asksNothing({})).toBe(true);
    expect(patternOf(bash(CREATE))).toBe('allow');
  });
});

describe('L1 the Land tap also allows the ready step', () => {
  it.each(['Land now', 'Land now (Recommended)', 'Land when READY', 'Land when READY (Recommended)'])('allows it after "%s", with a line in the log', (label) => {
    expect(patternOf(bash(READY))).toBe('ready');
    tap('land', 'acme/app#7', HEAD, label);
    expect(patternOf(bash(READY))).toBe('allow');
    expect(auditOf(bash(READY))).toContain('acme/app#7');
  });
  it('does not use the Land tap up: the land step still finds it', () => {
    tap('land', 'acme/app#7', HEAD, 'Land when READY (Recommended)');
    expect(patternOf(bash(READY))).toBe('allow');
    expect(patternOf(bash(READY))).toBe('allow');
    expect(JSON.parse(readFileSync(storeFile, 'utf8')).decisions[`land\nacme/app#7\n${HEAD}`].label).toBe('Land when READY (Recommended)');
  });
  it('allows the form that names its own repo', () => {
    tap('land', 'acme/app#7', HEAD, 'Land now');
    expect(patternOf(bash(`${READY} -R acme/app`))).toBe('allow');
  });
});

describe('L2 only the newest Land answer for this pull request counts', () => {
  it.each(['Keep open', 'Return to draft', 'Merge now (no READY check)', 'Land when READY (from the review pick)', 'Not now', 'Landing now'])('keeps the tap after "%s"', (label) => {
    tap('land', 'acme/app#7', HEAD, label);
    expect(patternOf(bash(READY))).toBe('ready');
  });
  it('another pull request and another repo keep the tap', () => {
    tap('land', 'acme/app#8', HEAD, 'Land now');
    tap('land', 'acme/other#7', HEAD, 'Land now');
    expect(patternOf(bash(READY))).toBe('ready');
  });
  it('a later "Keep open" at a newer head ends the older yes; a later yes ends the older "Keep open"', () => {
    tap('land', 'acme/app#7', HEAD, 'Land now', ago(30));
    tap('land', 'acme/app#7', OTHER, 'Keep open', ago(20));
    expect(patternOf(bash(READY))).toBe('ready');
    tap('land', 'acme/app#7', HEAD, 'Land now', ago(10));
    expect(patternOf(bash(READY))).toBe('allow');
  });
  it('the Land question asked again at the newer head does not bring the older yes back', () => {
    tap('land', 'acme/app#7', HEAD, 'Land now', ago(30));
    tap('land', 'acme/app#7', OTHER, 'Keep open', ago(20));
    ask('land', 'acme/app#7', OTHER, ago(10));
    expect(patternOf(bash(READY))).toBe('ready');
  });
  it('a later "Not now" or a later open question on the ready step ends the Land yes; an earlier one does not', () => {
    tap('land', 'acme/app#7', HEAD, 'Land now', ago(30));
    tap('ready', 'acme/app#7', HEAD, 'Not now', ago(20));
    expect(patternOf(bash(READY))).toBe('ready');
    ask('ready', 'acme/app#7', HEAD, ago(10));
    expect(patternOf(bash(READY))).toBe('ready');
    tap('land', 'acme/app#7', HEAD, 'Land now', ago(5));
    expect(patternOf(bash(READY))).toBe('allow');
  });
  it('a Land tap of a CCv3 pull request marks nothing ready, also in a registered clone whose remote has another spelling', () => {
    const clone: World = { remotes: { origin: 'ssh://git@github.com:22/Rev4nchist/Continuous-Claude-v3.git' } };
    tap('land', 'Rev4nchist/Continuous-Claude-v3#7', HEAD, 'Land now');
    expect(patternOf(bash(READY), clone)).toBe('ready');
  });
  it('a row whose time cannot be read keeps the tap', () => {
    tap('land', 'acme/app#7', HEAD, 'Land now', 'no time');
    expect(patternOf(bash(READY))).toBe('ready');
  });
});

describe('L3 the old limits of the ready step stay', () => {
  it('two ready calls, no number and a subagent are refused with a Land tap on record', () => {
    tap('land', 'acme/app#7', HEAD, 'Land now');
    expect(patternOf(bash(`${READY}; gh pr ${'ready'} 8`))).toBe('ready-many');
    expect(patternOf(bash(`gh pr ${'ready'}`))).toBe('no-pr');
    expect(patternOf(bash(READY, '/work/app', { agent_id: 'a1' }))).toBe('subagent');
    expect(patternOf(bash(`${READY} -R other/lib`))).toBe('repo-differs');
  });
  it('a ready judged in two folders keeps both log lines: the Land tap of one app and the used ready tap of the other', () => {
    tap('ready', 'acme/app#7', HEAD, 'Mark ready for review');
    tap('land', 'acme/two#7', HEAD, 'Land now');
    const line = auditOf(bash(`cd /work/two; ${READY}`));
    expect(line).toContain('ready by the Land tap: acme/two#7');
    expect(line).toContain('ready tap used: acme/app#7');
  });
  it('control: the ready tap is still used once', () => {
    tap('ready', 'acme/app#7', HEAD, 'Mark ready for review');
    expect(patternOf(bash(READY))).toBe('allow');
    expect(patternOf(bash(READY))).toBe('ready');
  });
});

describe('L4 the ready deny names the one click first', () => {
  const LAND = "node '/home/tester/continuous-claude/scripts/github/ship-ask.mjs' land --pr 7 --repo acme/app --json";
  it('names the Land question before the ready question, with full paths', () => {
    const text = reasonOf(bash(READY));
    expect(text).toContain(LAND);
    expect(text).toContain("app-ask.mjs' ready --pr 7");
    expect(text.indexOf(LAND)).toBeLessThan(text.indexOf('app-ask.mjs'));
  });
  it('an app with no contract keeps the ready question alone: the Land question refuses it', () => {
    for (const appRepos of [{}, null]) {
      expect(patternOf(bash(READY), { appRepos })).toBe('ready');
      expect(reasonOf(bash(READY), { appRepos })).not.toContain('ship-ask');
    }
  });
});

describe('D1 the gate and review-status.mjs read one contract', () => {
  type Reader = (text: string | null, repo: string) => { remote: string; cliReview: boolean } | null;
  const read = (config: unknown, repo: string) => (standing as unknown as { appContractIn: Reader }).appContractIn(JSON.stringify(config), repo);
  const one = (over: Record<string, unknown>, key = 'acme/app') => ({ appRepos: { [key]: { ...CONTRACT, ...over } } });
  const rule = { dir: 'db/migrations', db_url_env: 'APP_DB_URL', applied_table: 'app.migrations' };
  const cases: [string, unknown, string][] = [
    ['a good entry', one({}), 'acme/app'],
    ['a repo in another case', one({}, 'Acme/App'), 'ACME/app'],
    ['cli_review true', one({ cli_review: true }), 'acme/app'],
    ['a migration rule', one({ migrations: rule }), 'acme/app'],
    ['a migration rule with .. in the folder', one({ migrations: { ...rule, dir: '../db' } }), 'acme/app'],
    ['a migration rule with a harness database', one({ migrations: { ...rule, db_url_env: 'DATABASE_URL' } }), 'acme/app'],
    ['a migration rule with one more key', one({ migrations: { ...rule, x: 1 } }), 'acme/app'],
    ['a remote that opens with a dash', one({ remote: '-x' }), 'acme/app'],
    ['no required check', one({ required_checks: [] }), 'acme/app'],
    ['a check listed twice', one({ required_checks: ['a', 'a'] }), 'acme/app'],
    ['an empty check name', one({ required_checks: [' '] }), 'acme/app'],
    ['another reviewer', one({ reviewers: 'coderabbit' }), 'acme/app'],
    ['cli_review as a number', one({ cli_review: 0 }), 'acme/app'],
    ['one more field', one({ note: 'x' }), 'acme/app'],
    ['an entry that is a list', { appRepos: { 'acme/app': [] } }, 'acme/app'],
    ['appRepos that is a list', { appRepos: [] }, 'acme/app'],
    ['no appRepos', {}, 'acme/app'],
    ['two spellings', { appRepos: { 'acme/app': CONTRACT, 'ACME/APP': CONTRACT } }, 'acme/app'],
    ['the CCv3 repo', one({}, 'rev4nchist/continuous-claude-v3'), 'Rev4nchist/Continuous-Claude-v3'],
    ['the upstream repo', one({}, 'parcadei/continuous-claude-v3'), 'parcadei/Continuous-Claude-v3'],
    ['no repo name', one({}, ''), ''],
  ];
  it.each(cases)('%s', (_name, config, repo) => {
    const want = appContractOf(config, repo).contract;
    expect(read(config, repo)).toEqual(want === null ? null : { remote: want.remote, cliReview: want.cli_review });
  });
  it('a missing or torn text is no contract', () => {
    const { appContractIn } = standing as unknown as { appContractIn: Reader };
    expect(appContractIn(null, 'acme/app')).toBeNull();
    expect(appContractIn('{torn', 'acme/app')).toBeNull();
    expect(appContractIn('null', 'acme/app')).toBeNull();
  });
});
