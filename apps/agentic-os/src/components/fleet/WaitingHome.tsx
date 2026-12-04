'use client';

import { useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from 'react';

import { rankWaiting, type BandCell, type BandSummary, type RankedItem } from '@/lib/ranked-waiting';
import type { WaitingGroup, WaitingList } from '@/lib/waiting-list';
import { cn } from '@/lib/utils';

/**
 * The home page of the app: what waits for Dave (card agentic-os-shell, design A; card agentic-os-card-row, design round 2).
 * A function of its props and of the screen width (the card count).
 *
 * ONE ranked list (rankWaiting: band, then oldest first). The first asks are cards (four on a desktop, two on a tablet, one on a phone),
 * the rest sit in one closed fold as rows, so a long list does not push the stat tiles and sessions below the first screen. Each group is a count chip, and a group whose source was not read says
 * "not checked": it never shows a count, which would read as "nothing waits".
 *
 * It only reads. An item has no button: a click here is no approval, and the answer is given in the session that asked.
 */

/**
 * How many asks draw as cards before the fold follows the screen (mock D, cardsN): 4 from 1100 px, 2 from 768 px, 1 below. On a phone one card
 * keeps the stat tiles inside the first screen (fleet-layout.spec.ts:385-392). The server and the first client render use the desktop
 * count, so the markup matches at hydration; a narrow screen then folds the extra cards at once.
 */
const MQ_TABLET = '(min-width: 768px)';
const MQ_DESKTOP = '(min-width: 1100px)';
const SERVER_CARDS = 4;

function subscribeWidth(onChange: () => void): () => void {
  const lists = [window.matchMedia(MQ_TABLET), window.matchMedia(MQ_DESKTOP)];
  lists.forEach((l) => l.addEventListener('change', onChange));
  return () => lists.forEach((l) => l.removeEventListener('change', onChange));
}

function cardsNow(): number {
  if (window.matchMedia(MQ_DESKTOP).matches) return 4;
  return window.matchMedia(MQ_TABLET).matches ? 2 : 1;
}

function useCardCount(): number {
  return useSyncExternalStore(subscribeWidth, cardsNow, () => SERVER_CARDS);
}

/**
 * True for the server markup and the first client render, false once the page hydrated. While it is true the fold also holds fallback rows
 * for the cards that CSS hides on a narrow screen (card agentic-os-band-digest; CLI minor of PR 936), so a page that never hydrates still
 * reaches every ask. After hydration the card count is known and those rows are gone.
 */
const noSubscribe = (): (() => void) => () => undefined;
function useServerPass(): boolean {
  return useSyncExternalStore(noSubscribe, () => false, () => true);
}

/** The keys 1 to 4 pick a band cell, in digest order. */
const KEY_CELL: Record<string, BandCell> = { '1': 'P0', '2': 'P1', '3': 'P2', '4': 'NB' };

const KIND_WORD: Record<RankedItem['group'], string> = {
  'lane-asks': 'no band',
  'open-taps': 'open tap',
  'finish-decisions': 'decision',
};

function AgeChip({ item }: { item: RankedItem }) {
  if (item.ageDays === null) return null;
  return (
    <span
      data-testid="waiting-age"
      data-heat={item.heat}
      title={item.heat === 2 ? 'over 14 days' : item.heat === 1 ? 'over 7 days' : undefined}
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded-[3px] border px-1.5 text-xs font-bold tabular-nums',
        item.heat === 0 && 'border-[var(--line2)] text-muted-foreground',
        item.heat === 1 && 'border-warn text-warn',
        item.heat === 2 && 'border-destructive text-destructive',
      )}
    >
      {item.ageDays} d
      {item.heat > 0 && (
        <span aria-hidden className="inline-flex gap-0.5">
          {Array.from({ length: item.heat }, (_, i) => (
            <i key={i} className="block h-2.5 w-0.5 rounded-[1px] bg-current" />
          ))}
        </span>
      )}
    </span>
  );
}

function BandChip({ item }: { item: RankedItem }) {
  return (
    <span
      data-testid="waiting-band"
      className="shrink-0 rounded-[3px] border border-[var(--line2)] px-1 text-[0.6875rem] text-muted-foreground"
    >
      {item.band !== null && item.band !== '' ? item.band : KIND_WORD[item.group]}
    </span>
  );
}

function Recommended({ item }: { item: RankedItem }) {
  if (item.recommended === undefined) return null;
  return <p className="mt-0.5 text-xs text-muted-foreground [overflow-wrap:anywhere]">Recommended: {item.recommended}</p>;
}

