/**
 * finish-line-render -- the Finish Line page as one HTML fragment, from facts.json, the hand-kept criteria file and the page template.
 * Pure: no file, no clock, no network. The template (finish-line/template.html) holds the markup, the style and the page script with one
 * data marker. The criteria file (finish-line/criteria.json) holds the hand-kept research: areas, checks, route, decisions.
 * Facts overlay what the facts can prove: the as-of line (from the clock), the goal status and end lanes (from the lane export) and each
 * needed card's band and whether it exists (from the lane export). Everything else stays as written.
 */
export const MARKER = '@@DATA@@';

// The one matcher for the data element of the page: a script tag with a JSON type and id="data", the two attributes in either order.
// The loader and the post-build check both use it, so they cannot disagree about the template.
export function findDataBlock(html) {
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/g;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    if (/\bid="data"/.test(m[1]) && /\btype="application\/json"/.test(m[1])) return m;
  }
  return null;
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const zoneName = (ms, tz) => new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'short' }).formatToParts(ms).find((p) => p.type === 'timeZoneName')?.value ?? 'CT';

/** The as-of line of the page header, from the clock: weekday, date, time and the zone name of that day. Never from the criteria file. */
export function asofText(facts) {
  const a = facts && facts.asof;
  const m = a && /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(a.chicago || '');
  if (!m || !Number.isFinite(Date.parse(a.iso))) return 'Time not checked';
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const weekday = WEEKDAYS[new Date(Date.UTC(y, mo - 1, d)).getUTCDay()];
  return `${weekday} ${d} ${MONTHS[mo - 1]} ${y} · as of ${m[4]}:${m[5]} ${zoneName(Date.parse(a.iso), a.tz || 'America/Chicago')}`;
}

/**
 * The criteria with the facts laid over it. Returns { data, notChecked }: the goal names the lane export did not name.
 * Without finish facts nothing is laid over and every goal is not checked.
 */
export function applyFacts(criteria, facts) {
  const fin = facts && facts.finish;
  const goals = criteria.goals || [];
  if (!fin) return { data: criteria, notChecked: goals.map((g) => g.name) };
  const byName = new Map((fin.goals || []).map((g) => [g.name, g]));
  const notChecked = [];
  const newGoals = goals.map((g) => {
    const live = byName.get(g.name);
    if (!live) { notChecked.push(g.name); return g; }
    return { ...g, status: live.status, terminal: live.terminal };
  });
  const lanes = fin.lanes || {};
  const newAreas = (criteria.areas || []).map((a) => ({
    ...a,
    needed: (a.needed || []).map((n) => {
      const lane = Object.hasOwn(lanes, n.id) ? lanes[n.id] : null;
      return lane ? { ...n, exists: true, band: lane.band ?? null, done: lane.state === 'done' } : { ...n, exists: false, done: false };
    }),
  }));
  return { data: { ...criteria, goals: newGoals, areas: newAreas }, notChecked };
}

/** JSON for a script block: a "<" never ends the block, whatever the text holds. */
const forScript = (value) => JSON.stringify(value).replace(/</g, '\\u003c');

/** The page. `template` is the template text with the data marker; `criteria` is the parsed criteria file. */
export function renderFinish(facts, criteria, template) {
  const { data } = applyFacts(criteria, facts);
  return template.replace(MARKER, () => forScript({ ...data, asof: asofText(facts) }));
}
