'use client';

import Link from 'next/link';
import { useState, useSyncExternalStore } from 'react';
import { useLiveData, type LiveData } from '@/hooks/useLiveData';
import { capture, chosen, endpointFor, inspect, members, type Frame, type Snapshot } from '../../lib/keel-model';
import {
  compareFrom,
  departures,
  initialHistory,
  interrupt,
  observe,
  tracks,
  type History,
} from '../../lib/keel-history';
import { age, ct } from '../../lib/keel-types';
import { Panel } from './Panel';
import { Evidence, Run, Sources, SourceOverview } from './Evidence';
import s from './Keel.module.css';

type Watch = { data: Snapshot; frame: Frame; history: History; announcement: string; cleared: Set<string> };
function receive(previous: Watch | null, data: Snapshot): Watch {
  const stamp = Date.parse(data.generatedAt);
  const frame = capture(previous?.frame ?? null, data, stamp);
  const before = previous?.history ?? initialHistory();
  const history = frame.coverage.state ? observe(before, frame.model, stamp) : interrupt(before, 'error');
  const cleared = new Set(previous?.cleared);
  let announcement = '';
  if (previous && frame.coverage.state) {
    const old = new Set(previous.frame.model.requests.map((row) => row.id));
    const incoming = frame.model.requests.filter((row) => !old.has(row.id));
    if (incoming.length) announcement = 'New requests · ' + incoming.map((row) => row.name).join(', ');
    for (const row of frame.model.requests) {
      old.delete(row.id);
      cleared.delete(row.id);
    }
    for (const id of old) cleared.add(id);
    for (const id of cleared) if (!history.entries.has(id)) cleared.delete(id);
  }
  return { data, frame, history, announcement, cleared };
}

function subscribe(tick: () => void) {
  const timer = setInterval(tick, 1_000);
  return () => clearInterval(timer);
}
const readClock = () => Math.floor(Date.now() / 1000) * 1000;
const noClock = () => () => {};
function firstSelection(frame: Frame) {
  return frame.model.requests[0]?.id ?? frame.model.builders[0]?.id ?? frame.model.seat?.id ?? null;
}
function mirror(id: string | null) {
  const url = new URL(location.href);
  if (url.pathname !== '/keel') return;
  if (id) url.searchParams.set('session', id);
  else url.searchParams.delete('session');
  history.replaceState(history.state, '', url);
}

/** The only owner of the existing read-only transport. */
export function KeelConsole({ initial, initialSession }: { initial: Snapshot; initialSession: string | null }) {
  // Undefined means this tab has never had a target. A deliberate empty filter
  // or an absent former selection must never redirect to a different builder.
  const [target, select] = useState<string | null | undefined>(
    () => initialSession ?? firstSelection(capture(null, initial, Date.parse(initial.generatedAt))) ?? undefined,
  );
  const selected = target ?? null;
  const live = useLiveData<Snapshot>({ endpoint: endpointFor(selected), initialData: initial });
  if (target === undefined && (live.data.cards.length || live.data.ready.length)) {
    const first = firstSelection(capture(null, live.data, Date.parse(live.data.generatedAt)));
    if (first) select(first);
  }
  function choose(id: string | null) {
    select(id);
    mirror(id);
  }
  return <Reading live={live} selected={selected} select={choose} />;
}

