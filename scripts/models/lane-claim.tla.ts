/**
 * Model 1: lane claim plus lease reclaim, two sessions, one lane.
 *
 * It copies these parts of scripts/coordination/lane.mjs by hand (the checker does not read lane.mjs):
 *   reclaimableSql     free = no owner, or (lease ended AND owner quiet for 5 minutes)
 *   claimUpdate        one UPDATE: test free, set owner and lease, fence + 1
 *   renew, release     only the owner
 *
 * Time is not a number here. "The 90 minutes ended" and "5 minutes with no activity" are actions that may happen at any moment.
 * The claim is one step because one UPDATE locks the row in Postgres. The model takes that as given. It does not prove it.
 *
 * check-models.mjs changes the value of PLANT and KNOWN_GAP in a copy of this file. Keep both lines in this form.
 */
const PLANT = "none" as "none" | "read-then-write";
const KNOWN_GAP = false as boolean;

type Session = "a" | "b";
type Owner = "none" | Session;

const MAX_CLAIMS = 3;

/** lane.owner_session_id */
let owner: Owner = "none";
/** lane.lease_expires_at is later than now() */
let leaseLive = false;
/** lane.fence */
let fence = 0;
/** The last activity of the session is more than 5 minutes old. */
let quiet: { a: boolean; b: boolean } = { a: false, b: false };
/** The fence number in the "CLAIMED" answer that the session got last. 0: the session does not think that it holds the lane. */
let ticket: { a: number; b: number } = { a: 0, b: 0 };
/** Only the planted bug uses this: the fence that the session read while the lane was free. -1: no read is open. */
let seenFence: { a: number; b: number } = { a: -1, b: -1 };

const isFree = () => owner === "none" || (!leaseLive && quiet[owner]);

const take = (me: Session, newFence: number) => {
  owner = me;
  leaseLive = true;
  fence = newFence;
  ticket[me] = newFence;
};

/** The real claim: the test and the write are one step. */
export const claim = (me: Session) => {
  if (PLANT !== "none" || quiet[me] || fence >= MAX_CLAIMS || !isFree()) return;
  take(me, fence + 1);
};

/** Planted bug, step 1 of 2: SELECT the lane and see that it is free. */
export const plantedRead = (me: Session) => {
  if (PLANT !== "read-then-write" || quiet[me] || fence >= MAX_CLAIMS || !isFree()) return;
  seenFence[me] = fence;
};

/** Planted bug, step 2 of 2: UPDATE from the old read, with no second test. */
export const plantedWrite = (me: Session) => {
  if (PLANT !== "read-then-write" || quiet[me] || seenFence[me] < 0) return;
  take(me, seenFence[me] + 1);
  seenFence[me] = -1;
};

export const renew = (me: Session) => {
  if (quiet[me] || owner !== me) return;
  leaseLive = true;
};

export const release = (me: Session) => {
  if (quiet[me] || owner !== me) return;
  owner = "none";
  leaseLive = false;
  ticket[me] = 0;
};

export const leaseEnds = () => {
  leaseLive = false;
};

export const goesQuiet = (who: Session) => {
  quiet[who] = true;
};

export const wakes = (who: Session) => {
  quiet[who] = false;
};

/** Mutual exclusion: two sessions never get "CLAIMED" with the same fence number. */
export const oneWinnerPerClaim = () => ticket.a === 0 || ticket.a !== ticket.b;

/** The verbs of lane.mjs test the owner field. So the session that passes that test must hold the newest claim. */
export const ownerHasTheNewestClaim = () => owner === "none" || ticket[owner] === fence;

/*
 * A holder loses the lane in two ways only: it gave the lane back itself (that sets its own ticket to 0), or its lease had ended and it was quiet.
 */
/** @always */
export const aLiveHolderKeepsTheLane = (before: { owner: Owner; leaseLive: boolean; quiet: { a: boolean; b: boolean } }) =>
  before.owner === "none" || owner === before.owner || ticket[before.owner] === 0 || (!before.leaseLive && before.quiet[before.owner]);

/**
 * The known gap, off by default: a holder that was quiet, lost the lane and woke up still thinks that it holds the lane.
 * lane.mjs refuses its next verb on the lane. The model does not say if a hook stops its file edits before that.
 */
export const onlyOneAwakeThinksItHolds = () => !KNOWN_GAP || ticket.a === 0 || ticket.b === 0 || quiet.a || quiet.b;
