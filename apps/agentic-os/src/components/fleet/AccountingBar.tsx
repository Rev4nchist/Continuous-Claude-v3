import type { CoreReads } from '@/server/queries/mission-control';
import type { FleetOverview } from '@/server/queries/projects';

import { cn } from '@/lib/utils';

import { ALL_READ, formatCount } from './format';

/**
 * THE ARITHMETIC, SHOWN.
 *
 * This bar exists because the fleet grid's per-project counts are only
 * trustworthy if the number they FAIL to account for is on screen next to them.
 * Every row in `public.sessions` lands in exactly one of four buckets, and they
 * sum to the table's row count:
 *
 *   mapped + unmatched + duplicates + nullProject = totalSessionRows
 *
 * `reconciles` is that check, run in the query against a single snapshot rather
 * than asserted in a test. If it is ever false the projection is lying, and this
 * component says so instead of rendering a confident total — the failure state is
 * the reason the flag travels in the DTO at all.
 *
 * What the sum proves: no session row was dropped or double-counted.
 * What it does NOT prove: that any row went to the RIGHT project. Only the
 * hand-authored mapping decides that, and nothing on this screen can validate it.
 *
 * Card agentic-os-polish-1, fault 7: the seven numbers are one row of chips (a title holds each hint), the verdict is one line, and the
 * long explanation sits in a closed disclosure. Every number and every word stays in the page.
 */
type Chip = { label: string; value: number; hint: string; tone?: string };

export function AccountingBar({ fleet, reads = ALL_READ }: { fleet: FleetOverview; reads?: CoreReads }) {
  // A failed overview read arrives as zeros that do not reconcile. That is no partition fault: say what happened.
  if (!reads.fleetOverview) {
    return (
      <section data-testid="accounting-bar" className="space-y-2">
        <p className="rounded-lg border bg-card px-3 py-1.5 text-xs leading-5 text-muted-foreground">
          Project overview not checked: the read failed.
        </p>
      </section>
    );
  }

  const mapped = fleet.projects.reduce((sum, p) => sum + p.sessionCount, 0);

  const buckets = [
    {
      label: 'Attributed',
      value: mapped,
      hint: 'Real sessions mapped to a project in the grid above.',
      tone: 'text-foreground',
    },
    {
      label: 'Unaccounted',
      value: fleet.unmatched.sessionCount,
      hint: `${fleet.unmatched.rawCount} raw project values with no confident mapping.`,
      tone: fleet.unmatched.sessionCount > 0 ? 'text-amber-600 dark:text-amber-500' : 'text-foreground',
    },
    {
      label: 'Duplicates',
      value: fleet.duplicates,
      hint:
        'Pre-2026-07-26 s-* registrations collapsed into the uuid row for the SAME session, ' +
        'so they are not counted twice. Matched on identical raw path within 90 seconds — ' +
        'a strict heuristic, so this is a floor and some twins go undetected.',
      tone: 'text-muted-foreground',
    },
    {
      label: 'No project',
      value: fleet.nullProject,
      hint: 'Rows with a NULL or empty project column.',
      tone: 'text-muted-foreground',
    },
  ];

  // WHICH HARNESS. Orthogonal to the arithmetic above, not another slice of it: these three sum to Attributed, and they answer a
  // different question — not "can we account for this row" but "what wrote it". The removed CLI is broken out because it was previously
  // counted as Claude Code, silently: agent-arch was 41% that CLI under a card that said "sessions".
  const harness = [
    {
      label: 'Claude Code',
      value: fleet.byHarness.claude,
      hint: 'UUIDv4 session ids — written by this repo’s own hooks.',
    },
    {
      label: 'Removed CLI',
      value: fleet.byHarness.uuidv7,
      hint:
        'Historical UUIDv7 thread ids from the removed cross-model CLI. ' +
        'That hook install is deleted. These rows are not still being written.',
    },
    {
      label: 'Legacy',
      value: fleet.byHarness.legacy,
      hint:
        'Pre-2026-07-26 s-* registrations, after removing provable duplicates. ' +
        'An UPPER bound: undetected twins may still be inside it. Production of ' +
        'this id shape has stopped, so the number is frozen, not growing.',
    },
  ];

  return (
    <section data-testid="accounting-bar" className="space-y-2">
      {!fleet.reconciles && (
        <div
          role="alert"
          className="rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-sm"
        >
          <p className="font-medium text-destructive">
            These numbers do not add up — treat the grid as unreliable.
          </p>
          <p className="mt-1 text-muted-foreground">
            The four buckets below sum to {formatCount(mapped + fleet.unmatched.sessionCount + fleet.duplicates + fleet.nullProject)}
            , but <code className="text-xs">public.sessions</code> holds{' '}
            {formatCount(fleet.totalSessionRows)} rows. A session has been dropped or
            double-counted by the partition, which means every per-project count above may
            be wrong. This is a query bug, not a data problem.
          </p>
        </div>
      )}

      <ul className="flex flex-wrap items-baseline gap-x-4 gap-y-0.5 rounded-lg border bg-card px-3 py-1.5 text-xs leading-5">
        {([...buckets, ...harness] as Chip[]).map((chip, index) => (
          <li key={chip.label} title={chip.hint} className={cn('flex items-baseline gap-1', index === buckets.length && 'sm:ml-4')}>
            <span className={cn('font-semibold tabular-nums', chip.tone)}>
              {formatCount(chip.value)}
            </span>
            <span className="text-muted-foreground">{chip.label}</span>
          </li>
        ))}
      </ul>

      <p className="text-xs leading-relaxed text-muted-foreground">
        {fleet.reconciles ? (
          <>
            <span className="font-medium text-emerald-700 dark:text-emerald-400">Reconciled.</span> All {formatCount(fleet.totalSessionRows)} rows
            counted once.
          </>
        ) : (
          <>Partition check FAILED against {formatCount(fleet.totalSessionRows)} total rows.</>
        )}
      </p>
      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer">How these numbers are checked</summary>
        {/* Card agentic-os-progress-fold, first row: the claim of an exact sum is made only when the check passed. */}
        {fleet.reconciles ? (
          <p className="mt-1 leading-relaxed">
            Those four buckets sum to exactly {formatCount(fleet.totalSessionRows)} — every row in{' '}
            <code className="text-[0.7rem]">public.sessions</code>, counted once. Per-project counts include sessions started in{' '}
            <strong>subdirectories and git worktrees</strong> of that project, which is why one project can show hundreds of sessions across a
            dozen path spellings without double-counting. The check proves no row was lost; it cannot prove a row was attributed to the right
            project — that depends on a hand-authored alias mapping.
          </p>
        ) : (
          <p className="mt-1 leading-relaxed">
            The partition check failed: the four buckets do not add up to the rows of <code className="text-[0.7rem]">public.sessions</code>.
            A row may have been dropped or counted twice, so do not rely on any total or per-project count on this page. Per-project counts
            include sessions started in <strong>subdirectories and git worktrees</strong> of that project. Even a passing check could not prove
            a row went to the right project — that depends on a hand-authored alias mapping.
          </p>
        )}
        {/* The chips carry their hint as a title (hover only); the same words sit here for touch and screen readers. */}
        <ul className="mt-1 space-y-0.5 leading-relaxed">
          {([...buckets, ...harness] as Chip[]).map((chip) => (
            <li key={chip.label}>
              <span className="font-medium">{chip.label}:</span> {chip.hint}
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}
