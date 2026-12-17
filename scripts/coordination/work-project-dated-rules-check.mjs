#!/usr/bin/env node
// Card si-project-map, counsel plan item 2: one rules file with a dated key (two non-overlapping ranges) must work in every reader.
// It runs work-project (the map), export-dash-data and tracker-page on the same temp file and requires exit 0 and one active project
// per lane. The dashboard export reads the live lane tables (read only) and writes only into a temp folder.
//   node scripts/coordination/work-project-dated-rules-check.mjs
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadProjectMap, workProjectOf } from './work-project.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'dated-rules-')).replace(/\\/g, '/');
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed += 1; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  -- ${detail}` : ''}`); };

const rules = { version: 1, projects: [
  { key: 'dated', name: 'Dated', idRe: '^zz-dated-', until: '2026-06-01T00:00:00-05:00' },
  { key: 'dated', name: 'Dated', idRe: '^zz-dated-', since: '2026-06-01T00:00:00-05:00' },
] };
const rulesFile = join(dir, 'rules.json');
writeFileSync(rulesFile, JSON.stringify(rules));
const registry = join(dir, 'registry.json');
writeFileSync(registry, JSON.stringify({ projects: [{ key: 'b', path: dir, programRules: 'rules.json' }] }));

const map = loadProjectMap({ registryPath: registry });
check('work-project: a lane before and after the change stamps the one key', ['2026-01-01T00:00:00-06:00', '2026-12-01T00:00:00-06:00']
  .every((at) => workProjectOf({ lane: { id: 'zz-dated-a' }, board: 'b', at }, map) === 'dated'));

const exportOut = join(dir, 'export');
mkdirSync(exportOut, { recursive: true });
const exp = spawnSync(process.execPath, [join(HERE, 'export-dash-data.mjs'), '--out', exportOut, '--rules', rulesFile], { encoding: 'utf8', env: { ...process.env, CLAUDE_CODE_SESSION_ID: '' } });
const projectsFile = join(exportOut, 'projects.json');
let rows = [];
try { rows = JSON.parse(readFileSync(projectsFile, 'utf8')).rows ?? []; } catch { /* reported below */ }
check('export-dash-data exits 0 and lists the dated key exactly once', exp.status === 0 && rows.filter((r) => r.key === 'dated').length === 1, `${exp.status} rows=${rows.length} ${exp.stderr.slice(0, 300)}`);

const lanes = join(dir, 'lanes.json');
writeFileSync(lanes, JSON.stringify([{ id: 'zz-dated-a', title: 'A dated lane', state: 'ready', track: null }]));
const page = spawnSync(process.execPath, [join(HERE, 'tracker-page.mjs'), '--out', join(dir, 'page.html'), '--rules', rulesFile, '--lanes-file', lanes, '--store', join(dir, 'no-store.json')],
  { encoding: 'utf8', env: { ...process.env, TRACKER_PAGE_TEST: '1' } });
check('tracker-page exits 0 on the same file', page.status === 0, `${page.status} ${page.stdout.slice(0, 300)} ${page.stderr.slice(0, 300)}`);

console.log(failed === 0 ? 'RESULT: PASS' : `RESULT: FAIL (${failed})`);
process.exit(failed === 0 ? 0 : 1);
