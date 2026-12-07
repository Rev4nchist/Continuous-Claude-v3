/**
 * page-regions -- the check of the regions of the built Lane Progress page (card progress-regions-cut). No file, no clock, no git:
 * it reads the page text that build-page.mjs makes. A problem is one plain line that names the id, view or draw name at fault.
 *
 * The card cut these: the ask list (the asks live on Today), the held-now tiles, a holder on any lane row, and every view target
 * with no section behind it. It added the by-area table, which must keep its row for lanes the seat has not mapped.
 */
const ids = (text) => new Set([...text.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
const attr = (text, name) => [...text.matchAll(new RegExp(`\\b${name}="([^"]*)"`, 'g'))].map((m) => m[1]);

/** The view names a data-act button can open: "view" buttons use data-val; an "alert" button uses the part of data-val before "|". */
function viewTargets(text) {
  const out = [];
  for (const m of text.matchAll(/<[^>]*\bdata-act="(view|alert)"[^>]*>/g)) {
    const v = /\bdata-val="([^"]*)"/.exec(m[0])?.[1];
    if (v) out.push(v.split('|')[0]);
  }
  return out;
}

/** The draw names the page script handles: draw('name', ...) and dash.draw('name', ...). */
const handledDraws = (text) => new Set([...text.matchAll(/\bdraw\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1]));

/** The views the page has. Any other view target fails, with or without an element of that id. */
const VIEWS = new Set(['overview', 'goals', 'assignments']);
/** The draw names card progress-regions-cut removed. A handler left in the script does not bring one back. */
const CUT_DRAWS = new Set(['ask-days', 'gates', 'gp-lanes', 'gtw', 'held-tiles', 'ladder', 'needs-all', 'needs-rows', 'upg-phases', 'upg-road', 'upg-tracks', 'uv', 'wavenow', 'wvp-lanes', 'wvw']);

/** Returns the problems of the page text, as an array of strings. An empty array means the regions are clean. */
export function regionProblems(text) {
  const bad = [];
  const have = ids(text);
  for (const id of ['h-needs', 'h-held', 'h-move']) if (have.has(id)) bad.push(`a cut region is back: the heading id ${id}`);
  for (const t of [...new Set(viewTargets(text))]) if (!have.has(t)) bad.push(`the view target ${t} has no element with that id`);
  for (const list of attr(text, 'aria-controls')) for (const t of list.split(/\s+/).filter(Boolean)) if (!have.has(t)) bad.push(`aria-controls ${t} has no element with that id`);
  for (const t of new Set(viewTargets(text))) if (!VIEWS.has(t)) bad.push(`the view target ${t} is not a view of the page`);
  const handled = handledDraws(text);
  for (const n of new Set(attr(text, 'data-draw'))) {
    if (CUT_DRAWS.has(n)) bad.push(`a cut drawing is back: the draw name ${n}`);
    else if (!handled.has(n)) bad.push(`the draw name ${n} has no handler in the page script`);
  }
  if (/data-field="holder"|\br\.holder\b|'lanes',\s*'holder'/.test(text)) bad.push('a holder is drawn on a lane row: the card never shows a holder');
  if (!/\bdata-area-table\b/.test(text)) bad.push('the by-area table (data-area-table) is missing');
  // The row must sit inside the by-area table element: a row elsewhere on the page, or a mention in a script, is not the table's row.
  const table = /<table\b[^>]*\bdata-area-table\b[^>]*>[\s\S]*?<\/table>/.exec(text)?.[0] ?? '';
  if (!/\bdata-row="unmapped"/.test(table)) bad.push('the by-area table has no unmapped row inside it');
  return [...new Set(bad)];
}
