#!/usr/bin/env node
/**
 * land-combined-check.mjs - RED stub (card land-combined-check). It does what the land step does today: it checks nothing.
 * The real helper replaces this file in the fix commit.
 */
export function runCombinedCheck() {
  return { ok: true, code: 0, skipped: true, checksRun: 0, message: 'combined check: not implemented' };
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop())) {
  console.log(runCombinedCheck().message);
}
