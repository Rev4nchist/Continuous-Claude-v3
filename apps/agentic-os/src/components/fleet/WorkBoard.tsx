'use client';

import { useEffect, useRef, useState } from 'react';

import { cn } from '@/lib/utils';
import { detailState } from '@/lib/work-detail';
import { groupByProject, groupByState, groupCountWords, type WorkCard } from '@/lib/work-view';
import type { WorkView } from '@/server/queries/work';
import type { WorkCardDetail } from '@/server/queries/work-card';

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
function Card({ card, group, onOpen }: { card: WorkCard; group: GroupId; onOpen: (id: string) => void }) {
  return (
    <article data-testid="work-card" data-id={card.id} className="space-y-2 rounded-lg border border-border bg-card p-3 text-sm">
      <h3 data-testid="work-card-heading" className="font-medium leading-snug [overflow-wrap:anywhere]">
        <button
          type="button"
          data-testid="work-card-open"
          onClick={() => onOpen(card.id)}
          className="text-left hover:underline focus-visible:underline"
        >
          {card.heading}
        </button>
      </h3>
      {!card.kept && (
        <p
          data-testid="work-card-line"
          className={cn('text-xs leading-snug [overflow-wrap:anywhere]', card.hasPlainLine ? 'text-foreground' : 'text-muted-foreground')}
        >
          {card.line}
        </p>
      )}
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

function Group({ name, count, attrs, cards, group, onOpen }: { name: string; count: string; attrs: Record<string, string>; cards: WorkCard[]; group: GroupId; onOpen: (id: string) => void }) {
  return (
    <section data-testid="work-group" {...attrs} className="space-y-2">
      <h2 className="flex items-baseline gap-2 text-xs font-medium tracking-tight">
        <span data-testid="work-group-name">{name}</span>
        <span data-testid="work-group-count" className="font-normal text-muted-foreground">{count}</span>
      </h2>
      <div className="space-y-2">
        {cards.length === 0 ? <p className="rounded-lg border border-dashed border-border p-3 text-xs text-muted-foreground">Nothing here</p> : cards.map((card) => <Card key={card.id} card={card} group={group} onOpen={onOpen} />)}
      </div>
    </section>
  );
}

/**
 * The read-only Work tab (card aos-tracker, step aos-tracker-a): lane cards that say in plain words what each lane is for, which project it
 * belongs to and where it stands. Pure props except the grouping choice. A card has no button, no link and no input: a click is no approval.
 * Two groupings of the same cards: by project (default) and by state. Columns wrap: a phone shows one column and has no sideways scroll.
 */
export function WorkBoard({
  work,
  detail,
  openId,
  onOpen,
  onClose,
}: {
  work: WorkView;
  detail: WorkCardDetail | null;
  openId: string | null;
  onOpen: (id: string) => void;
  onClose: () => void;
}) {
  const [group, setGroup] = useState<GroupId>('project');
  const opened = openId === null ? null : (work.cards.find((card) => card.id === openId) ?? null);
  return (
    <>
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
      {work.plainLinesProblem !== null && (
        <p data-testid="work-plain-problem" role="status" className="text-xs text-warn">{`${work.plainLinesProblem} Every card says "No plain line yet".`}</p>
      )}
      {work.status === 'ok' && work.truncated && (
        <p data-testid="work-cut" role="status" className="text-xs text-warn">
          Some open lanes are not shown: the read stops at 500 open lanes. The total above is the true count. A state group that was cut says how many it shows of all; a project group counts only the cards shown.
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
                <Group key={g.key ?? 'none'} name={g.name} count={String(g.cards.length)} attrs={{ 'data-project': g.key ?? '' }} cards={g.cards} group={group} onOpen={onOpen} />
              ))
            : groupByState(work.cards, work.stateCounts).map((g) => (
                <Group key={g.state} name={g.words} count={groupCountWords(g.cards.length, g.total)} attrs={{ 'data-state': g.state }} cards={g.cards} group={group} onOpen={onOpen} />
              ))}
        </div>
      )}
    </section>
    {opened !== null && <WorkDetail card={opened} detail={detail !== null && detail.id === opened.id ? detail : null} onClose={onClose} />}
    </>
  );
}

const NOT_WRITTEN = 'Not written';

function Field({ id, label, value }: { id: string; label: string; value: string | null }) {
  return (
    <div data-testid="work-detail-field" data-field={id} className="space-y-0.5">
      <dt className="text-[0.6875rem] uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className={cn('text-sm [overflow-wrap:anywhere]', value === null && 'text-muted-foreground')}>{value ?? NOT_WRITTEN}</dd>
    </div>
  );
}

