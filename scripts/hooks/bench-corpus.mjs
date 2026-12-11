#!/usr/bin/env node
/**
 * bench-corpus -- a scrubbed real-payload hook bench (card csr-measure, CSR Wave 0).
 *
 * The corpus is scripts/hooks/bench-corpus/<guard>/<kind>-<name>.json: { guard, kind, name, expect: [out classes], payload: { tool_name, tool_input } }.
 * kind is deny (a payload the guard refuses or asks about), allow (a payload on a tool it watches that it lets through) or none (a payload on a tool it ignores).
 * Every guard has the kinds its GUARDS entry requires. A kind a guard cannot show offline is named in `skip` with its reason (never silently missing).
 * Scrub rule: a fixture holds no user name, home path, email, token or session id. The cwd and the session id are the placeholders ${PROJ} and ${SESSION}.
 *
 * The bench runs the BUILT hook (.claude/hooks/dist/<hook>.mjs) with the payload on stdin, as Claude Code does. It never touches the live state:
 * USERPROFILE and HOME are a temp folder (a copy of .claude/rules-ondemand inside it), the database variables are empty, and each run uses a new session id
 * (the rule router blocks once per session). Per fixture: one warm run (dropped), then --runs timed runs. A run whose out class is not in `expect` is DRIFT: exit 1.
 *
 * Usage: node scripts/hooks/bench-corpus.mjs check                         corpus shape and scrub, no hook runs
 *        node scripts/hooks/bench-corpus.mjs run [--runs 7] [--out f] [--baseline f]   one bench; --baseline prints p50 against a frozen file
 *        node scripts/hooks/bench-corpus.mjs freeze --sha <40 hex> [--runs 7] [--out f]  a bench written as the baseline JSON; the dist must equal the dist at <sha>
 * Exit: 0 ok, 1 drift or a failed check, 2 usage error or a refused freeze.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { percentile } from './hook-trace-report.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO = path.resolve(HERE, '..', '..');
export const CORPUS_DIR = path.join(HERE, 'bench-corpus');
export const BASELINE_FILE = path.join(HERE, 'bench-baseline.json');
export const KINDS = ['deny', 'allow', 'none'];

/** The guards of the bench: the built hook name, the kinds it must have, and the reason for each kind it cannot show offline. */
export const GUARDS = {
  'destructive-command-guard': { kinds: ['deny', 'allow', 'none'] },
  'package-install-guard': { kinds: ['deny', 'allow', 'none'] },
  'decision-gate': { kinds: ['deny', 'allow', 'none'] },
  'rule-router': { kinds: ['deny', 'allow', 'none'] },
  'file-claims': { kinds: ['allow', 'none'], skip: { deny: 'a conflict needs a coordination database; the bench runs with none' } },
};

