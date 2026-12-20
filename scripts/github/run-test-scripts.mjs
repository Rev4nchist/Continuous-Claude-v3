/**
 * run-test-scripts -- `npm run test:scripts`: run every test named in scripts/github/test-scripts.list with node --test.
 *
 * Flags: --root <dir> reads the list and runs the tests under <dir> (default: this repo); --list-only prints the names and runs nothing.
 * The exit code is the one of node --test, so a failing test fails the run.
 * The child gets its own Temp folder (TEMP, TMP, TMPDIR), removed when it ends (card temp-run-owned). Under pre-pr it reuses the Temp of that run.
 */
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { REPO_ROOT, readTestList } from './test-scripts-list.mjs';
import { closeAfterChild, openRunTemp } from '../lib/run-temp.mjs';

const args = process.argv.slice(2);
const at = args.indexOf('--root');
const root = at >= 0 && args[at + 1] ? resolve(args[at + 1]) : REPO_ROOT;
let names;
try { names = readTestList(root).map((e) => e.path); } catch (err) { console.error(`run-test-scripts: ${err.message}`); process.exit(2); }
if (args.includes('--list-only')) { console.log(names.join('\n')); process.exit(0); }

const runTemp = openRunTemp({ label: 'test-scripts' });
if (runTemp.note) console.error(`run-test-scripts: ${runTemp.note}`);
const env = { ...process.env, ...runTemp.env };
// A caller that is itself under node --test sets NODE_TEST_CONTEXT, and a nested node --test then runs no file and exits 0.
delete env.NODE_TEST_CONTEXT;
const r = spawnSync(process.execPath, ['--test', ...names], { cwd: root, env, stdio: 'inherit' });
try { closeAfterChild(runTemp, r); } catch { /* a folder that stays is reported by the Temp report; it never changes the verdict */ }
if (r.error) { console.error(`run-test-scripts: ${r.error.message}`); process.exit(2); }
process.exit(r.status ?? 1);
