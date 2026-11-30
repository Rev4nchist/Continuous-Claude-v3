/**
 * Card settings-template-load-fail (seat word 2026-11-30 06:50 CST; Coord hooks).
 *
 * settings-template-validation.test.ts failed at load ("SyntaxError: Invalid or unexpected token", 0 tests) in the primary checkout in
 * all five window runs of 2026-11-29 and in every full-suite run there since, and passed in a worktree. Cause (proved by run,
 * .claudedocs/e2e-settings-template-load-fail/01..03): the test imports scripts/settings/render-settings.mjs, which imports
 * machine-profile.mjs. That file starts with a shebang line. The primary checkout holds it with CRLF line ends (a checkout from before
 * the eol=lf rule in .gitattributes; git status stays clean, 555 tracked files are in that state). Vitest loads a module that lies
 * outside its root through its own transform, and a shebang line that ends in CR breaks it. Node loads the same file natively without
 * a problem. Git shows no change, so no commit can repair that checkout. The test loads the script through Node instead.
 *
 * N1  a script module with a shebang and CRLF line ends loads through loadNativeModule         -> the helper uses the vite transform
 * N2  a script module with a shebang and LF line ends loads and its exports run                 -> the helper breaks the plain case
 * N3  the real render-settings.mjs and machine-profile.mjs, copied with CRLF line ends, render
 *     the real settings template                                                                  -> the fix does not cover the real failure
 * N4  settings-template-validation.test.ts loads the renderer through the helper and has no
 *     static import of it                                                                         -> the test goes back to the static import
 */
import { describe, expect, it } from 'vitest';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadNativeModule } from './native-module.js';

const repo = join(__dirname, '..', '..', '..', '..');
const toCrlf = (text: string): string => text.replace(/\r?\n/g, '\r\n');

describe('N: a script module with a shebang loads whatever its line ends', () => {
  it('N1: a shebang and CRLF line ends', () => {
    const dir = mkdtempSync(join(tmpdir(), 'native-n1-'));
    try {
      const file = join(dir, 'crlf.mjs');
      writeFileSync(file, toCrlf('#!/usr/bin/env node\nexport const x = 1;\nexport function f() { return 2; }\n'));
      const m = loadNativeModule<{ x: number; f: () => number }>(file);
      expect(m.x).toBe(1);
      expect(m.f()).toBe(2);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('N2: a shebang and LF line ends', () => {
    const dir = mkdtempSync(join(tmpdir(), 'native-n2-'));
    try {
      const file = join(dir, 'lf.mjs');
      writeFileSync(file, '#!/usr/bin/env node\nexport const x = 1;\nexport function f() { return 2; }\n');
      const m = loadNativeModule<{ x: number; f: () => number }>(file);
      expect(m.x).toBe(1);
      expect(m.f()).toBe(2);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  // Change that breaks it: loadNativeModule goes back to a static or dynamic import that vite transforms, or the real scripts gain an import that the copy below misses.
  it('N3: the real renderer and its machine-profile module, copied with CRLF line ends, render the real template', () => {
    const dir = mkdtempSync(join(tmpdir(), 'native-n3-'));
    try {
      for (const name of ['render-settings.mjs', 'machine-profile.mjs']) {
        copyFileSync(join(repo, 'scripts', 'settings', name), join(dir, name));
        writeFileSync(join(dir, name), toCrlf(readFileSync(join(dir, name), 'utf8')));
      }
      const { renderSettings } = loadNativeModule<{ renderSettings: (o: unknown) => { hooks?: unknown } }>(join(dir, 'render-settings.mjs'));
      const rendered = renderSettings({
        templateText: readFileSync(join(repo, '.claude', 'settings.json.template'), 'utf8'),
        vars: { CLAUDE_HOME: '/tmp/claude-home', OPC_DIR: '/tmp/opc', REPO_ROOT: '/tmp/repo', USER_HOME: '/tmp/user' },
        overlay: {},
      });
      expect(rendered.hooks).toBeTruthy();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  // Change that breaks it: the test imports render-settings.mjs with a static import again.
  it('N4: settings-template-validation.test.ts loads the renderer through the helper', () => {
    const src = readFileSync(join(__dirname, 'settings-template-validation.test.ts'), 'utf8');
    expect(src).toMatch(/from '\.\/native-module\.js'/);
    expect(src).toMatch(/loadNativeModule/);
    expect(src).not.toMatch(/^import\s[^;]*render-settings\.mjs/m);
  });
});
