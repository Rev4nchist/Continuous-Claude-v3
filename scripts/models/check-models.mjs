#!/usr/bin/env node
/**
 * Runs the pilot models with the `tla` package (0.0.20) and compares each result with the expected one.
 *
 * Usage, in this folder after `npm ci --ignore-scripts`:
 *   node check-models.mjs                 all cases
 *   node check-models.mjs --case <name>   one case, with its full trace
 *   node check-models.mjs --out <folder>  also writes one text file per case and summary.json
 *
 * It uses the API and not the `tla` command: on Windows the command of 0.0.20 cannot read any TypeScript file (see README.md).
 * Each case runs in its own process with a limit of 5 minutes. Exit 0: every case gave its expected result. Exit 1: one did not.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { constants, setPriority } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const HERE = fileURLToPath(new URL('.', import.meta.url));
const LIMIT_MS = 5 * 60_000;

/** kind real: the rules must hold. plant: a bug put in on purpose must be caught. gap: a limit of the real design, shown on purpose. */
export const CASES = [
  { name: 'lane-claim', file: 'lane-claim.tla.ts', kind: 'real', expect: 'success' },
  {
    name: 'lane-claim-lost-update', file: 'lane-claim.tla.ts', kind: 'plant', expect: 'oneWinnerPerClaim',
    set: ['const PLANT = "none" as', 'const PLANT = "read-then-write" as'],
  },
  {
    name: 'lane-claim-woken-holder', file: 'lane-claim.tla.ts', kind: 'gap', expect: 'onlyOneAwakeThinksItHolds',
    set: ['const KNOWN_GAP = false as', 'const KNOWN_GAP = true as'],
  },
  { name: 'run-lock', file: 'run-lock.tla.ts', kind: 'real', expect: 'success' },
  {
    name: 'run-lock-no-put-back', file: 'run-lock.tla.ts', kind: 'plant', expect: 'oneInsideTheGate',
    set: ['const PLANT = "none" as', 'const PLANT = "no-put-back" as'],
  },
  {
    name: 'run-lock-third-run', file: 'run-lock.tla.ts', kind: 'gap', expect: 'neverOverTheLimit',
    set: ['const THIRD_RUN = false as', 'const THIRD_RUN = true as'],
  },
];

/** The model text of a case. A switch line that is not there exactly once is an error: the plant would test nothing. */
export function modelText(c) {
  const text = readFileSync(join(HERE, c.file), 'utf8').replaceAll('\r\n', '\n');
  if (!c.set) return text;
  const parts = text.split(c.set[0]);
  if (parts.length !== 2) throw new Error(`${c.file}: the switch line was found ${parts.length - 1} times, not once: ${c.set[0]}`);
  return parts.join(c.set[1]);
}

/** Every exported function must be in the compiled model: a rule in the configuration, or an action in Next. The API drops one that it cannot use and says nothing. */
export function missingExports(text, config, code) {
  const names = [...text.matchAll(/^export const (\w+) = /gm)].map((m) => m[1]);
  const next = /^Next == ([\s\S]*?)^Spec == /m.exec(code)?.[1] ?? '';
  const used = new Set([...config.matchAll(/^(?:INVARIANT|PROPERTY) (\w+)$/gm), ...next.matchAll(/(?::|\\\/) (\w+)/g)].map((m) => m[1]));
  return names.filter((n) => !used.has(n));
}

async function runCase(c) {
  const { check, compile, formatValue } = await import('tla');
  const text = modelText(c);
  const began = Date.now();
  const spec = await compile({ source: text, fileName: `/${c.file}`, files: new Map() });
  const missing = missingExports(text, spec.config, spec.loadModule('ProgramCode') ?? '');
  if (missing.length) throw new Error(`${c.file}: the checker does not use ${missing.join(', ')}`);
  const r = await check(spec);
  const steps = (r.violation?.trace ?? r.failure?.trace ?? []).map((s, i) => ({
    step: i + 1,
    call: s.label ?? s.action ?? 'start',
    state: Object.fromEntries(Object.entries(s.state).map(([k, v]) => [k, formatValue(v)])),
  }));
  return {
    status: r.status, broken: r.violation?.name ?? null, failure: r.failure?.message ?? null,
    distinctStates: r.distinctStates, generatedStates: r.generatedStates, queuedStates: r.queuedStates, depth: r.depth,
    seconds: Number(((Date.now() - began) / 1000).toFixed(1)), rules: [...spec.config.matchAll(/^(INVARIANT|PROPERTY) \w+$/gm)].map((m) => m[0]), steps,
  };
}