const SCRUB = [
  [/[A-Za-z]:[\\/]+Users[\\/]+(?!someone\b)[^\\/\s"']+/i, 'a home path of a real user'],
  [/\/home\/(?!someone\b)[^/\s"']+/, 'a home path of a real user'],
  [/dkhay|rev4nchist/i, 'a user or account name'],
  [/[\w.+-]+@[\w-]+\.[\w.-]+/, 'an email address'],
  [/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i, 'a uuid (a session id)'],
  [/\b(?:gh[pousr]_|github_pat_|sk-|xox[abprs]-|AKIA)[A-Za-z0-9_-]{8,}/, 'a token'],
];

/** The out class of a hook's stdout. The same keys as classifyOut in .claude/hooks/src/lib/trace-boot.ts (a TS file: the rules are copied, not imported). */
export function classOf(text) {
  const t = String(text ?? '').trim();
  if (!t) return 'none';
  let o;
  try { o = JSON.parse(t); } catch {
    // Not one JSON value (several lines, or cut): the key tests of classifyOut in trace-boot.ts.
    const pd = /"permissionDecision"\s*:\s*"(deny|ask|allow)"/.exec(t)?.[1];
    if (pd) return pd;
    if (/"decision"\s*:\s*"block"/.test(t)) return 'block';
    if (/"additionalContext"\s*:/.test(t)) return 'inject';
    if (/"systemMessage"\s*:/.test(t)) return 'message';
    return 'none';
  }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return 'none';
  const hso = o.hookSpecificOutput ?? {};
  const pd = hso.permissionDecision ?? o.permissionDecision;
  if (pd === 'deny' || pd === 'ask' || pd === 'allow') return pd;
  if (o.decision === 'block' || o.result === 'block') return 'block';
  if (typeof hso.additionalContext === 'string') return 'inject';
  if (typeof o.systemMessage === 'string') return 'message';
  return 'none';
}

/** Reads the corpus. Returns { fixtures, problems }: a problem names the file or guard. Pure file reads. */
export function readCorpus(dir = CORPUS_DIR) {
  const fixtures = [];
  const problems = [];
  const guards = existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name) : [];
  for (const g of guards) {
    for (const f of readdirSync(path.join(dir, g)).filter((n) => n.endsWith('.json')).sort()) {
      const rel = `${g}/${f}`;
      const text = readFileSync(path.join(dir, g, f), 'utf8');
      let fx;
      try { fx = JSON.parse(text); } catch { problems.push(`${rel}: not JSON`); continue; }
      if (fx.guard !== g || !KINDS.includes(fx.kind) || typeof fx.name !== 'string' || !Array.isArray(fx.expect) || !fx.expect.length || !fx.payload?.tool_name || typeof fx.payload.tool_input !== 'object') {
        problems.push(`${rel}: needs guard (= folder), kind (${KINDS.join('|')}), name, expect (a list of out classes) and payload { tool_name, tool_input }`);
        continue;
      }
      if (!f.startsWith(`${fx.kind}-`)) problems.push(`${rel}: the file name must start with "${fx.kind}-"`);
      for (const [re, what] of SCRUB) if (re.test(text)) problems.push(`${rel}: holds ${what}`);
      fixtures.push({ ...fx, file: rel });
    }
  }
  for (const [g, spec] of Object.entries(GUARDS)) {
    for (const k of spec.kinds) if (!fixtures.some((x) => x.guard === g && x.kind === k)) problems.push(`${g}: no ${k} fixture`);
    for (const k of KINDS) if (!spec.kinds.includes(k) && !spec.skip?.[k]) problems.push(`${g}: kind ${k} is neither required nor named in skip`);
  }
  for (const g of guards) if (!GUARDS[g]) problems.push(`${g}: a corpus folder with no GUARDS entry`);
  return { fixtures, problems };
}

const fill = (v, vars) => (typeof v === 'string' ? v.replace(/\$\{PROJ\}/g, vars.PROJ).replace(/\$\{SESSION\}/g, vars.SESSION)
  : Array.isArray(v) ? v.map((x) => fill(x, vars)) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x, vars)])) : v);

/**
 * One hook run in the sandbox: { ms, out, code, failed }. failed is true when the run has a spawn error (a timeout is one) or ended on a signal:
 * its empty stdout says nothing about the hook, so it is no `none` sample (out is "failed"). A non-zero exit status with an output stays a sample: the hooks
 * use exit codes of their own, and the class of what they print is what the bench reads.
 */
export function runOnce({ repo, guard, payload, home, proj, session, spawn = spawnSync }) {
  const vars = { PROJ: proj.replace(/\\/g, '/'), SESSION: session };
  const input = JSON.stringify({ session_id: session, transcript_path: `${vars.PROJ}/transcript.jsonl`, cwd: vars.PROJ, hook_event_name: 'PreToolUse', ...fill(payload, vars) });
  const t0 = performance.now();
  const r = spawn(process.execPath, [path.join(repo, '.claude', 'hooks', 'dist', `${guard}.mjs`)], {
    input, encoding: 'utf8', cwd: proj, timeout: 30000, windowsHide: true,
    env: { ...process.env, USERPROFILE: home, HOME: home, CLAUDE_PROJECT_DIR: proj, CLAUDE_RULE_ROUTER_STATE_DIR: home, CONTINUOUS_CLAUDE_DB_URL: '', DATABASE_URL: '', OPC_POSTGRES_URL: '' },
  });
  const failed = Boolean(r.error || r.signal);
  return { ms: Math.round((performance.now() - t0) * 10) / 10, out: failed ? 'failed' : classOf(r.stdout), code: r.status, failed };
}

