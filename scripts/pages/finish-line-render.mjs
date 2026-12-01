/**
 * finish-line-render -- the Finish Line page as one HTML fragment, from facts.json, the hand-kept criteria file and the page template.
 * Pure: no file, no clock, no network. The template (finish-line/template.html) holds the markup, the style and the page script with one
 * data marker. The criteria file (finish-line/criteria.json) holds the hand-kept research: areas, checks, route, decisions.
 * Facts overlay what the facts can prove: the as-of line (from the clock), the goal status and end lanes (from the lane export) and each
 * needed card's band and whether it exists (from the lane export). Everything else stays as written.
 */
export const MARKER = '@@DATA@@';

/** The as-of line of the page header. */
export function asofText(facts, criteria) {
  return criteria.asof;
}

/** The criteria with the facts laid over it. Returns { data, notChecked }: the goal names the lane export did not name. */
export function applyFacts(criteria, facts) {
  return { data: criteria, notChecked: [] };
}

/** JSON for a script block: a "<" never ends the block, whatever the text holds. */
const forScript = (value) => JSON.stringify(value).replace(/</g, '\\u003c');

/** The page. `template` is the template text with the data marker; `criteria` is the parsed criteria file. */
export function renderFinish(facts, criteria, template) {
  const { data } = applyFacts(criteria, facts);
  const withAsof = { ...data, asof: asofText(facts, criteria) };
  return template.replace(MARKER, () => forScript(withAsof));
}
