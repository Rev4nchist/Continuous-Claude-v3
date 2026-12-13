import { expect, test } from '@playwright/test';
import { capture, chosen, endpointFor, projectRoster } from '../src/lib/keel-model';
import { planOf, progressOf, workOf } from '../src/server/queries/session-plan';
import { at, card, sample, sessionState, ready } from './keel-sample';
import { maskSnapshot } from '../src/lib/snapshot-mask';
import { TOKEN, countListed } from '../src/lib/listed-id-mask';
import { IDS, IDS_WITH_WORD, PR, SHA, KEY, WORD_ID } from './listed-id-fixtures';

test('the snapshot mask covers both work summary sources before the browser receives them', () => {
  // Card fleet-floor-card-step-ask: workOf now scrubs a sha, a PR number, a uuid and a link out of the step text itself, so a PR
  // number or a sha never reaches the mask through this field. The mask still covers a listed id of the word form, which the scrub
  // does not touch; this row keeps that proof. The scrub of the PR and sha forms is proved in card-step-ask.spec.ts (S5).
  const subject = ['Check', 'PR', PR, KEY, SHA, WORD_ID].join(' ');
  const state = sessionState();
  state.brief!.plan = [{ id: '1', text: subject, status: 'doing' }];
  for (const source of ['brief', 'tasks']) {
    if (source === 'tasks') state.tasks = [{ id: '1', subject, status: 'in_progress' }];
    const summary = workOf(planOf(state), 'working')!;
    expect(summary.source).toBe(source);
    expect(summary.text).not.toContain(SHA);
    expect(countListed(summary.text, IDS_WITH_WORD)).toBeGreaterThan(0);
    const snapshot = sample([card('8', { workSummary: summary })]);
    const result = maskSnapshot(snapshot, { ok: true, ids: IDS_WITH_WORD });
    const model = projectRoster(result.value, at);
    expect(result.masked).toBeGreaterThan(0);
    expect(model.builders[0].work.text).toContain(TOKEN);
    expect(countListed(model.builders[0].work.text, IDS)).toBe(0);
    expect(() => maskSnapshot(snapshot, { ok: true, ids: [] })).toThrow();
  }
});

