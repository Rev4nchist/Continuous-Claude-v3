/**
 * Loads a script module (an ES module outside the hooks folder, such as scripts/settings/render-settings.mjs) through Node, not through
 * Vitest's transform. A test that imports such a module with `import` gets "SyntaxError: Invalid or unexpected token" when its shebang line
 * ends in CR, because a checkout from before the eol=lf rule in .gitattributes holds the file with CRLF (card settings-template-load-fail;
 * native-module.test.ts has the proof). Node loads the same file without a problem. Needs Node 22.12 or newer (require of an ES module).
 */
import { createRequire } from 'node:module';

const nativeRequire = createRequire(import.meta.url);

/** The exports of the ES module at `file` (an absolute path), loaded by Node. A module with top-level await cannot be loaded this way. */
export function loadNativeModule<T = Record<string, unknown>>(file: string): T {
  return nativeRequire(file) as T;
}