/** Free memory (GB) and processor load (percent, or null when unreadable) now. */
export function sampleMachine(exec = spawnSync) {
  const freeGB = Math.round((os.freemem() / 2 ** 30) * 10) / 10;
  let loadPct = null;
  if (process.platform === 'win32') {
    const r = exec('powershell', ['-NoProfile', '-Command', '(Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average'], { encoding: 'utf8', windowsHide: true, timeout: 20000 });
    const n = Number(String(r.stdout ?? '').trim());
    if (r.status === 0 && Number.isFinite(n)) loadPct = Math.round(n);
  } else loadPct = Math.round((os.loadavg()[0] / os.cpus().length) * 100);
  return { freeGB, loadPct };
}

/** The bench: every fixture, 1 warm run and `runs` timed runs. Returns the report object. */
export function bench({ repo = REPO, fixtures, runs = 7, spawn = spawnSync, machine = sampleMachine }) {
  const home = mkdtempSync(path.join(os.tmpdir(), 'hook-bench-home-'));
  const proj = mkdtempSync(path.join(os.tmpdir(), 'hook-bench-proj-'));
  try {
    mkdirSync(path.join(home, '.claude'), { recursive: true });
    const rules = path.join(repo, '.claude', 'rules-ondemand');
    if (existsSync(rules)) cpSync(rules, path.join(home, '.claude', 'rules-ondemand'), { recursive: true });
    const before = machine();
    let n = 0;
    const rows = fixtures.map((fx) => {
      const go = () => runOnce({ repo, guard: fx.guard, payload: fx.payload, home, proj, session: `bench-${process.pid}-${(n += 1)}`, spawn });
      go();
      const all = Array.from({ length: runs }, go);
      const timed = all.filter((t) => !t.failed); // a failed run is no sample: not in the timing, not in the drift check
      const failed = all.length - timed.length;
      const ms = timed.map((t) => t.ms);
      const drift = [...new Set(timed.filter((t) => !fx.expect.includes(t.out)).map((t) => t.out))];
      const stat = (f) => (ms.length ? f(ms) : null);
      return { guard: fx.guard, kind: fx.kind, name: fx.name, out: timed[0]?.out ?? 'failed', n: timed.length, p50: stat((m) => percentile(m, 50)), p95: stat((m) => percentile(m, 95)), min: stat((m) => Math.min(...m)), max: stat((m) => Math.max(...m)), ...(failed ? { failed } : {}), ...(drift.length ? { drift } : {}) };
    });
    return { schema: 1, at: new Date().toISOString(), node: process.version, platform: process.platform, runsPerFixture: runs, machine: { before, after: machine() }, rows };
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(proj, { recursive: true, force: true });
  }
}

/** Freeze check: the sha is 40 hex, and the dist folder at HEAD equals the dist at that sha. Returns null when fine, else the refusal text. */
export function freezeRefusal(sha, repo = REPO, git = spawnSync) {
  if (!/^[0-9a-f]{40}$/.test(String(sha ?? ''))) return 'freeze needs --sha <the full 40-character sha the baseline is named for>';
  const g = (args) => git('git', ['-C', repo, ...args], { encoding: 'utf8', windowsHide: true });
  if (g(['cat-file', '-e', `${sha}^{commit}`]).status !== 0) return `${sha} is not a commit of this repo (fetch it first)`;
  if (g(['diff', '--quiet', sha, 'HEAD', '--', '.claude/hooks/dist']).status !== 0) return `.claude/hooks/dist at HEAD differs from the dist at ${sha}: the bench would not measure that sha`;
  if (g(['status', '--porcelain', '--', '.claude/hooks/dist']).stdout.trim()) return '.claude/hooks/dist has uncommitted changes';
  return null;
}

