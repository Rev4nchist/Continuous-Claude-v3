import type { DayReaders as DayReadersData } from '@/lib/day-readers';

/**
 * The three day readers of the home, below Waiting for you (card agentic-os-day-readers): today's lands, the session table and the Stuck
 * line. A pure function of its props, server-renderable. It only reads: a row has no button, and a click here is no approval.
 *
 * A reader whose source was not read says "not checked": it never shows an empty list, which would read as "nothing happened".
 * The Stuck line shows only while something is stuck, as the Today page does; when it was not checked it says so.
 * Rows are lists, not tables, so a long title wraps at 390 px and the page never scrolls sideways.
 */

// Card agentic-os-polish-1, fault 4: each unchecked reader says "not checked"; the cause is said once, in the box (see DayReaders below).
const NOT_CHECKED = <p className="px-3 py-2 text-sm text-muted-foreground">not checked</p>;

function Heading({ title, count }: { title: string; count?: number }) {
  return (
    <h3 className="flex items-baseline gap-2 border-b bg-muted/30 px-3 py-1.5 text-xs text-muted-foreground">
      <span>{title}</span>
      {count !== undefined && <span className="tabular-nums text-foreground">{count}</span>}
    </h3>
  );
}

export function DayReaders({ day }: { day: DayReadersData }) {
  const { lands, sessions, stuck } = day;
  return (
    <section data-testid="day-readers" className="min-w-0 rounded-md border bg-card">
      <header className="border-b px-3 py-2 text-xs">
        <h2 className="text-foreground">The day</h2>
        {(!lands.checked || !sessions.checked || !stuck.checked) && (
          <p data-testid="day-unchecked-cause" className="mt-0.5 text-muted-foreground">
            not checked: the source could not be read
          </p>
        )}
      </header>
      <div className="divide-y">
        {stuck.visible && (
          <section data-testid="day-stuck" className="min-w-0 bg-[var(--warn-bg,transparent)]">
            <Heading title="Stuck" />
            {!stuck.checked ? (
              NOT_CHECKED
            ) : (
              <p className="px-3 py-2 text-sm [overflow-wrap:anywhere]">{stuck.items.map((i) => i.text).join('; ')}.</p>
            )}
          </section>
        )}

        <section data-testid="day-lands" className="min-w-0">
          <Heading title="Lands" count={lands.checked ? lands.items.length : undefined} />
          {!lands.checked ? (
            NOT_CHECKED
          ) : lands.items.length === 0 ? (
            <p className="px-3 py-2 text-sm text-muted-foreground">no lands on this day</p>
          ) : (
            <ol>
              {lands.items.map((l) => (
                <li
                  key={l.sha}
                  data-testid="day-land"
                  className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 border-t px-3 py-2 text-sm first:border-t-0"
                >
                  <span className="shrink-0 tabular-nums text-xs text-muted-foreground">{l.mergedAt}</span>
                  <span className="shrink-0 tabular-nums">{l.pr === null ? '' : l.pr}</span>
                  <span className="min-w-0 [overflow-wrap:anywhere]">{l.lanes.join(', ')}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">{l.ci}</span>
                  <code className="shrink-0 font-mono text-xs text-muted-foreground">{l.sha}</code>
                </li>
              ))}
            </ol>
          )}
        </section>

        <section data-testid="day-sessions" className="min-w-0">
          <Heading title="Sessions" count={sessions.checked ? sessions.items.length : undefined} />
          {!sessions.checked ? (
            NOT_CHECKED
          ) : sessions.items.length === 0 ? (
            <p className="px-3 py-2 text-sm text-muted-foreground">no lane is held</p>
          ) : (
            <ol>
              {sessions.items.map((s) => (
                <li
                  key={s.lane}
                  data-testid="day-session"
                  className="min-w-0 border-t px-3 py-2 first:border-t-0"
                >
                  <p className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm">
                    <span className="shrink-0">{s.holder}</span>
                    <code className="min-w-0 font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">{s.lane}</code>
                    <span className="shrink-0 tabular-nums text-xs text-muted-foreground">{s.lastEvent}</span>
                    {s.lapsed && <span className="shrink-0 text-xs text-[var(--warn,inherit)]">lease lapsed</span>}
                  </p>
                  <p className="mt-0.5 text-xs text-muted-foreground [overflow-wrap:anywhere]">{s.goal}</p>
                </li>
              ))}
            </ol>
          )}
        </section>
      </div>
    </section>
  );
}
