/**
 * v2-rules -- the pure rules of build-v2-data.mjs that the five older defects lived in. No file, no clock, no git.
 * build-v2-data.mjs is a script with side effects (it reads the export and runs program.mjs), so a test cannot import it.
 */
const DAY_MS = 864e5;
const dayNo = (day) => Math.round(Date.parse(`${day}T00:00:00Z`) / DAY_MS);
const dayOf = (n) => new Date(n * DAY_MS).toISOString().slice(0, 10);
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The Chicago days of the pull requests landed on main. `mergeLines` are "<iso>\t<subject>" of first-parent merges.
 * With the fork owner unreadable the filter would drop every merge and print zero pull requests, a false fact:
 * the first-parent merges of main are the pull requests landed, so any owner counts then.
 */
export function prDaysOf(mergeLines, owner, chiDay) {
  const prRe = new RegExp(`^Merge pull request #\\d+ from ${owner ? `${escapeRe(owner)}/` : '[^/\\s]+/'}`);
  return mergeLines.map((x) => x.split('\t')).filter(([, s]) => prRe.test(s)).map(([t]) => chiDay(t));
}

/** The week windows, oldest first, `count` back from day number `to0`. A window that ends before the history start is left out. */
export function weekWindows(to0, hstartNo, count = 5) {
  const out = [];
  for (let w = count - 1; w >= 0; w--) {
    const to = to0 - w * 7;
    if (to < hstartNo) continue;
    out.push({ to, from: Math.max(to - 6, hstartNo) });
  }
  return out;
}

/**
 * The dependency counts of one gate. `deps` are lane ids (the closure); `laneById` has the lanes on the board.
 * A dependency with no lane on the board counts in the total: it is not done, so the gate must not read as nearer than it is.
 */
export function gateDeps(deps, laneById, stateOf) {
  const lanes = [...deps].map((d) => laneById.get(d)).filter(Boolean);
  return {
    total: new Set(deps).size,
    done: lanes.filter((d) => d.state === 'done').length,
    blocked: lanes.filter((d) => d.state === 'blocked').length,
    inwork: lanes.filter((d) => ['held', 'active'].includes(stateOf(d))).length,
  };
}

/** The goal key whose finish lanes name `finish`, as a whole id. `projects` rows carry `terminal_lanes`, a comma list. */
export function goalOfFinish(projects, finish) {
  const ids = (p) => String(p.terminal_lanes ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  return projects.find((p) => ids(p).includes(finish))?.key ?? '';
}

/** Idle days of a held lane: the shown value (one decimal) and the raw value the alert compares. A rounded value must not decide an alert. */
export function idleDays(lane, now) {
  if (!lane.held || !lane.last_work_at) return { shown: '', raw: null };
  const raw = (now - Date.parse(lane.last_work_at)) / DAY_MS;
  return { shown: Math.round(raw * 10) / 10, raw };
}

/**
 * The one clock and ref of a run. `facts` is the facts.json that collect-facts.mjs wrote: Today reads its `asof` too, so both pages print
 * the same minute. `ref` is the git ref the run reads history from; it goes into git arguments, so it must not read as an option.
 * Returns { asof: ISO, ms, day, ref }. Throws on facts with no usable asof or a bad ref (a run must stop, not fall back to its own clock).
 */
export function clockAndRef(facts, ref = 'fork/main') {
  const iso = facts?.asof?.iso;
  const ms = typeof iso === 'string' ? Date.parse(iso) : NaN;
  if (Number.isNaN(ms)) throw new Error('the facts file has no usable asof.iso: run collect-facts first');
  if (typeof ref !== 'string' || !/^[A-Za-z0-9._][A-Za-z0-9._/-]*$/.test(ref)) throw new Error(`the ref ${JSON.stringify(ref)} is not a plain git ref`);
  return { asof: new Date(ms).toISOString(), ms, day: facts.day?.date ?? '', ref };
}

/** The run name stamped in `updated.by` and in the csv record: the run and its day, not a role. */
export const runName = (clock) => `pages-update${clock.day ? ` ${clock.day}` : ''}`;

/** The stale limit of the datasets is the export's own value. A missing or bad value stops the run: a typed limit would hide a change. */
export function staleAfterHours(meta) {
  const h = meta?.stale_after_hours;
  if (typeof h !== 'number' || !Number.isFinite(h) || h <= 0) throw new Error('the export meta has no usable stale_after_hours');
  return h;
}

/**
 * The park of the review engine lives in docs/review-engine/map.md (Dave, 2026-12-05), as the section heading below. If it moves to a config
 * flag later, this constant and isParked change and nothing else. A missing, renamed or unreadable heading is NOT parked, so the alert shows.
 */
export const PARKED_HEADING = '## Parked to 2027';
export const isParked = (mapText) => typeof mapText === 'string' && mapText.split(/\r?\n/).some((l) => l.startsWith(PARKED_HEADING));

/** The go-idle alert: GO is set, nothing is active or in review, the cap is unused. It is off while the map is parked. */
export function goIdleAlert(program, parked) {
  if (parked) return false;
  const bs = program?.counts?.byState ?? {};
  return program?.go === true && (bs.active ?? 0) + (bs.review ?? 0) === 0 && (program?.cap?.used ?? 0) === 0;
}

export { dayNo, dayOf };
