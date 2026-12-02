/**
 * The Progress view of the cockpit (card agentic-os-progress-view). RED stub: it answers "not checked" for every input,
 * so each row of e2e/progress-view.spec.ts fails on an assertion, not on a missing module. The GREEN commit replaces it.
 */

export type ProgressLane = {
  id: string;
  title: string;
  state: string;
  band: string | null;
  held: boolean;
  holder: string | null;
};

export type ProgressProject = {
  key: string;
  name: string;
  goal: string | null;
  doneWhen: string | null;
  statusWord: string;
  terminal: { done: number; total: number } | null;
  lanes: { checked: boolean; items: ProgressLane[] };
};

export type ProgressView = {
  checked: boolean;
  asOf: string | null;
  projects: ProgressProject[];
  skipped: number;
  unmatched: number;
};

export function buildProgressView(_input: { projects: unknown; lanes: unknown; nowMs: number }): ProgressView {
  return { checked: false, asOf: null, projects: [], skipped: 0, unmatched: 0 };
}
