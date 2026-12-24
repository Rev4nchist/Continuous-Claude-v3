# Models of the coordination code (pilot)

A model is a small copy of a rule, written by hand. A model checker tries every order of steps and stops at the first broken rule.
It finds races that a unit test does not reach. This folder is a pilot: no gate, no online check and no hook runs it.

## Run it

```
cd scripts/models
npm ci --ignore-scripts
npm run check
```

`node check-models.mjs --case <name>` prints the full trace of one case. `--out <folder>` writes the results.
`node cross-check.mjs <folder>/summary.json` runs our own small search on the same model text and compares. It needs Node 22.13 or later and no package.
Each check is one process at idle priority with a limit of 5 minutes.

`node --test scripts/models/models.test.mjs`, in the root folder of the repo, tests both scripts with our own search. It needs no package and it takes seconds, not minutes.
A row fails when a model, a rule or the search changes. No gate runs it: it stands in the skip list of `scripts/github/gate-coverage.mjs`.

## The cases

| Case | Kind | Result |
|---|---|---|
| lane-claim | real | All rules hold: 136 states |
| lane-claim-lost-update | planted bug | Caught in 5 steps: two sessions read a free lane, then both write. Both get claim number 1 |
| lane-claim-woken-holder | known gap | A holder that was quiet, lost the lane and woke up still thinks that it holds the lane |
| run-lock | real | All rules hold with two runs: 631 states |
| run-lock-no-put-back | planted bug | Caught in 11 steps: a run moves the gate file of a live run and does not put it back |
| run-lock-third-run | known gap | With three runs, two live runs can get the last place. It needs a gate file of a crashed run and an exact order of 13 steps |

The comment above `breakDeadGate` in `run-lock.mjs` already names the window of the last case. The model adds what it costs: one run over the limit.

## What a pass does not say

- **The model is not the code.** Nobody tests that `lane.mjs` or `run-lock.mjs` still does what the model says. After a change there, read the model again.
- Only these sizes are checked: two sessions, one lane, three claims; two runs (three in the gap case), one place.
- Time is not a number. "The lease ended" may happen at any moment. A real 90 minutes or 5 minutes is not checked.
- The claim is one step because one `UPDATE` locks the row in Postgres. The model takes that as given.
- Not in the lane model: `adopt`, `done`, `park`, the seat override, dependencies, the `re-` pack rules, and messages. So the woken holder case does not know that the prompt hook lists the lane events of other sessions.
- Not in the run lock model: the 120 second age limit of the gate, wait records and their queue, `break`, memory and load, a failed process read.
- With two runs, the second read before the move and the look at the text before the remove change nothing. The model cannot say that they are needed.
- No liveness: no rule says that a run gets its place at last.

## The package

`tla` 0.0.20, exact pin. **Never use a range:** versions 1.0.x and 3.0.0 of the same name are another package from 2019.
On Windows its `tla` command stops with "Can't read <file>" for every TypeScript file: it compares a `C:/` name with a `C:\` name. The API works, so `check-models.mjs` uses the API.
The API does not say when it skips an exported function. `check-models.mjs` stops when a rule or an action is missing.

## Add a model

1. Write `<name>.tla.ts` with top-level `let` state, exported actions and exported rules. Give each action a guard, so that the state count stays small.
2. Put one switch line in it for a planted bug. Add a real case and a plant case to `CASES`.
3. Run both scripts. A real case with no plant case proves nothing.
4. Put the numbers of the package into `EXPECTED` in `models.test.mjs`. Add one line to `BREAKS` for each rule that no case breaks.