test('explicit doing wins over a different goal, todo is only next', () => {
  const c = card('1', { goal: 'Ship a report', workSummary: { kind: 'doing', text: 'Check data', source: 'tasks' } });
  expect(projectRoster(sample([c]), at).builders[0].work).toEqual({ kind: 'Doing', text: 'Check data' });
  expect(projectRoster(sample([{ ...c, workSummary: null }]), at).builders[0].work.kind).toBe('Goal');
  expect(
    projectRoster(sample([{ ...c, workSummary: { kind: 'next', source: 'brief', text: 'Review' } }]), at).builders[0]
      .work.kind,
  ).toBe('Next');
});
test('tasks override brief, proof needs id, exact text and kind, completed work has no active step', () => {
  const input = sessionState();
  const brief = planOf(input);
  expect(workOf(brief, 'working')).toEqual({ kind: 'doing', text: 'Read source', source: 'brief' });
  expect(workOf(brief, 'blocked')?.text).toBe('Waiting for an index');
  input.tasks = [
    { id: 'a', subject: 'Task A', status: 'completed' },
    { id: 'b', subject: 'Task B', status: 'pending' },
  ];
  const plan = planOf(input);
  expect(plan.source).toBe('tasks');
  expect(workOf(plan, 'working')?.kind).toBe('next');
  expect(workOf(plan, 'blocked')).toBeNull();
  input.tasks[1].status = 'completed';
  expect(workOf(planOf(input), 'working')).toBeNull();
  for (const mismatch of [{ id: 'b' }, { subject: 'Task A ' }, { kind: 'plan' as const }]) {
    const proof = { id: 'a', subject: 'Task A', kind: 'task' as const, artifact: 'ok', ...mismatch };
    expect(progressOf(plan, [proof])).toEqual({ planDone: 1, planTotal: 2, unproven: 1 });
  }
  expect(progressOf(plan, [{ id: 'a', subject: 'Task A', kind: 'task', artifact: 'ok' }]).unproven).toBe(0);
  expect(workOf(planOf(undefined), 'working')).toBeNull();
});
test('track by full identity, one proven Seat, duplicate names and request overlap', () => {
  const a = card('1', { chip: 'blocked' }),
    b = card('2'),
    seat = card('3', { lanes: [{ id: 're-program', projectKey: 'continuous-claude' }] });
  const quiet = card('4');
  const data = sample([a, b, seat], [ready(a, 4), ready(quiet, 888, false), ready(seat, 120), ready(a, 2)]);
  const model = projectRoster(data, at);
  expect(model.builders).toHaveLength(2);
  expect(new Set(model.builders.map((r) => r.name)).size).toBe(2);
  expect(model.seat?.id).toBe(seat.id);
  expect(model.requests.map((r) => r.id)).toEqual([quiet.id, seat.id, a.id]);
  expect(model.builders[0]).toMatchObject({ blocked: true, signal: 'request', request: { count: 2 } });
  expect(model.requests[0].quiet).toBe(true);
  for (const projectKey of ['unrelated', undefined]) {
    expect(
      projectRoster(sample([a, b, card('3', { lanes: [{ id: 're-program', projectKey }] })]), at).seat,
    ).toBeUndefined();
  }
  expect(projectRoster(sample([{ ...seat, projectKey: null }]), at).seat?.id).toBe(seat.id);
  expect(projectRoster(sample([a, { ...b, lanes: seat.lanes }, seat]), at).builders).toHaveLength(3);
});
test('the feed alone defines eligibility, no requests from an idle or waiting chip', () => {
  const a = card('1', { chip: 'waiting-on-dave', askOpen: 8, ctxPct: 97, sessionName: null });
  const result = projectRoster(sample([a]), at);
  expect(result.requests).toEqual([]);
  expect(result.builders[0].signal).toBe('waiting');
  expect(result.builders[0].name).toContain(a.shortId);
});
test('old detail and unavailable answers cannot appear under a new selection', () => {
  const a = card('1'),
    b = card('2');
  const data = sample([a, b]);
  data.detail = { id: a.id } as NonNullable<typeof data.detail>;
  data.detailUnavailable = { id: a.id, reason: 'no state file' };
  expect(chosen(data, b.id)).toEqual({ detail: null, unavailable: null });
  expect(chosen(data, a.id).detail?.id).toEqual(a.id);
  expect(endpointFor(b.id)).toBe('/api/mission-control?session=' + b.id);
  expect(endpointFor('invalid')).toBe('/api/mission-control');
});
test('failed source inside 200 keeps original ages, no healthy roster means unavailable', () => {
  const a = card('1'),
    b = card('2');
  const ok = capture(null, sample([a, b]), at);
  const bad = sample([]);
  bad.sources.find((x) => x.id === 'active-sessions')!.status = 'error';
  const loss = capture(ok, bad, at + 30000);
  expect(loss.model.builders.map((row) => row.id)).toEqual([a.id, b.id]);
  expect(loss.rosterAt).toBe(at);
  expect(loss.model.builders[0].seen).toBe(at - 14000);
  expect(capture(null, bad, at).rosterAt).toBeNull();
  const partial = sample([{ ...a, goal: null, chip: null }]);
  partial.sources.find((s) => s.id === 'state-files')!.status = 'degraded';
  const incomplete = capture(loss, partial, at + 60000);
  expect(incomplete.stateAt).toBe(at);
  expect(incomplete.coverage.state).toBe(false);
  expect(incomplete.model.builders[0].work).toEqual(ok.model.builders[0].work);
  expect(incomplete.model.builders[0].seen).toBe(at + 46000);
  expect(capture(incomplete, sample([]), at + 65000).model.builders).toHaveLength(0);
});
test('a healthy roster requires one unique card per active identity, sorting is stable', () => {
  const a = card('1'),
    b = card('2');
  const s = sample([a, b]);
  const first = capture(null, s, at);
  expect(capture(first, sample([b, a]), at + 5000).model.builders.map((r) => r.id)).toEqual([a.id, b.id]);
  s.cards = [];
  expect(capture(first, s, at + 10000).rosterAt).toBe(at);
});
test('whitespace is normalized, the summary is bounded, complete detail remains intact', () => {
  const input = sessionState();
  const subject = 'Inspect    inputs\n' + 'X'.repeat(220);
  input.tasks = [{ id: '1', status: 'in_progress', subject }];
  const plan = planOf(input);
  const summary = workOf(plan, 'working')!;
  expect(summary.text).toMatch(/^Inspect inputs X/);
  expect(summary.text.length).toBeLessThanOrEqual(160);
  expect(plan.items[0].text).toBe(subject);
});
