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

function Project({ project }: { project: ProgressProject }) {
  const { lanes, terminal } = project;
  return (
    <section data-testid="progress-project" data-project={project.key} className="min-w-0 rounded-md border bg-card">
      <header className="border-b px-3 py-2">
        <h2 className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm text-foreground">
          <span className="min-w-0 [overflow-wrap:anywhere]">{project.name}</span>
          <span data-testid="progress-status" className="shrink-0 text-xs text-muted-foreground">{project.statusWord}</span>
          {terminal !== null && terminal.total > 0 && (
            <span data-testid="progress-terminal" className="shrink-0 text-xs tabular-nums text-muted-foreground">
              {terminal.done} of {terminal.total} end lanes done
            </span>
          )}
        </h2>
        {project.goal !== null && <p className="mt-0.5 text-xs text-muted-foreground [overflow-wrap:anywhere]">{project.goal}</p>}
        {project.doneWhen !== null && (
          <p className="mt-0.5 text-xs text-muted-foreground [overflow-wrap:anywhere]">Done when: {project.doneWhen}</p>
        )}
      </header>
      {!lanes.checked ? (
        <p data-testid="progress-lanes-unchecked" className="px-3 py-2 text-sm text-muted-foreground">{NOT_CHECKED}</p>
      ) : lanes.items.length === 0 ? (
        <p className="px-3 py-2 text-sm text-muted-foreground">no open lane</p>
      ) : (
        <ol>
          {lanes.items.map((lane) => (
            <LaneRow key={lane.id} lane={lane} />
          ))}
        </ol>
      )}
    </section>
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
