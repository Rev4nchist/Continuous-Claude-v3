import { cn } from '@/lib/utils';

export type ViewId = 'overview' | 'board' | 'work' | 'sessions' | 'seat' | 'flow' | 'spend';

type Tab = { id: string; label: string; tag: 'NEXT' | 'LATER' | null };

/** Mockup order. A tab with a tag is not built yet: it is a real disabled button. */
const TABS: Tab[] = [
  { id: 'overview', label: 'Overview', tag: null },
  { id: 'board', label: 'Board', tag: null },
  { id: 'work', label: 'Work', tag: null },
  { id: 'sessions', label: 'Sessions', tag: null },
  { id: 'seat', label: 'Seat', tag: null },
  { id: 'workflows', label: 'Workflows', tag: 'NEXT' },
  { id: 'flow', label: 'Flow', tag: null },
  { id: 'notes', label: 'Notes', tag: 'NEXT' },
  { id: 'spend', label: 'Spend', tag: null },
  { id: 'swarm', label: 'Swarm', tag: 'LATER' },
];

const isLive = (tab: Tab): tab is Tab & { id: ViewId } => tab.tag === null;

/**
 * The left half of the top strip: the mark and the view tabs. Pure props. Only Overview, Board,
 * Sessions, Seat, Flow and Spend work; the rest are disabled buttons (not focusable) with a NEXT or LATER tag. The active
 * tab has aria-current="page" and an underline. The `nav` has no box of its own: MissionControl draws
 * the strip around it and puts the live indicator on the right. One row on a phone (card agentic-os-polish-1, fault 2): the row scrolls inside
 * the nav, never the page. The brand and the tabs do not shrink.
 */
export function NavTabs({ view, onSelect }: { view: ViewId; onSelect: (view: ViewId) => void }) {
  const tabButton = (tab: Tab) => {
    const active = isLive(tab) && tab.id === view;
    return (
      <button
        key={tab.id}
        type="button"
        data-testid="nav-tab"
        data-tab={tab.id}
        disabled={!isLive(tab)}
        aria-current={active ? 'page' : undefined}
        onClick={isLive(tab) ? () => onSelect(tab.id) : undefined}
        className={cn(
          'flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 border-transparent px-2.5 py-2.5 text-xs transition-colors',
          active && 'border-doing text-foreground',
          !active && isLive(tab) && 'text-muted-foreground hover:text-foreground',
          !isLive(tab) && 'cursor-not-allowed text-[#5d6677]',
        )}
      >
        {tab.label}
        {tab.tag !== null && (
          <span
            data-testid="nav-tab-tag"
            className="rounded-[3px] border border-[var(--line2)] px-[5px] text-[0.625rem] tracking-[0.08em] text-[#7d8798]"
          >
            {tab.tag}
          </span>
        )}
      </button>
    );
  };
  // Card agentic-os-header (Dave's tap 2026-12-03): the three unbuilt tabs fold into one "Soon" menu. They stay real disabled
  // buttons in the page. Below 1024 px the menu opens inline in the row: the nav scrolls sideways there and would clip a popover.
  return (
    <nav
      data-testid="nav-tabs"
      aria-label="Views"
      className="flex min-w-0 flex-1 flex-nowrap items-center gap-x-1.5 overflow-x-auto lg:overflow-visible"
    >
      <span className="shrink-0 py-2.5 pr-3 text-xs font-bold">{'\u258c'}agentic-os</span>
      {TABS.filter(isLive).map(tabButton)}
      <details data-testid="nav-soon" className="group flex shrink-0 items-center lg:relative">
        <summary className="flex min-h-9 cursor-pointer list-none items-center gap-1 whitespace-nowrap px-2.5 text-xs text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
          Soon
          <span aria-hidden className="transition-transform group-open:rotate-90">{'\u203a'}</span>
        </summary>
        {/* From 1024 px the nav no longer scrolls, so the menu is a popover; below that it opens inline in the scrolling row. */}
        <div className="flex items-center gap-x-1.5 lg:absolute lg:left-0 lg:top-full lg:z-50 lg:min-w-44 lg:flex-col lg:items-stretch lg:gap-x-0 lg:rounded-md lg:border lg:bg-card lg:p-1 lg:shadow-lg">{TABS.filter((tab) => !isLive(tab)).map(tabButton)}</div>
      </details>
    </nav>
  );
}