/** A real case passes only when the search is complete: no state may be left in the queue. */
export function verdict(c, r) {
  if (c.expect === 'success') return r.status === 'success' && r.queuedStates === 0;
  return ['invariant-violation', 'property-violation'].includes(r.status) && r.broken === c.expect;
}

/** One block per step: the call, then only the values that this step changed. The first step shows all values. */
function traceText(r) {
  return r.steps.map((s, i) => {
    const changed = Object.entries(s.state).filter(([k, v]) => i === 0 || r.steps[i - 1].state[k] !== v);
    return [`${String(s.step).padStart(2)}. ${s.call.replace(/ line \d+.*$/, '')}`, ...changed.map(([k, v]) => `      ${k} = ${v}`)].join('\n');
  }).join('\n');
}

function runInChild(c) {
  const p = spawnSync(process.execPath, [SELF, '--child', c.name], { cwd: HERE, encoding: 'utf8', timeout: LIMIT_MS, windowsHide: true, maxBuffer: 64 * 2 ** 20 });
  if (p.error?.code === 'ETIMEDOUT') return { error: `stopped after ${LIMIT_MS / 60_000} minutes` };
  const line = (p.stdout ?? '').split('\n').find((l) => l.startsWith('RESULT '));
  return line ? JSON.parse(line.slice(7)) : { error: (p.stderr || p.stdout || `exit ${p.status}`).trim().slice(0, 2000) };
}

const valueOf = (flag) => { const i = process.argv.indexOf(flag); return i < 0 ? null : process.argv[i + 1]; };

async function main() {
  if (process.argv.includes('--help')) {
    console.log('usage: node check-models.mjs [--case <name>] [--out <folder>]');
    return 0;
  }
  const child = valueOf('--child');
  if (child) {
    setPriority(constants.priority.PRIORITY_LOW); // the machine is shared: a check never competes with a real run. The checker uses one worker.
    console.log(`RESULT ${JSON.stringify(await runCase(CASES.find((c) => c.name === child)))}`);
    return 0;
  }
  const only = valueOf('--case');
  const out = valueOf('--out') && resolve(valueOf('--out'));
  const cases = CASES.filter((c) => !only || c.name === only);
  if (!cases.length) throw new Error(`no case ${only} (known: ${CASES.map((c) => c.name).join(', ')})`);
  if (out) mkdirSync(out, { recursive: true });
  const rows = [];
  for (const c of cases) {
    const r = runInChild(c);
    const ok = !r.error && verdict(c, r);
    const got = r.error ? `ERROR ${r.error}` : `${r.status}${r.broken ? ` ${r.broken}` : ''}${r.failure ? ` ${r.failure}` : ''}`;
    const line = `${ok ? 'OK  ' : 'FAIL'} ${c.kind.padEnd(5)} ${c.name.padEnd(28)} expected ${c.expect}, got ${got}` + (r.error ? '' : ` | ${r.distinctStates} states, depth ${r.depth}, ${r.steps.length} steps in the trace, ${r.seconds} s`);
    console.log(line);
    const full = r.error ? line : `${line}\n\nRules:\n  ${r.rules.join('\n  ')}\n\n${r.steps.length ? `Trace:\n${traceText(r)}\n` : ''}`;
    if (only) console.log(`\n${full}`);
    if (out) writeFileSync(join(out, `${c.name}.txt`), full);
    const { steps, ...numbers } = r;
    rows.push({ name: c.name, kind: c.kind, expect: c.expect, ok, traceSteps: steps?.length ?? 0, ...numbers });
  }
  if (out) writeFileSync(join(out, 'summary.json'), `${JSON.stringify({ at: new Date().toISOString(), node: process.version, tla: JSON.parse(readFileSync(join(HERE, 'node_modules/tla/package.json'), 'utf8')).version, rows }, null, 1)}\n`);
  const bad = rows.filter((r) => !r.ok).length;
  console.log(`${rows.length - bad} of ${rows.length} cases gave the expected result`);
  return bad ? 1 : 0;
}

if (resolve(process.argv[1] ?? '') === resolve(SELF)) {
  main().then((code) => { process.exitCode = code; }, (e) => { console.error(e.stack ?? String(e)); process.exitCode = 1; });
}
