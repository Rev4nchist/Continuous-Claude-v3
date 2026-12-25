// Process-tree helpers shared by the review tools (pre-pr, cr-early, cursor-review, open-prs, the eval seed).
// Windows gives old pid numbers again, so a parent number alone does not prove a child: every rule here also reads the start time
// (card killtree-start-time). When a start time cannot be read, the process is left alone. One exception: a killTree call with no
// `born` takes a live root by its number. Every caller in these tools passes `born`.
import { spawnSync } from 'node:child_process';

/** The clock of Date.now() and the start time of the process table are not read at the same instant. */
const SLACK_MS = 100;
/** The kernel stamps a start time at a clock tick of up to 16 ms: how far before the spawn a child of a gone root may seem to start. */
const TICK_MS = 20;

/** Node has seen this child end. Its number can belong to another process from then on. */
const hasExited = (child) => (child.exitCode ?? child.signalCode ?? null) !== null;

/**
 * Map of pid to { parent, started } from CIM through powershell (Windows only). started is Unix ms, or null when it cannot be read.
 * With `pids`, only those rows. A failed read gives an empty map, so nothing is stopped.
 */
export function processTable(pids) {
  const filter = pids ? `-Filter '${pids.map((p) => `ProcessId=${Number(p)}`).join(' OR ')}' ` : '';
  const started = `$(if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { 0 })`;
  const query = `Get-CimInstance Win32_Process ${filter}| ForEach-Object { '{0} {1} {2}' -f $_.ProcessId, $_.ParentProcessId, ${started} }`;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', query], { encoding: 'utf8', windowsHide: true, timeout: 30_000 });
  const rows = new Map();
  if (r.error || r.status !== 0) {
    process.stderr.write('killTree: the process table could not be read; a process tree may still run\n');
    return rows;
  }
  for (const line of (r.stdout ?? '').split(/\r?\n/)) {
    const [pid, parent, at] = line.trim().split(' ').map(Number);
    if (Number.isInteger(pid) && Number.isInteger(parent) && pid > 0) rows.set(pid, { parent, started: at > 0 ? at : null });
  }
  return rows;
}

/** This process and its ancestors. A parent that is younger than its child is a reused number, so the climb ends there. */
function protectedPids(rows, self) {
  const safe = new Set([0, 4]);
  let pid = self;
  while (pid > 0 && !safe.has(pid)) {
    safe.add(pid);
    const row = rows.get(pid);
    const parent = row && rows.get(row.parent);
    if (!row || (parent && parent.started > row.started && row.started !== null)) break;
    pid = row.parent;
  }
  return safe;
}

/** The pids to stop, children first. born is [before the spawn, after the spawn, exit seen (optional)] of the root, or null. */
function planTree(rows, pid, born, self) {
  const safe = protectedPids(rows, self);
  const root = rows.get(pid);
  if (safe.has(pid) || (root && root.started === null)) return [];
  // After its exit was seen the number is free, so a process that started later is not ours. No slack on that bound.
  const exitSeen = born?.[2] ?? Infinity;
  const ours = Boolean(root) && (!born || (root.started >= born[0] - SLACK_MS && root.started <= born[1] + SLACK_MS && root.started < exitSeen));
  if (!ours && !born) return [];
  const kids = new Map();
  for (const [id, { parent }] of rows) kids.set(parent, [...(kids.get(parent) ?? []), id]);
  const seen = new Set([pid]);
  const plan = [];
  // A child counts only when it started in [from, to). For a gone or reused root: since our spawn, before our exit was seen
  // (the number is free from then on) and before the new owner.
  const walk = (p, from, to) => {
    for (const c of kids.get(p) ?? []) {
      const { started } = rows.get(c);
      if (seen.has(c) || safe.has(c) || started === null || started < from || started >= to) continue;
      seen.add(c);
      walk(c, started, Infinity);
      plan.push(c);
    }
  };
  if (ours) walk(pid, root.started, Infinity);
  else walk(pid, born[0] - TICK_MS, Math.min(root?.started ?? Infinity, exitSeen));
  if (ours) plan.push(pid);
  return plan;
}

/**
 * Stops a process and everything it started, children first. The tree-kill switch of the Windows task killer is forbidden on
 * this machine, so Windows walks the process table. `born` is [Date.now() before the spawn, Date.now() after it, and once seen,
 * the time of the exit] (recordBorn): with it, the walk also works when the root already ended, and a new owner of its number is left alone. Without it, a gone root stops
 * nothing. The planned rows are read a second time right before the stops. POSIX kills the process group (the child is spawned
 * detached, so it leads one). A pid that is already gone is ignored.
 */
export function killTree(pid, { born = null, platform = process.platform, table = processTable, self = process.pid, kill = (p) => process.kill(p, 'SIGKILL'), exited = born?.[2] !== undefined } = {}) {
  const stop = (p) => { try { kill(p); } catch { /* already gone */ } };
  if (!Number.isInteger(pid) || pid <= 0) return; // -0 is the group of this process
  if (platform !== 'win32') {
    try { kill(-pid); } catch { if (!exited) stop(pid); }
    return;
  }
  const rows = table();
  const plan = planTree(rows, pid, born, self);
  if (!plan.length) return;
  const now = table(plan);
  for (const p of plan) if (now.get(p)?.started === rows.get(p).started) stop(p);
}

/**
 * Stops one child. On Windows by its handle: after the child ended its number can belong to a stranger, and the handle call
 * then does nothing. On POSIX the process group, or the single pid when there is no group.
 */
export function stopByHandle(child, { platform = process.platform, kill = (p) => process.kill(p, 'SIGKILL') } = {}) {
  if (platform === 'win32') {
    try { child.kill('SIGKILL'); } catch { /* already gone */ }
    return;
  }
  try { kill(-child.pid); } catch {
    if (hasExited(child)) return;
    try { kill(child.pid); } catch { /* already gone */ }
  }
}

/**
 * Records on a child handle when it was spawned (`from` is Date.now() before the spawn) and, later, when its exit was seen.
 * Call it right after the spawn. Returns the array, which the exit adds to.
 */
export function recordBorn(child, from) {
  const born = [from, Date.now()];
  child.born = born;
  child.once?.('exit', () => { born[2] = Date.now(); });
  return born;
}

/** killTree for a child handle whose spawn site recorded `born` on it. */
export function killChild(child, opts) {
  killTree(child.pid, { born: child.born, exited: hasExited(child), ...opts });
}
