import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { age, changes, ct, two, WINDOW, type Series, type Session } from '../../lib/keel-types';
import { Mark } from './Instruments';
import { SeatStrip } from './SeatStrip';
import { SessionPlot } from './SessionPlot';
import { SessionInspector } from './SessionInspector';
import s from './Keel.module.css';

type Tab = 'all' | 'requests' | 'blocked' | 'changed';
export type PanelProps = {
  builders: Session[];
  seat?: Session;
  requests: Session[];
  departed?: Session[];
  now: number;
  mark: number;
  onMark: (at: number) => void;
  series: Map<string, Series>;
  selected: string | null;
  select: (id: string | null) => void;
  health: string;
  failed?: boolean;
  warning?: React.ReactNode;
  sources: React.ReactNode;
  run: React.ReactNode;
  refresh: () => void;
  refreshLabel?: string;
  footer: React.ReactNode;
  evidence?: React.ReactNode;
  detailNote?: string;
  rosterMissing?: boolean;
  liveWindow: number;
  stateMissing?: boolean;
  detailRow?: Session;
  announcement?: string;
  mainNote?: React.ReactNode;
  controls?: boolean;
  coverage?: React.ReactNode;
  refreshDisabled?: boolean;
  partial?: boolean;
};
export function Panel(p: PanelProps) {
  const [tab, setTab] = useState<Tab>('all');
  const [sources, setSources] = useState(false);
  const [query, setQuery] = useState('');
  const [compact, setCompact] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const focused = useRef<HTMLElement | null>(null);
  const { builders, seat, requests, selected, select, mark, now, series } = p;
  const ids = builders.map((b) => b.id);
  const all = [
    ...builders,
    ...(seat ? [seat] : []),
    ...requests.filter((r) => !ids.includes(r.id) && seat?.id !== r.id),
  ];
  const known = [...all, ...(p.departed ?? []).filter((old) => !all.some((row) => row.id === old.id))];
  const byTab = {
    all: builders,
    requests,
    blocked: all.filter((row) => row.blocked),
    changed: known.filter((row) => changes(series.get(row.id), mark).length > 0),
  };
  const tabs = [
    ['all', 'Sessions', s.c],
    ['requests', 'Needs you', s.a],
    ['blocked', 'Blocked', s.r],
    ['changed', 'Changed', s.c],
  ] as const;
  const needle = query.trim().toLocaleLowerCase('en-US');
  const matches = (row: Session) =>
    [row.name, row.project, row.shortId, ...row.lanes].some((v) => v.toLocaleLowerCase('en-US').includes(needle));
  const rows = needle ? byTab[tab].filter(matches) : byTab[tab];
  const active = p.detailRow?.id === selected ? p.detailRow : known.find((r) => r.id === selected);
  const number = selected === null ? 0 : ids.indexOf(selected) + 1;
  function focus(id: string | null) {
    const targets = Array.from(document.querySelectorAll<HTMLElement>('[data-session]'));
    const target =
      targets.find((b) => b.dataset.session === id && b.closest('[data-testid="rows"]')) ??
      targets.find((b) => b.dataset.session === id) ??
      document.querySelector<HTMLElement>('[data-tab=all]');
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'nearest' });
  }
  function choose(id: string) {
    select(id);
    const panel = document.getElementById('keel-inspector');
    if (panel) panel.scrollTop = 0;
    if (matchMedia('(max-width:1060px)').matches) {
      requestAnimationFrame(() => {
        const panel = document.getElementById('keel-inspector');
        panel?.focus({ preventScroll: true });
        panel?.scrollIntoView({ block: 'start' });
      });
    }
  }
  function apply(next: Tab) {
    setTab(next);
    setQuery('');
    const list = byTab[next];
    const nextId = next !== 'requests' && list.some((row) => row.id === selected) ? selected : (list[0]?.id ?? null);
    select(nextId);
    return nextId;
  }
  function step(dir: number, moveFocus = false) {
    if (!rows.length) return;
    const i = rows.findIndex((row) => row.id === selected);
    const id = rows[i < 0 ? (dir > 0 ? 0 : rows.length - 1) : (i + rows.length + dir) % rows.length].id;
    select(id);
    const panel = document.getElementById('keel-inspector');
    if (panel) panel.scrollTop = 0;
    if (moveFocus) requestAnimationFrame(() => focus(id));
  }
  useLayoutEffect(() => {
    if (focused.current && !focused.current.isConnected && document.activeElement === document.body) {
      document.getElementById('keel-inspector')?.focus({ preventScroll: true });
    }
  });
  useEffect(() => {
    function key(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      if (
        e.defaultPrevented ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        target?.isContentEditable ||
        target?.closest('input,select,textarea,[role="textbox"]')
      )
        return;
      const k = e.key.toLowerCase();
      if (k === 'j' || k === 'k') step(k === 'j' ? 1 : -1, true);
      else if (k === 'a' || k === 'escape') {
        const id = apply(k === 'a' ? 'requests' : 'all');
        requestAnimationFrame(() => focus(id));
      } else if (k === 'enter' && active && !target?.closest('button,a,summary')) choose(active.id);
      else return;
      e.preventDefault();
    }
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  });
  return (
    <main
      className={s.shell}
      onFocusCapture={(event) => {
        focused.current = event.target;
      }}
    >
      <header className={s.top}>
        <div className={s.identity}>
          <h1>
            <Mark />
            <span className={s.visuallyHidden}>KEEL</span>
          </h1>
          <span className={s.label + ' ' + s.dim}>Session control</span>
        </div>
        <div className={s.meta}>
          <span className={s.clock}>
            {ct(now)} <span className={s.dim}>CT</span>
          </span>
          <button
            className={s.pill + ' ' + (p.failed ? s.r : p.partial ? s.a : s.c)}
            aria-expanded={sources}
            aria-controls="keel-sources"
            onClick={() => setSources(!sources)}
            title="Feed sources"
          >
            <span className={s.visuallyHidden}>Feed sources · </span>
            {p.health}
          </button>
          <button type="button" className={s.smallbtn} onClick={p.refresh} disabled={p.refreshDisabled}>
            <svg viewBox="0 0 18 18" stroke="currentColor" strokeWidth="2" fill="none" aria-hidden="true">
              <path d="M2 15V11m4 4V8m4 7V5m4 10V2" />
            </svg>
            {p.refreshLabel ?? 'Refresh'}
          </button>
        </div>
      </header>
      {p.warning && <div className={s.loss}>{p.warning}</div>}
      <section id="keel-sources" aria-label="Feed sources" className={s.sourceList} hidden={!sources}>
        {p.sources}
      </section>
      <SeatStrip seat={seat} selected={selected} choose={choose} run={p.run} />
      {p.mainNote}
      <div className={s.layout}>
        <section className={s.primary} aria-label="Session watch">
          <div className={s.toolbar}>
            <nav className={s.tabs} aria-label="Filter sessions">
              {tabs.map(([key, name, tone]) => (
                <button key={key} data-tab={key} aria-pressed={key === tab} onClick={() => apply(key)}>
                  {name}
                  <b className={tone}>
                    {(p.rosterMissing || (key !== 'all' && p.stateMissing)) && !byTab[key].length
                      ? '—'
                      : two(byTab[key].length)}
                  </b>
                </button>
              ))}
            </nav>
            <label className={s.compare} htmlFor="keel-mark">
              Compare from <b className={s.since}>{ct(mark)} CT</b>
              {p.controls && <span>{age(now - mark)} ago</span>}
            </label>
          </div>
          {p.controls && (
            <div className={s.plotTools}>
              {showSearch || builders.length > 6 || needle ? (
                <input
                  ref={search}
                  className={s.search}
                  type="search"
                  autoComplete="off"
                  value={query}
                  aria-label="Find a name, project or lane"
                  placeholder="Name, project or lane"
                  onFocus={() => setShowSearch(true)}
                  onChange={(e) => setQuery(e.target.value)}
                />
              ) : (
                <button
                  className={s.tool}
                  onClick={() => {
                    setShowSearch(true);
                    requestAnimationFrame(() => search.current?.focus());
                  }}
                >
                  Search
                </button>
              )}
              {needle && (
                <button
                  className={s.tool}
                  onClick={() => {
                    setQuery('');
                    search.current?.focus();
                  }}
                >
                  Clear · {byTab[tab].length - rows.length} hidden
                </button>
              )}
              <button className={s.tool} aria-pressed={compact} onClick={() => setCompact(!compact)}>
                Compact
              </button>
              <span className={s.coverage}>{p.coverage}</span>
              <button className={s.tool} onClick={() => p.onMark(now)}>
                Set mark now
              </button>
            </div>
          )}
          <SessionPlot
            ids={ids}
            rows={rows}
            selected={selected}
            onSelect={choose}
            compact={compact}
            now={now}
            mark={mark}
            onMark={p.onMark}
            series={series}
            empty={
              needle ? (
                'No matches. Clear search to restore the list.'
              ) : p.rosterMissing ? (
                'Roster unavailable'
              ) : p.stateMissing && tab !== 'all' ? (
                'Coverage incomplete.'
              ) : tab === 'all' ? (
                <div className={s.watch}>
                  <div className={s.watchText}>
                    <span className={s.label}>Live window　/　{p.liveWindow} min</span>
                    <h2>{seat ? 'No live builders' : 'No live sessions'}</h2>
                    <p>Agentic OS lists builders with recent activity. New sessions appear here on refresh.</p>
                    {requests.length > 0 && (
                      <button className={s.tool} onClick={() => apply('requests')}>
                        View requests · {two(requests.length)}
                      </button>
                    )}
                  </div>
                  <div className={s.watchGrid} aria-hidden="true">
                    <i className={s.cursor} style={{ left: 100 * (1 - (now - mark) / WINDOW) + '%' }} />
                  </div>
                </div>
              ) : tab === 'changed' ? (
                'No changes after this mark. Move the marker earlier or choose Sessions.'
              ) : (
                'No matching sessions.'
              )
            }
          />
        </section>
        <SessionInspector
          row={active}
          label={number ? 'Track ' + two(number) : seat && seat.id === selected ? 'Program Seat' : 'Inspector'}
          series={selected ? series.get(selected) : undefined}
          now={now}
          mark={mark}
          canStep={rows.length > 1}
          step={step}
          back={() => focus(selected)}
          note={p.detailNote}
        >
          {p.evidence}
        </SessionInspector>
      </div>
      <div className={s.visuallyHidden} role="status">
        {active ? active.name + ', selected' : 'No session selected'}
      </div>
      <div className={s.visuallyHidden} aria-live="polite" aria-atomic="true">
        {p.announcement}
      </div>
      <footer>
        <span>
          <i className={s.flag} />
          {p.footer}
        </span>
        <span>J K　 Select　 ·　 A　 Requests　 ·　 Esc　 All</span>
      </footer>
    </main>
  );
}
