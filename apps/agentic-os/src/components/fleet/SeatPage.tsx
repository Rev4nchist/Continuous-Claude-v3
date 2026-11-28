import type { Stall } from '@/lib/stalls';
import { NOT_CHECKED, seatFacts, type SeatFact } from '@/lib/seat-words';
import type { SeatView } from '@/server/queries/readers';

import { cn } from '@/lib/utils';

/**
 * The Seat tab (card agentic-os-redesign, PR 2). Pure props: it fetches nothing and holds no state. The data is `snapshot.seat` and
 * `snapshot.stalls`, which every poll carries. The page only reads: there is no button, no compact action and no answer field. A click here
 * records nothing and is no approval.
 *
 * Five sections from the Seat page mock (.claudedocs/agentic-os-redesign/stage3-a/seat-page.html). A value that no card reads yet (context,
 * cost, the questions still to come) shows "[not checked]" in its own slot, so a later card turns the slot into a number without moving the page.
 * Each fact keeps its label next to its value, so a phone keeps every label. The words come from src/lib/seat-words.ts (pure, spec seat-words.spec.ts).
 */

const SECTION = 'rounded-md border bg-card';
const SECTION_HEAD = 'flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-b px-3 py-2 text-xs text-muted-foreground';
const DASHED = 'rounded-lg border border-dashed p-3 text-sm text-muted-foreground';

const LABELS: Record<string, string> = {
  'seat-week': 'Weekly limit used',
  'seat-reset': 'Weekly limit resets',
  'seat-ctx': 'Context',
  'seat-cost': 'Cost since start',
  'seat-compacts': 'Compacts in 24 h',
  'seat-last-compact': 'Last compact',
  'seat-breakpoint': 'Breakpoint saved',
  'seat-handoff-date': 'Newest handoff',
  'seat-handoff-outcome': 'Outcome',
};

function Section({ id, title, why, children }: { id: string; title: string; why: string; children: React.ReactNode }) {
  return (
    <section data-testid="seat-section" data-section={id} aria-labelledby={`h-${id}`} className={SECTION}>
      <header className={SECTION_HEAD}>
        <h2 id={`h-${id}`} className="text-foreground">
          {title}
        </h2>
        <span>{why}</span>
      </header>
      <div className="p-3">{children}</div>
    </section>
  );
}

function Fact({ fact }: { fact: SeatFact }) {
  return (
    <div
      data-id={fact.id}
      data-checked={fact.checked ? 'true' : 'false'}
      className="min-w-0 rounded-md border bg-background px-3 py-2"
    >
      <span className="block text-xs text-muted-foreground">{LABELS[fact.id]}</span>
      <span className={cn('block break-words text-sm', !fact.checked && 'text-muted-foreground')}>{fact.value}</span>
      {fact.hint !== null && <span className="block break-words text-xs text-muted-foreground">{fact.hint}</span>}
    </div>
  );
}

function Facts({ facts }: { facts: SeatFact[] }) {
  return <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">{facts.map((fact) => <Fact key={fact.id} fact={fact} />)}</div>;
}

function Feed({ seat }: { seat: SeatView }) {
  if (!seat.ok || seat.inbox === null) return <p className={DASHED}>Messages to the seat: {NOT_CHECKED}</p>;
  const { inbox } = seat;
  return (
    <div className="space-y-2">
      <p data-testid="seat-unread" className="text-sm">
        {inbox.unread === null ? `Unread: ${NOT_CHECKED}` : `${inbox.unread} unread`}
      </p>
      {inbox.rows.length === 0 ? (
        <p className={DASHED}>No messages are directed to the seat.</p>
      ) : (
        <ul className="space-y-1.5">
          {inbox.rows.map((row) => (
            <li
              key={row.id}
              data-testid="seat-inbox-row"
              data-unread={String(row.unread)}
              className="flex min-w-0 items-baseline gap-2 rounded-md border bg-background px-3 py-2 text-sm"
            >
              <span aria-hidden="true">{row.unread === true ? '●' : '○'}</span>
              <span className="min-w-0 break-words">{row.sentence}</span>
              {row.unread === true && <span className="ml-auto shrink-0 text-xs text-muted-foreground">New</span>}
            </li>
          ))}
        </ul>
      )}
      {inbox.more && <p className="text-xs text-muted-foreground">Older messages are not shown: the feed holds the newest 20.</p>}
    </div>
  );
}

export function SeatPage({ seat, stalls, nowMs }: { seat: SeatView; stalls: Stall[]; nowMs: number }) {
  const facts = seatFacts(seat, nowMs);
  const pick = (ids: string[]) => facts.filter((fact) => ids.includes(fact.id));
  const waits = stalls.filter((stall) => stall.kind === 'waits-on-seat');
  return (
    <div data-testid="seat-view" className="flex min-w-0 flex-col gap-3.5">
      <Section id="seat-state" title="Seat now" why="Weekly limit, context and cost.">
        <Facts facts={pick(['seat-week', 'seat-reset', 'seat-ctx', 'seat-cost'])} />
      </Section>
      <Section id="seat-waits" title="Waits on the seat" why="The Stalls list, filtered to this kind.">
        {waits.length === 0 ? (
          <p className={DASHED}>Nothing is found that waits on the seat.</p>
        ) : (
          <ul className="space-y-1.5">
            {waits.map((stall) => (
              <li key={`${stall.kind}-${stall.subject}`} data-testid="seat-wait-row" className="break-words rounded-md border bg-background px-3 py-2 text-sm">
                {stall.sentence}
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section id="seat-answer" title="What you must answer" why="Open dialog questions and answers still to come.">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <div className="rounded-md border bg-background px-3 py-2">
            <span className="block text-xs text-muted-foreground">Open dialog questions</span>
            <span className="block text-sm text-muted-foreground">{NOT_CHECKED}</span>
          </div>
          <div className="rounded-md border bg-background px-3 py-2">
            <span className="block text-xs text-muted-foreground">Your answer still to come</span>
            <span className="block text-sm text-muted-foreground">{NOT_CHECKED}</span>
          </div>
        </div>
      </Section>
      <Section id="seat-feed" title="What reached the seat" why="Fixed sentences from kind, sender and age. No message text.">
        <Feed seat={seat} />
      </Section>
      <Section id="seat-ctx" title="Context, compacts and handoff" why="Read only. The page has no compact button.">
        <Facts facts={pick(['seat-compacts', 'seat-last-compact', 'seat-breakpoint', 'seat-handoff-date', 'seat-handoff-outcome'])} />
      </Section>
    </div>
  );
}
