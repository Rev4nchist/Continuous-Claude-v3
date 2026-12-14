/**
 * What the parser did for one call, as text for a failure message (card hooks-flaky-files). A row that depends on the parse fails with a
 * bare verdict when the parse ended late, threw or returned errors: the message must say which, so the cause can be proven from one run.
 */
import type { Deps } from '../../decision-gate.js';

export const parserState = (d: Deps): string => JSON.stringify({
  parsed: d.parsed !== undefined,
  late: d.parseLate !== undefined, // the parse ended late or threw
  bash: d.parsed?.byDialect.bash?.errors.map((e) => e.msg),
  pwsh: d.parsed?.byDialect.pwsh?.errors.map((e) => e.msg),
});
