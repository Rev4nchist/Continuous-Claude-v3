import type { ReactNode } from 'react';

import type { WaitingGroup, WaitingItem, WaitingList } from '@/lib/waiting-list';

/**
 * The home page of the app: what waits for Dave (card agentic-os-shell, design A). A pure function of its props, server-renderable.
 *
 * It only reads. An item has no button: a click here is no approval, and the answer is given in the session that asked.
 * A group whose source was not read says "not checked": it never shows an empty list, which would read as "nothing waits".
 */

function ItemRow({ item, showId }: { item: WaitingItem; showId: boolean }) {
  return (
    <li data-testid="waiting-item" className="min-w-0 border-t px-3 py-2 first:border-t-0">
      <p className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm">
        {showId && <code className="min-w-0 font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">{item.id}</code>}
        <span className="min-w-0 [overflow-wrap:anywhere]">{item.title}</span>
        {item.ageDays !== null && <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{item.ageDays} d</span>}
        {item.band !== null && (
          <span className="shrink-0 rounded-[3px] border border-[var(--line2)] px-1 text-[0.625rem] tracking-[0.08em] text-muted-foreground">
            {item.band}
          </span>
        )}
      </p>
      {item.recommended !== undefined && (
        <p className="mt-0.5 text-xs text-muted-foreground [overflow-wrap:anywhere]">Recommended: {item.recommended}</p>
      )}
    </li>
  );
}

/** The first items show; the rest fold into one disclosure, so a long list does not push the sessions below the first screen. */
const SHOWN = 5;

function Group({ group, Heading }: { group: WaitingGroup; Heading: 'h3' | 'h4' }) {
  return (
    <section data-testid="waiting-group" data-group={group.id} data-checked={group.checked ? 'true' : 'false'} className="min-w-0">
      <Heading className="flex items-baseline gap-2 border-b bg-muted/30 px-3 py-1.5 text-xs text-muted-foreground">
        <span>{group.title}</span>
        {group.checked && (
          <span data-testid="waiting-group-count" className="tabular-nums text-foreground">
            {group.items.length}
          </span>
        )}
      </Heading>
      {!group.checked ? (
        <p className="px-3 py-2 text-sm text-muted-foreground">not checked: the source could not be read</p>
      ) : group.items.length === 0 ? (
        <p className="px-3 py-2 text-sm text-muted-foreground">none waiting</p>
      ) : (
        <>
          <ol>
            {group.items.slice(0, SHOWN).map((item) => (
              <ItemRow key={`${group.id}:${item.id}`} item={item} showId={group.id !== 'open-taps'} />
            ))}
          </ol>
          {group.items.length > SHOWN && (
            <details data-testid="waiting-more" className="border-t">
              <summary className="cursor-pointer px-3 py-1.5 text-xs text-muted-foreground">
                {group.items.length - SHOWN} more
              </summary>
              <ol>
                {group.items.slice(SHOWN).map((item) => (
                  <ItemRow key={`${group.id}:${item.id}`} item={item} showId={group.id !== 'open-taps'} />
                ))}
              </ol>
            </details>
          )}
        </>
      )}
    </section>
  );
}

/**
 * `lead` (card agentic-os-polish-1, fault 1) is the session-ask strip: it goes first inside this one box and owns the one h2 of the box
 * ("Ready for Dave"), so this header is an h3 then. Without `lead` the header is the h2, as before.
 */
export function WaitingHome({ waiting, lead }: { waiting: WaitingList; lead?: ReactNode }) {
  const Title = lead === undefined ? 'h2' : 'h3';
  return (
    <section data-testid="waiting-home" className="rounded-md border bg-card">
      {lead}
      <header
        className={`flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-b px-3 py-2 text-xs text-muted-foreground${lead === undefined ? '' : ' border-t'}`}
      >
        <Title className="text-foreground">Waiting for you</Title>
        <span>
          <span data-testid="waiting-total" className="tabular-nums text-foreground">
            {waiting.total}
          </span>{' '}
          in the groups that were read
        </span>
      </header>
      <div className="divide-y">
        {waiting.groups.map((group) => (
          <Group key={group.id} group={group} Heading={lead === undefined ? 'h3' : 'h4'} />
        ))}
      </div>
    </section>
  );
}
