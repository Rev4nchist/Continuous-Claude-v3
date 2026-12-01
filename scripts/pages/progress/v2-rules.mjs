/**
 * v2-rules -- the pure rules of build-v2-data.mjs that the five older defects live in. No file, no clock, no git.
 * build-v2-data.mjs is a script with side effects (it reads the export and runs program.mjs), so a test cannot import it.
 */
const DAY_MS = 864e5;
const dayNo = (day) => Math.round(Date.parse(`${day}T00:00:00Z`) / DAY_MS);
const dayOf = (n) => new Date(n * DAY_MS).toISOString().slice(0, 10);
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The Chicago days of the pull requests landed on main. `mergeLines` are "<iso>\t<subject>" of first-parent merges. */
export function prDaysOf(mergeLines, owner, chiDay) {
  const prRe = new RegExp(`^Merge pull request #\\d+ from ${escapeRe(owner)}/`);
  return owner ? mergeLines.map((x) => x.split('\t')).filter(([, s]) => prRe.test(s)).map(([t]) => chiDay(t)) : [];
}

/** The week windows, oldest first, `count` back from day number `to0`. A window ends on its `to` day. */
export function weekWindows(to0, hstartNo, count = 5) {
  const out = [];
  for (let w = count - 1; w >= 0; w--) {
    const to = to0 - w * 7;
    out.push({ to, from: Math.max(to - 6, hstartNo) });
  }
  return out;
}

/** The dependency counts of one gate. `deps` are lane ids (the closure); `laneById` has the lanes on the board. */
export function gateDeps(deps, laneById, stateOf) {
  const lanes = [...deps].map((d) => laneById.get(d)).filter(Boolean);
  return {
    total: lanes.length,
    done: lanes.filter((d) => d.state === 'done').length,
    blocked: lanes.filter((d) => d.state === 'blocked').length,
    inwork: lanes.filter((d) => ['held', 'active'].includes(stateOf(d))).length,
  };
}

/** The goal key whose finish lanes name `finish`. `projects` rows carry `terminal_lanes`, a comma list. */
export function goalOfFinish(projects, finish) {
  return projects.find((p) => String(p.terminal_lanes).includes(finish))?.key ?? '';
}

/** Idle days of a held lane: the shown value (one decimal) and the raw value the alert compares. */
export function idleDays(lane, now) {
  if (!lane.held || !lane.last_work_at) return { shown: '', raw: null };
  const raw = (now - Date.parse(lane.last_work_at)) / DAY_MS;
  const shown = Math.round(raw * 10) / 10;
  return { shown, raw: shown };
}

export { dayNo, dayOf };