/**
 * The opened card (card aos-tracker, step aos-tracker-a 3): a bottom sheet on a phone and a right panel on a desktop. Read only: its one control is the
 * close button (Escape closes too). The front says what the lane is for; here are the scope, the next step, the wait, the holder and the lanes it
 * relates to. A part the lane has no text for says "Not written", never blank. The holder shows as name and handle: the builder facts live here.
 */
function WorkDetail({ card, detail, onClose }: { card: WorkCard; detail: WorkCardDetail | null; onClose: () => void }) {
  const dialogRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  // Keyboard focus (Phase E): move into the dialog when it opens or switches to another card, and give focus back to the open button of the
  // card that is open when the dialog closes. The dialog stays mounted on a switch, so the opener is looked up at close time by card id
  // (focus minor, PR 803): the first opener would be the wrong card after a switch.
  const openId = useRef(card.id);
  useEffect(() => {
    openId.current = card.id;
    dialogRef.current?.focus();
  }, [card.id]);
  useEffect(() => {
    return () => {
      const buttons = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="work-card"] [data-testid="work-card-open"]'));
      const opener = buttons.find((button) => button.closest('[data-testid="work-card"]')?.getAttribute('data-id') === openId.current);
      if (opener !== undefined && opener.isConnected) opener.focus();
    };
  }, []);
  const state = detailState(detail);
  const waiting = state === 'loading' || state === 'failed';
  // A read that failed says so. It must never read "Loading…" for ever (PR 803 minor).
  const pending = state === 'failed' ? 'Could not be read' : 'Loading…';
  const val = (v: string | null | undefined): string | null => (waiting ? pending : (v ?? null));
  return (
    <aside
      ref={dialogRef}
      tabIndex={-1}
      data-testid="work-detail"
      data-detail-state={state}
      role="dialog"
      aria-label={`Card ${card.heading}`}
      className="fixed inset-x-0 bottom-0 z-40 max-h-[80vh] space-y-4 overflow-y-auto rounded-t-xl border border-border bg-card p-4 shadow-xl sm:inset-y-0 sm:left-auto sm:right-0 sm:max-h-none sm:w-[26rem] sm:rounded-none"
    >
      <div className="flex items-start justify-between gap-3">
        <h2 className="text-base font-medium leading-snug [overflow-wrap:anywhere]">{card.heading}</h2>
        <button type="button" data-testid="work-detail-close" onClick={onClose} className="rounded-md border border-border px-2 py-1 text-xs">
          Close
        </button>
      </div>
      {state === 'failed' && (
        <p data-testid="work-detail-failed" role="alert" className="text-xs text-warn">
          This card could not be read. Close it and open it again.
        </p>
      )}
      {state === 'missing' && <p className="text-xs text-warn">This lane is no longer on the board.</p>}
      <dl className="space-y-3">
        <Field id="what-for" label="What it is for" value={card.kept ? 'The title says it.' : card.line} />
        <Field id="project" label="Project" value={card.project.name} />
        <Field id="stands" label="Where it stands" value={`${card.stateWords} ${DOT} ${card.bandWords}`} />
        <Field id="goal" label="Goal" value={val(detail?.goal)} />
        <Field id="next" label="Next step" value={val(detail?.next)} />
        <Field id="waits-on" label="Waits on" value={detail === null || waiting ? pending : (detail.waitsOn ?? card.waitsWords)} />
        <Field id="done-when" label="Done when" value={val(detail?.doneWhen)} />
        <Field id="owns" label="Owns" value={val(detail?.owns)} />
        <Field id="never" label="Never touches" value={val(detail?.never)} />
        <Field id="status" label="Last note" value={val(detail?.status)} />
        <Field id="holder" label="Held by" value={detail === null || waiting ? pending : detail.holder === null ? 'Nobody holds it' : `${detail.holder}${card.holderWords !== null ? ` ${DOT} ${card.holderWords}` : ''}`} />
        <Field
          id="related"
          label="Related lanes"
          value={detail === null || waiting ? pending : detail.related.length === 0 ? null : detail.related.map((r) => `${r.id} (${r.holder ?? 'no holder'})`).join(', ')}
        />
        <Field id="branch" label="Branch" value={val(detail?.branch)} />
        <Field id="milestone" label="Milestone file" value={val(detail?.milestone)} />
        <Field id="id" label="Lane id" value={card.id} />
      </dl>
    </aside>
  );
}