function parseArgs(argv) {
  const a = { cmd: argv[0], runs: 7 };
  for (let i = 1; i < argv.length; i += 2) {
    const k = argv[i];
    const v = argv[i + 1];
    if (!['--runs', '--out', '--baseline', '--sha'].includes(k) || v === undefined) throw new Error(`unknown argument or missing value: ${k}`);
    if (k === '--runs') { const n = Number(v); if (!Number.isInteger(n) || n < 1 || n > 100) throw new Error('--runs must be a whole number from 1 to 100'); a.runs = n; } else a[k.slice(2)] = v;
  }
  if (!['check', 'run', 'freeze'].includes(a.cmd)) throw new Error('the command is check, run or freeze');
  return a;
}

/** `deps` is a seam for the tests: benchFn (the bench), refuse (the freeze check) and write (the file write). */
export function main(argv = process.argv.slice(2), repo = REPO, deps = {}) {
  const { benchFn = bench, refuse = freezeRefusal, write = writeFileSync } = deps;
  let a;
  try { a = parseArgs(argv); } catch (err) { console.error(`bench-corpus: ${err.message}`); return 2; }
  const { fixtures, problems } = readCorpus();
  if (problems.length) { console.error(`bench-corpus: the corpus has ${problems.length} problem(s):\n  ${problems.join('\n  ')}`); return a.cmd === 'check' ? 1 : 2; }
  if (a.cmd === 'check') { console.log(`bench-corpus: OK, ${fixtures.length} fixtures for ${Object.keys(GUARDS).length} guards, no scrub hit`); return 0; }
  if (a.cmd === 'freeze') { const why = refuse(a.sha, repo); if (why) { console.error(`bench-corpus: ${why}`); return 2; } }
  const rep = { ...benchFn({ repo, fixtures, runs: a.runs }), ...(a.cmd === 'freeze' ? { sha: a.sha } : {}) };
  const drifted = rep.rows.filter((r) => r.drift || r.failed);
  // A freeze is the accepted baseline: it is written only from a bench with no drift and no failed run. A run with --out is a diagnostic and is always written.
  if (a.out || (a.cmd === 'freeze' && !drifted.length)) write(a.out ?? BASELINE_FILE, `${JSON.stringify(rep, null, 2)}\n`);
  let base = null;
  if (a.baseline) { try { base = JSON.parse(readFileSync(a.baseline, 'utf8')); } catch { console.error(`bench-corpus: cannot read ${a.baseline}`); return 2; } }
  console.log(`hook bench (${rep.rows.length} fixtures, ${rep.runsPerFixture} timed runs each; free ${rep.machine.before.freeGB} GB, load ${rep.machine.before.loadPct ?? '-'}%)`);
  for (const r of rep.rows) {
    const b = base?.rows?.find((x) => x.guard === r.guard && x.name === r.name);
    console.log(`  ${r.guard} ${r.kind} ${r.name}: out ${r.out}, p50 ${r.p50} ms, p95 ${r.p95} ms${b ? `, baseline p50 ${b.p50} ms` : ''}${r.drift ? `, DRIFT ${r.drift.join(',')}` : ''}${r.failed ? `, ${r.failed} FAILED run(s) left out` : ''}`);
  }
  if (drifted.length) {
    console.error(`bench-corpus: ${drifted.length} fixture(s) with DRIFT (a hook printed a class its fixture does not expect) or a failed run (spawn error, timeout or signal)${a.cmd === 'freeze' ? '; the baseline was not written' : ''}`);
    return 1;
  }
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(main());
