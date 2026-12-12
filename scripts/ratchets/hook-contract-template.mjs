#!/usr/bin/env node
/**
 * hook-contract-template.mjs: run hook-contract-guard.mjs against the registrations of the repo template (card guards-wire-ci).
 *
 * The guard reads ~/.claude/settings.json. A runner has none, and pre-pr must judge what the pull request changes, not this
 * machine. So the guard runs with a temp home that holds a copy of the template. CI and pre-pr call this one command.
 * Both HOME and USERPROFILE are set: os.homedir() reads USERPROFILE on Windows.
 *
 * Usage: node scripts/ratchets/hook-contract-template.mjs [--template <file>]
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const at = process.argv.indexOf('--template');
const template = at < 0 ? path.join(root, '.claude', 'settings.json.template') : path.resolve(process.argv[at + 1] ?? '');

const home = mkdtempSync(path.join(tmpdir(), 'hook-contract-home-'));
let code = 1;
try {
  mkdirSync(path.join(home, '.claude'));
  copyFileSync(template, path.join(home, '.claude', 'settings.json'));
  code = spawnSync(process.execPath, [path.join(root, 'scripts', 'hooks', 'hook-contract-guard.mjs')], { stdio: 'inherit', windowsHide: true, env: { ...process.env, HOME: home, USERPROFILE: home } }).status ?? 1;
} catch (e) {
  console.error(`hook-contract-template: not checked: ${e.message}`);
} finally {
  rmSync(home, { recursive: true, force: true });
}
process.exit(code);
