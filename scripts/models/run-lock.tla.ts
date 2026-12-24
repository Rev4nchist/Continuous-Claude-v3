/**
 * Model 2: the run lock. Runs that ask for one place through the gate file.
 *
 * It copies these parts of scripts/coordination/run-lock.mjs by hand (the checker does not read run-lock.mjs):
 *   withGate        create gate.lock only when it is not there; at the end read it, and remove it only when it still holds our text
 *   breakDeadGate   read the text, judge the holder dead, read again, move the file aside, compare, put it back when it was another text
 *   askInGate       count the live runs, then write our lock file. A dead run does not count
 *   releaseSync     remove our lock file, with no gate
 *
 * Each file step is one action, so any other run may act between two of them. A run may crash at any moment.
 * The limit here is 1 place (the code has 4): the rule is the same and the search stays small.
 * The model starts with a gate file that a crashed run left behind.
 *
 * check-models.mjs changes the value of PLANT and THIRD_RUN in a copy of this file. Keep both lines in this form.
 */
const PLANT = "none" as "none" | "no-put-back";
const THIRD_RUN = false as boolean;

const LIMIT = 1;

type Run = "p1" | "p2" | "p3";
/** Whose text is in the gate file. "old": a run that crashed before the model starts. */
type Text = "free" | "old" | Run;
type Step = "idle" | "judged" | "readAgain" | "moved" | "inside" | "granted" | "leaving" | "removing";

let gate: Text = "old";
let step: { p1: Step; p2: Step; p3: Step } = { p1: "idle", p2: "idle", p3: "idle" };
/** The text that this run judged dead. */
let judged: { p1: Text; p2: Text; p3: Text } = { p1: "free", p2: "free", p3: "free" };
/** The text that this run moved aside. */
let moved: { p1: Text; p2: Text; p3: Text } = { p1: "free", p2: "free", p3: "free" };
/** The run has a lock file in phase test. */
let hasLock: { p1: boolean; p2: boolean; p3: boolean } = { p1: false, p2: false, p3: false };
let alive: { p1: boolean; p2: boolean; p3: boolean } = { p1: true, p2: true, p3: true };

const isAt = (run: Run, at: Step) => alive[run] && step[run] === at && (run !== "p3" || THIRD_RUN);
const asks = (run: Run) => isAt(run, "idle") && !hasLock[run];
const isDead = (text: Text) => text === "old" || (text !== "free" && !alive[text]);
const holdsPlace = (run: Run) => (alive[run] && hasLock[run] ? 1 : 0);
const isInside = (run: Run) => (alive[run] && (step[run] === "inside" || step[run] === "granted") ? 1 : 0);
const placesTaken = () => holdsPlace("p1") + holdsPlace("p2") + holdsPlace("p3");

const backToIdle = (run: Run) => {
  step[run] = "idle";
  judged[run] = "free";
  moved[run] = "free";
};

/** withGate: writeFileSync(gate, body, { flag: 'wx' }) */
export const takeGate = (run: Run) => {
  if (!asks(run) || gate !== "free") return;
  gate = run;
  step[run] = "inside";
};

/** breakDeadGate: read the text and judge its holder. The process read is slow, so much can happen after it. */
export const judgeDead = (run: Run) => {
  if (!asks(run) || !isDead(gate)) return;
  judged[run] = gate;
  step[run] = "judged";
};

/** breakDeadGate: read the gate again right before the move, and stop when it changed. */
export const readAgain = (run: Run) => {
  if (!isAt(run, "judged")) return;
  if (gate === judged[run]) step[run] = "readAgain";
  else backToIdle(run);
};

/** breakDeadGate: renameSync(gate, aside). It moves whatever file has the name now. */
export const moveAside = (run: Run) => {
  if (!isAt(run, "readAgain")) return;
  if (gate === "free") return backToIdle(run);
  moved[run] = gate;
  gate = "free";
  step[run] = "moved";
};

/** breakDeadGate: compare. Another text is the gate of a live run: linkSync puts it back, unless the name is taken again. */
export const compareAndPutBack = (run: Run) => {
  if (!isAt(run, "moved")) return;
  if (PLANT !== "no-put-back" && moved[run] !== judged[run] && gate === "free") gate = moved[run];
  backToIdle(run);
};

/** askInGate: count the places that are taken and decide. */
export const decide = (run: Run) => {
  if (!isAt(run, "inside")) return;
  step[run] = placesTaken() < LIMIT ? "granted" : "leaving";
};

/** askInGate: writeLock */
export const writeLock = (run: Run) => {
  if (!isAt(run, "granted")) return;
  hasLock[run] = true;
  step[run] = "leaving";
};

/** withGate, finally: does the gate still hold our text? */
export const readOwnGate = (run: Run) => {
  if (!isAt(run, "leaving")) return;
  if (gate === run) step[run] = "removing";
  else backToIdle(run);
};

/** withGate, finally: rmFile(gate). It removes whatever file has the name now. */
export const removeGate = (run: Run) => {
  if (!isAt(run, "removing")) return;
  gate = "free";
  backToIdle(run);
};

/** The run ends and frees its place (releaseSync). It may ask again later. */
export const finish = (run: Run) => {
  if (!isAt(run, "idle") || !hasLock[run]) return;
  hasLock[run] = false;
};

export const crash = (run: Run) => {
  if (!alive[run] || (run === "p3" && !THIRD_RUN)) return;
  alive[run] = false;
};

/** Mutual exclusion of the read-decide-write part. Off in the case with a third run: there the known window breaks it, and the next rule says what that costs. */
export const oneInsideTheGate = () => THIRD_RUN || isInside("p1") + isInside("p2") + isInside("p3") <= 1;

/** The reason for the lock: never more live runs than places. */
export const neverOverTheLimit = () => placesTaken() <= LIMIT;
