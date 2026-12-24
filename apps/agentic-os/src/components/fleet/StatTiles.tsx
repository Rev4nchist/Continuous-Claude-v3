import type { CoreReads, StatTiles as StatTilesData } from '@/server/queries/mission-control';

import { cn } from '@/lib/utils';
import { engineKind } from '@/server/queries/spend-fold';

import { ALL_READ, asksRead, costLabel, costRead, formatCount, formatUsd, liveFilesRead, NOT_CHECKED } from './format';

type Tone = 'plain' | 'warn' | 'bad';

type Tile = {
  label: string;
  value: string;
  tone: Tone;
  /** Lines under the big number. A `bad` line is red. */
  lines: { text: string; tone?: Tone; title?: string }[];
  /** A small grey line between the label and the number. */
  header?: { text: string; title: string };
  /** Grey words on the same row as the number (keeps the tile short: the first card must stay above the fold). */
  caption?: string;
  title?: string;
  /** Hidden below the `sm` breakpoint (a phone). The node stays in the DOM, so its text still reads. */
  desktopOnly?: boolean;
};

const ESTIMATE_TITLE = 'API-rate estimate, not the bill';

const ENGINE_PREFIX = { 'at least': 'at least est ', est: 'est ', engine: '' } as const;

/** The engine sum, in words. The prefix comes from `engineKind`: a live sum reads est, a resumed one is a floor. */
function engineLine(spend: StatTilesData['spend']['engine']): string {
  const kind = engineKind(spend);
  if (kind === 'no data' || spend.usd === null) return 'no data';
  // The sum covers LIVE sessions only: an ended session leaves it at once. "all sessions" said more than the number knew (C6).
  const parts = [`${ENGINE_PREFIX[kind]}${formatUsd(spend.usd)} live sessions`];
  if (spend.noData > 0) parts.push(`${spend.noData} no data`);
  const text = parts.join(', ');
  return spend.resumed > 0 ? `${text} · ${spend.resumed} since resume` : text;
}

/** The ledger sum: est, or the floor / unpriced words of `costLabel`. */
function subagentLine(tiles: StatTilesData): string {
  const { est } = tiles.spend;
  const base = costLabel(est);
  // The floor reads "at least est $X", the same words as engineLine.
  const text =
    base === 'unpriced' ? base : est.floor ? base.replace(/^at least /, 'at least est ') : `est ${base}`;
  return `of which subagents ${text}`;
}

/**
 * The open PRs of the repo, from the same feed as the table (fault C1). No usable feed reads "-" and "no feed", never 0.
 * A feed with more PRs than the table shows reads "20+". A stale feed keeps its number and says it is stale.
 */
function openPrsTile(tiles: StatTilesData): Tile {
  const count = tiles.openPrs;
  return {
    label: 'Open PRs',
    value: count === null ? '-' : `${formatCount(count)}${tiles.openPrsCapped ? '+' : ''}`,
    tone: 'plain',
    caption: count === null ? 'no feed' : undefined,
    lines: tiles.openPrsStale ? [{ text: 'feed is stale' }] : [],
    desktopOnly: true,
  };
}