function Card({ item, index }: { item: RankedItem; index: number }) {
  return (
    <li
      data-testid="waiting-item"
      data-card=""
      data-group={item.group}
      // Before hydration the markup holds four cards. These two rules hide the extra ones on a narrow screen at once, so a phone never
      // shows a flash of four cards. After hydration the extra cards are not drawn as cards at all: they are rows in the fold.
      className={cn(
        'min-w-0 rounded-md border bg-background/40 p-2.5',
        index >= 1 && 'max-[767px]:hidden',
        index >= 2 && 'max-[1099px]:hidden',
      )}
    >
      <p className="flex flex-wrap items-center gap-1.5">
        <AgeChip item={item} />
        <BandChip item={item} />
      </p>
      {item.group !== 'open-taps' && (
        <code className="mt-1 block min-w-0 font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">{item.id}</code>
      )}
      <p className="mt-1 min-w-0 text-sm [overflow-wrap:anywhere]">{item.title}</p>
      <Recommended item={item} />
    </li>
  );
}

/**
 * A fallback row stands in for a card that CSS hides on a narrow screen: the second card is a card from 768 px, the third and fourth from
 * 1100 px, so the row hides where its card shows (the same widths as the Card classes).
 */
const FALLBACK_HIDE = ['', 'min-[768px]:hidden', 'min-[1100px]:hidden', 'min-[1100px]:hidden'];

function Row({ item, fallbackFor }: { item: RankedItem; fallbackFor?: number }) {
  return (
    <li
      // A fallback row is a copy of a card for a page that never hydrates, so it is not a "waiting-item" (that id counts each ask once).
      data-testid={fallbackFor === undefined ? 'waiting-item' : 'waiting-fallback'}
      data-row=""
      data-group={item.group}
      className={cn('min-w-0 border-t px-3 py-2 first:border-t-0', fallbackFor !== undefined && FALLBACK_HIDE[fallbackFor])}
    >
      <p className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm">
        <BandChip item={item} />
        <AgeChip item={item} />
        {item.group !== 'open-taps' && (
          <code className="min-w-0 font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">{item.id}</code>
        )}
        <span className="min-w-0 [overflow-wrap:anywhere]">{item.title}</span>
      </p>
      <Recommended item={item} />
    </li>
  );
}

function GroupChip({ group }: { group: WaitingGroup }) {
  return (
    <span
      data-testid="waiting-group"
      data-group={group.id}
      data-checked={group.checked ? 'true' : 'false'}
      className="inline-flex items-baseline gap-1.5 rounded-md border px-2 py-0.5 text-xs text-muted-foreground"
    >
      <span>{group.title}</span>
      {group.checked ? (
        <span data-testid="waiting-group-count" className="tabular-nums text-foreground">
          {group.items.length}
        </span>
      ) : (
        <span>not checked</span>
      )}
    </span>
  );
}

/**
 * The band digest (card agentic-os-band-digest, card 4 of the nine): four cells, P0 to No band, each with the count and the oldest age of
 * its band. A cell filters the ranked list; a second click clears the filter. A band of a group that was not read says "not checked" and
 * cannot be picked, so it never reads as "0 asks". It only changes the view: a click here is no approval.
 */
function BandDigest({ cells, active, onPick }: { cells: BandSummary[]; active: BandCell | null; onPick: (cell: BandCell) => void }) {
  return (
    <div data-testid="band-digest" role="group" aria-label="Filter by band" className="grid grid-cols-4 gap-1.5 border-b px-3 py-2">
      {cells.map((c, i) => (
        <button
          key={c.cell}
          type="button"
          data-testid="band-cell"
          data-cell={c.cell}
          aria-pressed={active === c.cell}
          aria-keyshortcuts={String(i + 1)}
          disabled={!c.checked}
          onClick={() => onPick(c.cell)}
          className={cn(
            'min-h-11 min-w-0 rounded-md border px-1.5 py-1 text-left text-xs min-[640px]:min-h-9',
            active === c.cell ? 'border-foreground bg-muted' : 'border-[var(--line2)]',
            !c.checked && 'opacity-60',
          )}
        >
          <span className="block truncate font-bold">{c.label}</span>
          <span className="block truncate tabular-nums text-muted-foreground">
            {c.checked ? `${c.count}${c.count > 0 && c.oldestDays !== null ? ` · ${c.oldestDays} d` : ''}` : 'not checked'}
          </span>
        </button>
      ))}
    </div>
  );
}

/**
 * The count in the fold summary. After hydration it is a plain number. In the server markup the width is unknown, so it holds one number
 * for each width tier and CSS shows the one that fits: phone (1 card), tablet (2), desktop (4).
 */
function MoreCount({ total, rest, serverPass }: { total: number; rest: number; serverPass: boolean }) {
  if (!serverPass) return <>{rest}</>;
  return (
    <>
      <span className="hidden max-[767px]:inline">{Math.max(total - 1, 0)}</span>
      <span className="hidden min-[768px]:max-[1099px]:inline">{Math.max(total - 2, 0)}</span>
      <span className="hidden min-[1100px]:inline">{Math.max(total - 4, 0)}</span>
    </>
  );
}

