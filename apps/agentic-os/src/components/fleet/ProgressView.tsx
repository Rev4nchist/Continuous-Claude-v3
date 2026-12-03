import Link from 'next/link';

import type { ProgressLane,ProgressProject, ProgressView as ProgressViewData } from '@/lib/progress-view';

/**
 * The Progress view (card agentic-os-progress-view): one section per project of the lane export, each with its lanes. A pure function of
 * its props, server-renderable. It only reads: a row has no button, and a click here changes nothing.
 *
 * A file that was not read says "not checked": it never shows "0 lanes" or an empty list. Rows are lists, not tables, and every id and
 * title wraps, so the page never scrolls sideways at 390 px. The holder is a name only (no session handle).
 */

const NOT_CHECKED = 'not checked: the lane export could not be read';

function LaneRow({ lane }: { lane: ProgressLane }) {
  return (
    <li data-testid="progress-lane" className="min-w-0 border-t px-3 py-2 first:border-t-0">
      <p className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm">
        <code className="min-w-0 font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">{lane.id}</code>
        <span className="shrink-0 text-xs text-muted-foreground">{lane.state}</span>
        {lane.band !== null && (
          <span className="shrink-0 rounded-[3px] border border-[var(--line2)] px-1 text-[0.625rem] tracking-[0.08em] text-muted-foreground">
            {lane.band}
          </span>
        )}
        {/* Card agentic-os-polish-1, fault 9: the label only; the fold of a project is card agentic-os-progress-fold. */}
        {lane.held && (
          <span className="min-w-0 text-xs [overflow-wrap:anywhere]">{lane.holder === null ? 'held' : `held by ${lane.holder}`}</span>
        )}
      </p>
      <p className="mt-0.5 text-xs text-muted-foreground [overflow-wrap:anywhere]">{lane.title}</p>
    </li>
  );
}

/** The lane count of a folded project. A lane file that was not read never reads "0 lanes". */
function laneCountWord(lanes: ProgressProject['lanes']): string {
  if (!lanes.checked) return 'lanes not checked';
  if (lanes.items.length === 0) return 'no open lane';
  return lanes.items.length === 1 ? '1 lane' : `${lanes.items.length} lanes`;
}

/**
 * Card agentic-os-progress-fold: a project is a native <details>, closed on load. Its summary is the goal and the counts (status, end
 * lanes done, lane count); the lane list and the "done when" line sit inside. A plain element, so it works with no script, opens with
 * Enter and Space, and the page is a short list of projects (140 lanes made it about 12,780 px tall at 390 px).
 */
function Project({ project }: { project: ProgressProject }) {
  const { lanes, terminal } = project;
  return (
    <details data-testid="progress-project" data-project={project.key} className="group min-w-0 rounded-md border bg-card">
      <summary
        data-testid="progress-summary"
        className="cursor-pointer list-none px-3 py-2 [&::-webkit-details-marker]:hidden focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--line2)]"
      >
        <h2 className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm text-foreground">
          <span aria-hidden className="shrink-0 text-xs text-muted-foreground transition-transform group-open:rotate-90">{'▸'}</span>
          <span className="min-w-0 [overflow-wrap:anywhere]">{project.name}</span>
          <span data-testid="progress-status" className="shrink-0 text-xs text-muted-foreground">{project.statusWord}</span>
        </h2>
        <p className="mt-0.5 flex flex-wrap items-baseline gap-x-1.5 text-xs tabular-nums text-muted-foreground">
          {terminal !== null && terminal.total > 0 && (
            <>
              <span data-testid="progress-terminal">
                {terminal.done} of {terminal.total} end lanes done
              </span>
              <span aria-hidden>{'·'}</span>
            </>
          )}
          <span data-testid="progress-lane-count">{laneCountWord(lanes)}</span>
        </p>
        {project.goal !== null && <p className="mt-0.5 text-xs text-muted-foreground [overflow-wrap:anywhere]">{project.goal}</p>}
      </summary>
      <div className="border-t">
        {project.doneWhen !== null && (
          <p className="px-3 pt-2 text-xs text-muted-foreground [overflow-wrap:anywhere]">Done when: {project.doneWhen}</p>
        )}
        {!lanes.checked ? (
          <p data-testid="progress-lanes-unchecked" className="px-3 py-2 text-sm text-muted-foreground">{NOT_CHECKED}</p>
        ) : lanes.items.length === 0 ? (
          <p className="px-3 py-2 text-sm text-muted-foreground">no open lane</p>
        ) : (
          <ol className="mt-2">
            {lanes.items.map((lane) => (
              <LaneRow key={lane.id} lane={lane} />
            ))}
          </ol>
        )}
      </div>
    </details>
  );
}

export function ProgressView({ view, maskUnavailable }: { view: ProgressViewData; maskUnavailable: boolean }) {
  return (
    <main data-testid="progress-page" className="mx-auto flex w-full max-w-[1360px] flex-1 flex-col gap-3.5 p-4">
      <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <Link href="/" data-testid="progress-back" className="text-xs text-muted-foreground hover:text-foreground">
          {'←'} Home
        </Link>
        <h1 className="text-sm text-foreground">Progress</h1>
        {view.asOf !== null && <span className="text-xs text-muted-foreground">lane export of {view.asOf}</span>}
      </header>
      {maskUnavailable ? (
        <p data-testid="progress-unchecked" className="text-sm text-muted-foreground">
          not checked: the listed-id list could not be read, so the export is not shown
        </p>
      ) : !view.checked ? (
        <p data-testid="progress-unchecked" className="text-sm text-muted-foreground">
          {view.reason === null ? NOT_CHECKED : `not checked: ${view.reason}, the two files of the lane export do not match`}
        </p>
      ) : (
        <div className="flex flex-col gap-3.5">
          {view.projects.map((project) => (
            <Project key={project.key} project={project} />
          ))}
          {view.skipped > 0 && (
            <p data-testid="progress-skipped" className="text-xs text-muted-foreground">
              {view.skipped} row{view.skipped === 1 ? '' : 's'} of the export left out (a bad row or a repeated project key)
            </p>
          )}
          {view.unmatched > 0 && (
            <p data-testid="progress-unmatched" className="text-xs text-muted-foreground">
              {view.unmatched} lane{view.unmatched === 1 ? '' : 's'} belong to no project of the export
            </p>
          )}
        </div>
      )}
    </main>
  );
}
