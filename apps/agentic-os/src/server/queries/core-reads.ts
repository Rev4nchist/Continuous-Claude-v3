import type { StateFiles } from '@/server/sources/state-files';

import type { CoreReads } from './mission-control';

/**
 * Which reads of one poll answered, as pure code (no database, no server imports), so a spec can pin it
 * (e2e/session-reads.spec.ts). mission-control.ts passes in its settled results.
 */
export function coreReads({
  activeRead,
  joined,
  heldLanes,
  lanes,
  files,
  fleetRead,
}: {
  activeRead: { ok: boolean };
  joined: { ok: true; value: { quietAsksRead: boolean } } | { ok: false };
  heldLanes: { ok: boolean };
  lanes: { ok: boolean };
  files: { ok: true; value: StateFiles } | { ok: false };
  fleetRead: { ok: boolean };
}): CoreReads {
  return {
    sessions: activeRead.ok && joined.ok,
    roster: activeRead.ok,
    heldLanes: heldLanes.ok,
    activeLanes: lanes.ok,
    quietAsks: joined.ok && joined.value.quietAsksRead,
    stateFiles: files.ok && !files.value.stats.dirUnreadable,
    fleetOverview: fleetRead.ok,
  };
}