/** Before hydration the fold hides at the widths where every ask is already a card. */
function foldHiddenAt(total: number): string {
  return cn(total <= 1 && 'max-[767px]:hidden', total <= 2 && 'min-[768px]:max-[1099px]:hidden', total <= 4 && 'min-[1100px]:hidden');
}

/**
 * `lead` (card agentic-os-polish-1, fault 1) is the session-ask strip: it goes first inside this one box and owns the one h2 of the box
 * ("Ready for Dave"), so this header is an h3 then. Without `lead` the header is the h2, as before.
 */
export function WaitingHome({ waiting, lead }: { waiting: WaitingList; lead?: ReactNode }) {
  const Title = lead === undefined ? 'h2' : 'h3';
  const ranked = rankWaiting(waiting);
  const cardCount = useCardCount();
  const serverPass = useServerPass();
  const [picked, setBand] = useState<BandCell | null>(null);
  const [foldOpen, setFoldOpen] = useState(false);
  const foldSummary = useRef<HTMLElement>(null);
  // A band whose group was not read on the latest refresh cannot filter: its cell is disabled, so nothing could clear it (CLI minor of PR 940).
  const band = picked !== null && ranked.cells.find((c) => c.cell === picked)?.checked === true ? picked : null;
  const pick = (cell: BandCell) => {
    if (ranked.cells.find((c) => c.cell === cell)?.checked !== true) return;
    setBand((now) => (now === cell ? null : cell));
  };
  // The keys 1 to 4 work only while focus is inside this box, and never while a text field has it (a digit typed there is text).
  // Esc closes an open fold and puts focus back on its summary (card agentic-os-phone-fold).
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === 'Escape' && foldOpen) {
      setFoldOpen(false);
      foldSummary.current?.focus();
      return;
    }
    const cell = KEY_CELL[e.key];
    if (cell === undefined || e.ctrlKey || e.metaKey || e.altKey) return;
    if ((e.target as HTMLElement).closest('input, textarea, select, [contenteditable="true"]') !== null) return;
    pick(cell);
  };
  const shown = band === null ? ranked.items : ranked.items.filter((i) => i.cell === band);
  const cards = shown.slice(0, cardCount);
  const rest = shown.slice(cardCount);
  // Server markup only: the cards that CSS hides on a narrow screen are also rows in the fold.
  const fallback = serverPass ? cards.slice(1) : [];
  const bandLabel = ranked.cells.find((c) => c.cell === band)?.label ?? '';
  return (
    <section data-testid="waiting-home" data-hydrated={serverPass ? 'false' : 'true'} onKeyDown={onKeyDown} className="rounded-md border bg-card">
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
      <div className="flex flex-wrap gap-1.5 border-b px-3 py-2">
        {waiting.groups.map((group) => (
          <GroupChip key={group.id} group={group} />
        ))}
      </div>
      <BandDigest cells={ranked.cells} active={band} onPick={pick} />
      {shown.length === 0 ? (
        <p data-testid="waiting-empty" className="px-3 py-2 text-sm text-muted-foreground">
          {band !== null
            ? `none in ${bandLabel}`
            : ranked.unchecked.length === 0
              ? 'none waiting'
              : 'none waiting in the groups that were read'}
        </p>
      ) : (
        <>
          <ol data-testid="waiting-cards" className="grid grid-cols-1 gap-2 p-3 min-[768px]:grid-cols-2 min-[1100px]:grid-cols-4">
            {cards.map((item, index) => (
              <Card key={`${item.group}:${item.id}`} item={item} index={index} />
            ))}
          </ol>
          {rest.length + fallback.length > 0 && (
            <details
              data-testid="waiting-more"
              open={foldOpen}
              onToggle={(e) => setFoldOpen(e.currentTarget.open)}
              className={cn('border-t', serverPass && foldHiddenAt(shown.length))}
            >
              {/* The summary is a real tap target: 44 px on a phone (Dave's round 2 floor), 36 px from 640 px. It says what a tap does. */}
              <summary
                ref={foldSummary}
                className="flex min-h-11 cursor-pointer list-none items-center gap-1.5 px-3 text-xs text-muted-foreground min-[640px]:min-h-9 [&::-webkit-details-marker]:hidden"
              >
                <span aria-hidden>{foldOpen ? '▾' : '▸'}</span>
                {foldOpen ? (
                  'show fewer'
                ) : (
                  <span>
                    <MoreCount total={shown.length} rest={rest.length} serverPass={serverPass} /> more
                  </span>
                )}
              </summary>
              <ol>
                {fallback.map((item, i) => (
                  <Row key={`${item.group}:${item.id}`} item={item} fallbackFor={i + 1} />
                ))}
                {rest.map((item) => (
                  <Row key={`${item.group}:${item.id}`} item={item} />
                ))}
              </ol>
            </details>
          )}
        </>
      )}
    </section>
  );
}
