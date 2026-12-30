import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { register } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { DATASET_REL, EVAL_CONFIG_REL, GOLD_DIR_REL } from '../src/lib/listed-id-mask';
import { DS, GOLD_PR, GOLD_SHA } from './listed-id-fixtures';

/** What the specs of step 3 of card app-home-page share. NOT a spec file: the pure config matches by name. Every value here is made up. */

export const NOW = Date.parse('2026-12-24T22:54:00.000Z'); // 16:54 Central, a Thursday
export const MIN = 60_000;
export const HOUR = 60 * MIN;

/**
 * The files of the server load in plain Node: `server-only` exists only in a Next build, so it is an empty module here, and the parts of Next get the file
 * ending that Node asks for.
 */
const LOADER = `export const resolve = (name, context, next) => name === 'server-only'
  ? { url: 'data:text/javascript,', shortCircuit: true } : next(/^next\\/[a-z]+$/.test(name) ? name + '.js' : name, context);`;
let loaded = false;
export function withServerFiles(): void {
  if (!loaded) register(`data:text/javascript,${encodeURIComponent(LOADER)}`);
  loaded = true;
}

/** Runs with other environment values, and puts the old ones back. */
export async function withEnv<T>(names: Record<string, string>, run: () => Promise<T>): Promise<T> {
  const kept = Object.keys(names).map((name) => [name, process.env[name]] as const);
  Object.assign(process.env, names);
  try {
    return await run();
  } finally {
    for (const [name, value] of kept) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
}

/** An own folder for one test. It goes away after it. */
export async function withDir<T>(run: (dir: string) => T | Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'agentic-os-home-3-'));
  try {
    return await run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A made-up list of the listed ids, in the shape of the real files. */
const LISTED = { [`listed/${DATASET_REL}`]: DS, [`listed/${EVAL_CONFIG_REL}`]: {}, [`listed/${GOLD_DIR_REL}/rows.json`]: [{ target: { pr: GOLD_PR }, head: GOLD_SHA }] };

/**
 * Runs the real server code on files in an own folder. No database answers here, so the lanes and the sessions are not looked up.
 * `files`: a path such as "state/a.json" and its content.
 */
export function withServer<T>(files: Record<string, unknown>, run: () => Promise<T>): Promise<T> {
  withServerFiles();
  return withDir((dir) => {
    for (const name of ['state', 'names', 'dash', 'pages', 'taps']) mkdirSync(join(dir, name));
    for (const [name, value] of Object.entries({ ...LISTED, ...files })) {
      mkdirSync(dirname(join(dir, name)), { recursive: true });
      writeFileSync(join(dir, name), JSON.stringify(value));
    }
    return withEnv({
      AGENTIC_OS_DATABASE_URL: 'postgresql://nobody@127.0.0.1:1/none', AGENTIC_OS_STATE_DIR: join(dir, 'state'), AGENTIC_OS_IDENTITY_DIR: join(dir, 'names'),
      AGENTIC_OS_LANE_DASH_DIR: join(dir, 'dash'), AGENTIC_OS_PAGES_DIR: join(dir, 'pages'), AGENTIC_OS_DECISIONS_FILE: join(dir, 'taps', 'store.json'),
      // Empty: the log beside the store. A value of the shell must not lead a test to another log.
      AGENTIC_OS_TAP_LOG_FILE: '',
      AGENTIC_OS_LISTED_ID_ROOT: join(dir, 'listed'),
    }, run);
  });
}
