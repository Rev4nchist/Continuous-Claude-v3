'use client';

import { useState } from 'react';

import { cn } from '@/lib/utils';
import { groupByProject, groupByState, type WorkCard } from '@/lib/work-view';
import type { WorkView } from '@/server/queries/work';

/** Colour follows the lane state. The state also has words on the card, never colour alone. */
const STATE_TONE: Record<string, string> = {
  backlog: 'border-border text-muted-foreground',
  ready: 'border-border text-muted-foreground',
  active: 'border-doing/50 text-doing',
  blocked: 'border-bad/50 text-bad',
  review: 'border-warn/50 text-warn',
  done: 'border-done/50 text-done',
};

const GROUPS = [
  { id: 'project', label: 'By project' },
  { id: 'state', label: 'By state' },
] as const;
type GroupId = (typeof GROUPS)[number]['id'];

/** The middle dot, by code point: source files stay ASCII. */
const DOT = String.fromCharCode(0xb7);

/** A chip never repeats its group heading: by project the group names the project, by state the group names the state. */
function Card({ card, group }: { card: WorkCard; group: GroupId }) {
  return (
    <article data-testid="work-card" data-id={card.id} className="space-y-2 rounded-lg border border-border bg-card p-3 text-sm">
      <h3 data-testid="work-card-heading" className="font-medium leading-snug [overflow-wrap:anywhere]">{card.heading}</h3>
      <p
        data-testid="work-card-line"
        className={cn('text-xs leading-snug [overflow-wrap:anywhere]', card.hasPlainLine ? 'text-foreground' : 'text-muted-foreground')}
      >
        {card.line}
      </p>
      <div className="flex flex-wrap items-center gap-1.5 text-[0.6875rem]">
        {group === 'state' && (
          <span data-testid="work-card-project" className="rounded-[3px] border border-border px-1.5 py-0.5">{card.project.name}</span>
        )}
        {group === 'project' && (
          <span
            data-testid="work-card-state"
            className={cn('rounded-[3px] border px-1.5 py-0.5', STATE_TONE[card.state] ?? 'border-border text-muted-foreground')}
          >
            {card.stateWords}
          </span>
        )}
        <span data-testid="work-card-band" className="text-muted-foreground">{card.bandWords}</span>
      </div>
      {(card.holderWords !== null || card.waitsWords !== null) && (
        <p data-testid="work-card-extra" className="text-[0.6875rem] text-muted-foreground [overflow-wrap:anywhere]">
          {[card.holderWords, card.waitsWords].filter((x): x is string => x !== null).join(` ${DOT} `)}
        </p>
      )}
    </article>
  );
}

function Group({ name, count, attrs, cards, group }: { name: string; count: number; attrs: Record<string, string>; cards: WorkCard[]; group: GroupId }) {
  return (
    <section data-testid="work-group" {...attrs} className="space-y-2">
      <h2 className="flex items-baseline gap-2 text-xs font-medium tracking-tight">
        <span data-testid="work-group-name">{name}</span>
        <span data-testid="work-group-count" className="font-normal text-muted-foreground">{count}</span>
      </h2>
      <div className="space-y-2">
        {cards.length === 0 ? <p className="rounded-lg border border-dashed border-border p-3 text-xs text-muted-foreground">Nothing here</p> : cards.map((card) => <Card key={card.id} card={card} group={group} />)}
      </div>
    </section>
  );
}

/**
 * The read-only Work tab (card aos-tracker, step aos-tracker-a): lane cards that say in plain words what each lane is for, which project it
 * belongs to and where it stands. Pure props except the grouping choice. A card has no button, no link and no input: a click is no approval.
 * Two groupings of the same cards: by project (default) and by state. Columns wrap: a phone shows one column and has no sideways scroll.
 */
export function WorkBoard({ work }: { work: WorkView }) {
  const [group, setGroup] = useState<GroupId>('project');
  return (
    <section data-testid="work-view" className="space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-2">
        <span className="text-sm font-medium tracking-tight">{`Work ${DOT} ${work.board} ${DOT} ${work.total} lanes`}</span>
        <div role="group" aria-label="Group the cards" className="flex gap-1.5">
          {GROUPS.map((g) => (
            <button
              key={g.id}
              type="button"
              data-testid="work-group-toggle"
              data-group={g.id}
              aria-pressed={group === g.id}
              onClick={() => setGroup(g.id)}
              className={cn('rounded-md border px-2.5 py-1 text-xs', group === g.id ? 'border-doing/60 text-foreground' : 'border-border text-muted-foreground hover:text-foreground')}
            >
              {g.label}
            </button>
          ))}
        </div>
      </div>
      {work.rulesProblem !== null && (
        <p data-testid="work-rules-problem" role="status" className="text-xs text-warn">{`${work.rulesProblem} Every card reads "No project".`}</p>
      )}
      {work.status === 'ok' && work.truncated && (
        <p data-testid="work-cut" role="status" className="text-xs text-warn">
          Some open lanes are not shown: the read stops at 500 open lanes. The counts are the true counts.
        </p>
      )}
      {work.status === 'error' ? (
        <p data-testid="work-error" role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-sm [overflow-wrap:anywhere]">
          {`Lane registry unavailable: ${work.error ?? 'read failed'}`}
        </p>
      ) : (
        <div className="grid items-start gap-3 [grid-template-columns:repeat(auto-fit,minmax(min(260px,100%),1fr))]">
          {group === 'project'
            ? groupByProject(work.cards, { projects: work.projects }).map((g) => (
                <Group key={g.key ?? 'none'} name={g.name} count={g.cards.length} attrs={{ 'data-project': g.key ?? '' }} cards={g.cards} group={group} />
              ))
            : groupByState(work.cards).map((g) => (
                <Group key={g.state} name={g.words} count={g.cards.length} attrs={{ 'data-state': g.state }} cards={g.cards} group={group} />
              ))}
        </div>
      )}
    </section>
  );
}