/** Synchronous snapshot transitions keep identity, roster and history on the same receipt. */
export function Reading({
  live,
  selected,
  select,
}: {
  live: LiveData<Snapshot>;
  selected: string | null;
  select: (id: string | null) => void;
}) {
  const { data, status, error, ageMs, refresh } = live;
  const stamp = Date.parse(data.generatedAt);
  // Once a poll succeeds, the live hook owns the only ticking clock.
  const clock = useSyncExternalStore(ageMs === null ? subscribe : noClock, readClock, () => stamp);
  const elapsed = ageMs ?? Math.max(0, clock - stamp);
  const now = stamp + elapsed;
  const stale = elapsed >= 15_000;
  const paused = status === 'paused';
  const [record, setRecord] = useState(() => receive(null, data));
  const [requested, setRequested] = useState<number | null>(null);
  if (data !== record.data) {
    const next = receive(record, data);
    setRecord(next);
    if (next.history.resumeAt !== null) setRequested(next.history.resumeAt);
  } else if (paused || stale || status === 'error') {
    const next = interrupt(record.history, paused ? 'hidden' : 'error');
    if (next !== record.history) setRecord({ ...record, history: next });
  }

  const { frame, history } = record;
  const returning = history.hidden && !paused;
  const marker = compareFrom(history, requested, now);
  const series = tracks(history, now);
  const departed = departures(history, now);
  const rosterMissing = !frame.coverage.roster;
  const stateMissing = !frame.coverage.state;
  const secondary = data.sources.filter((src) => src.status !== 'ok');
  const partial =
    stateMissing ||
    secondary.length > 0 ||
    data.seatFeed?.bay?.status !== 'ok' ||
    data.seatFeed?.seatWords?.status !== 'ok';
  const broken = status === 'error' || stale || rosterMissing;
  const health = paused
    ? 'Paused'
    : status === 'error'
      ? 'Failed'
      : returning
        ? 'Reconnecting'
        : stale
          ? 'Stale'
          : ageMs === null
            ? 'Awaiting refresh'
            : status === 'refreshing'
              ? 'Refreshing'
              : partial
                ? 'Partial'
                : 'Live';
  const ageLabel = ageMs === null ? '' : ' · ' + age(elapsed);
  const warning = paused
    ? 'Polling paused while this tab is hidden.'
    : status === 'error'
      ? 'Feed failed. ' +
        (error === 'no response in 15s' ? 'No response in 15 seconds. ' : '') +
        'Last snapshot at ' +
        ct(stamp, true) +
        ' CT.'
      : returning
        ? 'Reconnecting. Waiting for a new observation.'
        : stale
          ? 'Feed stale. Last snapshot at ' + ct(stamp, true) + ' CT.'
          : '';
  const sourceWarning = rosterMissing
    ? 'Roster unavailable. ' +
      (frame.rosterAt === null
        ? 'No healthy roster yet.'
        : 'Showing the roster from ' + ct(frame.rosterAt, true) + ' CT.')
    : stateMissing
      ? 'Task and request coverage incomplete. ' +
        (frame.stateAt === null
          ? 'No complete state read yet.'
          : 'Last complete state at ' + ct(frame.stateAt, true) + ' CT.')
      : '';
  const row = selected ? members(frame.model).get(selected) : undefined;
  const { detail, unavailable } = chosen(data, selected);
  const safeDetail = !stateMissing ? detail : null;
  const detailRow = row ? inspect(row, safeDetail) : departed.find((r) => r.id === selected);
  const note = !selected
    ? undefined
    : [
        record.cleared.has(selected) && 'Request cleared.',
        !row && !rosterMissing && 'Left live view.',
        row?.quiet && 'Quiet session.',
        !stateMissing && unavailable && 'Detail unavailable · ' + unavailable.reason + '.',
        !stateMissing && !unavailable && !detail && 'Loading selected detail…',
        stateMissing && 'Detail coverage incomplete.',
      ]
        .filter(Boolean)
        .join(' ');
  const active = detailRow && !detailRow.past ? detailRow : null;
  const breakReport = history.breakSummary;
  const label = history.first === null ? 'No observations' : 'Observed from ' + ct(marker.earliest, true) + ' CT';
  const alert =
    status === 'error'
      ? 'Feed unavailable.'
      : returning
        ? 'Reconnecting.'
        : stale
          ? 'Feed stale.'
          : rosterMissing
            ? 'Roster unavailable.'
            : stateMissing
              ? 'Task and request coverage incomplete.'
              : '';
  return (
    <Panel
      {...frame.model}
      departed={departed}
      series={series}
      now={now}
      mark={marker.at}
      onMark={setRequested}
      selected={selected}
      select={select}
      health={health + ageLabel}
      refresh={refresh}
      refreshDisabled={paused}
      controls
      partial={partial}
      failed={broken}
      rosterMissing={rosterMissing}
      liveWindow={data.active.windowMinutes}
      stateMissing={stateMissing}
      warning={(warning || sourceWarning) && [warning, sourceWarning].filter(Boolean).join(' ')}
      sources={<Sources data={data} frame={frame} now={now} />}
      run={<Run feed={data.seatFeed} now={now} />}
      announcement={alert || record.announcement}
      detailRow={detailRow}
      detailNote={note}
      evidence={active ? <Evidence row={active} detail={safeDetail} /> : !selected && <SourceOverview data={data} />}
      coverage={
        <>
          {label}
          {marker.clamped
            ? ' · Mark expired, moved to window start'
            : marker.beforeCoverage
              ? ' · Mark precedes coverage'
              : ''}
        </>
      }
      mainNote={
        breakReport && (
          <details className={s.notice}>
            <summary>
              Break · {ct(breakReport.start, true)} to {ct(breakReport.end, true)} CT · {breakReport.changes.length}{' '}
              net changes
            </summary>
            <p>Changed during gap. Time unknown.</p>
            {breakReport.changes.map((text, i) => (
              <p key={i}>{text}</p>
            ))}
          </details>
        )
      }
      footer={
        <>
          <span className={s.footerBrand}>KEEL　 /</span>
          <Link className={s.shellLink} prefetch={false} href="/">
            Fleet
          </Link>
          <span>{ct(stamp, true)} CT</span>
          <span>This tab only</span>
        </>
      }
    />
  );
}
