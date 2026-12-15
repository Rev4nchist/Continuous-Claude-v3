// Shared by session detail and cards. Input is the sanitized state reader result.
import type { StateSnapshot, StatePlanStatus, StateBrief } from '@/server/sources/state-files';
import { scrubAndCut, STEP_TEXT_LIMIT } from './card-step-ask';

export type WorkSummary = {
  kind: 'blocked' | 'doing' | 'next';
  text: string;
  source: 'tasks' | 'brief';
};
export type PlanItem = { id: string; text: string; status: StatePlanStatus; kind: 'task' | 'plan' };
export type SessionPlan = { source: 'tasks' | 'brief' | 'none'; items: PlanItem[] };
type Proof = StateBrief['proofs'][number];
const statusByTask: Record<StateSnapshot['tasks'][number]['status'], StatePlanStatus> = {
  pending: 'todo',
  in_progress: 'doing',
  completed: 'done',
};

export function planOf(snapshot?: StateSnapshot): SessionPlan {
  if (snapshot?.tasks.length) {
    return {
      source: 'tasks',
      items: snapshot.tasks.map((t) => ({ id: t.id, text: t.subject, status: statusByTask[t.status], kind: 'task' })),
    };
  }
  const plan = snapshot?.brief?.plan;
  if (!plan?.length) return { source: 'none', items: [] };
  return { source: 'brief', items: plan.map((p) => ({ id: p.id, text: p.text, status: p.status, kind: 'plan' })) };
}

export function proofOf(item: PlanItem, proofs: readonly Proof[]) {
  return proofs.find((p) => p.kind === item.kind && p.id === item.id && p.subject === item.text) ?? null;
}
export function progressOf(plan: SessionPlan, proofs: readonly Proof[]) {
  const done = plan.items.filter((item) => item.status === 'done');
  return {
    planDone: done.length,
    planTotal: plan.items.length,
    unproven: done.filter((item) => !proofOf(item, proofs)).length,
  };
}
export function workOf({ source, items }: SessionPlan, chip: string | null): WorkSummary | null {
  if (source === 'none') return null;
  const step =
    chip === 'blocked'
      ? items.find((item) => item.status === 'blocked')
      : (items.find((item) => item.status === 'doing') ?? items.find((item) => item.status === 'todo'));
  if (!step || step.status === 'done') return null;
  // Scrub (sha, PR number, uuid, link) and then cut at a word: card fleet-floor-card-step-ask.
  const text = scrubAndCut(step.text, STEP_TEXT_LIMIT);
  if (!text) return null;
  return { kind: step.status === 'todo' ? 'next' : step.status, source, text };
}