function buildTiles(tiles: StatTilesData, databaseOk: boolean, reads: CoreReads): Tile[] {
  const { quota, spend, breaks } = tiles;
  const asks = asksRead(reads);
  const files = liveFilesRead(reads);
  const cost = costRead(reads);
  return [
    {
      label: 'Live',
      // Database down: the count is the last good read and may be old. The alert above says so; the tile shows "-".
      value: databaseOk && reads.sessions ? formatCount(tiles.liveSessions) : '-',
      tone: 'plain',
      lines: [{ text: files ? `working ${tiles.working}, waiting ${tiles.waiting}` : NOT_CHECKED }],
    },
    {
      label: 'Needs Dave',
      value: asks ? formatCount(tiles.needsDave) : '-',
      tone: asks && tiles.needsDave > 0 ? 'warn' : 'plain',
      lines: [
        asks
          ? { text: `blocked ${tiles.blocked}, quiet ${tiles.quiet}`, tone: tiles.blocked > 0 ? 'bad' : 'plain' }
          : { text: NOT_CHECKED },
      ],
    },
    {
      label: 'Quota and spend',
      // Shown rounded; the amber test (spend.amber) reads the raw value.
      value: quota.sevenDayPct === null ? '-' : `${Math.round(quota.sevenDayPct)}%`,
      tone: spend.amber ? 'warn' : 'plain',
      header: { text: ESTIMATE_TITLE, title: ESTIMATE_TITLE },
      caption: !cost ? NOT_CHECKED : quota.sevenDayPct === null ? 'quota not reported' : '7-day quota used',
      lines: !cost
        ? []
        : [
            { text: engineLine(spend.engine) },
            // With no runs the line is left out: T4 already says "no runs", and the tile stays short.
            ...(tiles.breaks.runs === 0
              ? []
              : [{ text: subagentLine(tiles), title: 'subagent runs only; covers part of the session total' }]),
          ],
    },
    {
      label: 'Rule breaks',
      // The breaks are folded from the state files of the live sessions: with no roster there is nothing to fold.
      value: files ? formatCount(breaks.distinct) : '-',
      tone: files && breaks.distinct > 0 ? 'bad' : 'plain',
      title: 'requested effort, not applied',
      lines: !files
        ? [{ text: NOT_CHECKED }]
        : breaks.runs === 0
          ? [{ text: 'no runs' }]
          : [
              { text: `haiku in subagents ${breaks.haiku}, sonnet<high ${breaks.sonnetLow}, drift ${breaks.drift}` },
              { text: `drift checked on ${breaks.driftChecked} of ${breaks.runs} runs`, tone: 'plain' },
            ],
    },
    {
      label: 'Active lanes',
      value: reads.activeLanes ? formatCount(tiles.activeLanes) : '-',
      tone: 'plain',
      caption: reads.activeLanes ? undefined : NOT_CHECKED,
      lines: [],
      desktopOnly: true,
    },
    openPrsTile(tiles),
  ];
}

/**
 * Six tiles, in this order: Live, Needs Dave, Quota and spend, Rule breaks, Active lanes, Open PRs.
 * A phone shows the first four (Active lanes and Open PRs are `hidden sm:block`), each as label, number and one line: the grey header
 * and the other lines are `hidden sm:block` (card agentic-os-polish-1, fault 3). The label is always
 * the first child of a tile; the layout spec reads it there. Needs Dave is amber above zero, Rule breaks
 * is red above zero, Quota and spend is amber at 80% quota or a $150 session. Money here is an
 * estimate at API rates: the header says so.
 */
export function StatTiles({ tiles, databaseOk, reads = ALL_READ }: { tiles: StatTilesData; databaseOk: boolean; reads?: CoreReads }) {
  return (
    <div data-testid="stat-tiles" className="flex flex-wrap gap-2.5">
      {buildTiles(tiles, databaseOk, reads).map((item) => (
        <div
          key={item.label}
          data-testid="stat-tile"
          data-tone={item.tone === 'plain' ? undefined : item.tone}
          title={item.title}
          className={cn(
            'min-w-0 flex-[1_1_150px] rounded-md border bg-card px-3 py-1.5 sm:py-2.5',
            item.desktopOnly && 'hidden sm:block',
          )}
        >
          <div className="truncate text-xs text-muted-foreground">{item.label}</div>
          {item.header && (
            <div title={item.header.title} className="hidden break-words text-[11px] leading-[14px] text-muted-foreground sm:block">
              {item.header.text}
            </div>
          )}
          <div className="flex flex-nowrap items-baseline gap-x-2 sm:flex-wrap">
            <div
              data-testid="stat-tile-value"
              className={cn(
                'mt-0.5 shrink-0 text-xl font-bold leading-6 tabular-nums sm:text-[22px] sm:leading-7',
                item.tone === 'warn' && 'text-warn',
                item.tone === 'bad' && 'text-bad',
              )}
            >
              {item.value}
            </div>
            {item.caption && <div className="min-w-0 truncate text-xs text-muted-foreground sm:overflow-visible sm:whitespace-normal sm:break-words" title={item.caption}>{item.caption}</div>}
          </div>
          {item.lines.map((line, index) => (
            <div
              key={line.text}
              title={line.title ?? line.text}
              className={cn(
                'text-[11px] leading-[14px] text-muted-foreground',
                // Card agentic-os-polish-1, fault 3: a phone shows the first line on one row and no more; the rest stay in the page.
                index === 0 ? 'truncate sm:overflow-visible sm:whitespace-normal sm:break-words' : 'hidden break-words sm:block',
                line.tone === 'bad' && 'text-bad',
              )}
            >
              {line.text}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
