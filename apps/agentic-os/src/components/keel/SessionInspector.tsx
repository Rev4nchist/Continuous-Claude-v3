import { age, changes, ct, signals, type Session, type Series, type EventPoint } from '../../lib/keel-types';
import { PlanDial } from './Instruments';
import s from './Keel.module.css';

function EventLine({ event }: { event: EventPoint }) {
  return (
    <div className={s.delta}>
      <time dateTime={new Date(event.at).toISOString()} title={'Observed ' + ct(event.at, true) + ' CT'}>
        {ct(event.at)}
      </time>
      <span className={s.event}>
        {event.gap && <strong>Changed during gap. Time unknown. </strong>}
        {event.text}
      </span>
    </div>
  );
}
export function SessionInspector({
  row,
  label,
  series,
  now,
  mark,
  canStep,
  step,
  back,
  children,
  note,
}: {
  row?: Session;
  label: string;
  series?: Series;
  now: number;
  mark: number;
  canStep: boolean;
  step: (by: number) => void;
  back: () => void;
  children?: React.ReactNode;
  note?: string;
}) {
  const request = row?.request;
  const latest = changes(series, mark).reverse();
  const gaps = series?.gaps.filter((g) => g.end > mark) ?? [];
  const lastGap = gaps.at(-1);
  const precise = !!lastGap && ct(lastGap.start) === ct(lastGap.end);
  const context = row?.context ?? null;
  const requestHeading =
    request?.kind === 'decision'
      ? 'Decision required'
      : request?.kind === 'approval'
        ? 'Approval requested'
        : 'Your input requested';
  const heading = request
    ? requestHeading
    : row?.blocked
      ? 'Blocker'
      : row?.current
        ? 'Current step'
        : row?.work.kind === 'Unknown'
          ? 'Current work'
          : row?.work.kind;
  const message =
    request?.text ?? (row?.blocked ? (row.blocker ?? 'Blocking reason unknown.') : (row?.current ?? row?.work.text));
  return (
    <aside id="keel-inspector" className={s.inspector} aria-label="Selected session" tabIndex={-1}>
      <div className={s.head}>
        <span className={s.label + ' ' + s.c}>
          {label}
          {row && ' / ' + signals[row.signal].label}
        </span>
        <div className={s.arrows}>
          <button className={s.back} onClick={back} aria-label="Back to session list">
            List
          </button>
          <button disabled={!canStep} onClick={() => step(-1)} aria-label="Previous session">
            ↑
          </button>
          <button disabled={!canStep} onClick={() => step(1)} aria-label="Next session">
            ↓
          </button>
        </div>
      </div>
      {row ? (
        <div className={s.detail} key={row.id}>
          <div>
            <h2>{row.name}</h2>
            <div className={s.readout}>
              {[row.lanes[0], row.project, '#' + row.shortId].filter(Boolean).join(' · ')}
            </div>
            {note && <p className={s.inlineStatus}>{note}</p>}
            <div className={s.call + ' ' + s[signals[row.signal].tone]}>
              <div className={s.label}>{heading}</div>
              <p>{message}</p>
              {request ? (
                <small>
                  {request.source} · {request.count > 1 && request.count + ' open · '}Reply in the terminal
                </small>
              ) : row.blocked ? (
                <small>{row.blocker ? 'Blocked plan step' : 'Blocked status'} · Wait unknown</small>
              ) : (
                <small>
                  {row.signal === 'waiting'
                    ? 'Waiting status · No eligible request text'
                    : row.workSource || row.work.kind}{' '}
                  · {row.project}
                </small>
              )}
              {request?.recommendation && <p>Proposed action · {request.recommendation}</p>}
              {request && row.blocked && <p className={s.r}>Blocked · {row.blocker ?? 'Reason unknown'}</p>}
              {(request || row.blocked) &&
                message !== row.work.text &&
                !row.blocker &&
                row.work.kind !== 'Unknown' && (
                  <div className={s.tagline}>
                    <span className={s.role}>{row.work.kind}</span>
                    {row.work.text}
                  </div>
                )}
            </div>
          </div>
          <div className={s.gauge}>
            <div className={s.scope}>
              {row.plan ? <PlanDial {...row.plan} /> : <span className={s.dim}>No plan reported</span>}
            </div>
            <div className={s.facts}>
              <div>
                <span className={s.label}>Context used</span>
                <b>{context === null ? 'Unknown' : context + '%'}</b>
                {context !== null && (
                  <div className={s.progress}>
                    <i style={{ width: context + '%' }} />
                  </div>
                )}
              </div>
              <div>
                <span className={s.label}>Next step</span>
                <b>{row.next || 'Not reported'}</b>
              </div>
            </div>
          </div>
          <div>
            <div className={s.phase}>Since {ct(mark)} CT</div>
            {latest.length === 0 && (
              <p className={s.dim}>{series ? 'No observed changes.' : 'No observations available.'}</p>
            )}
            {latest.slice(0, 3).map((event) => (
              <EventLine key={event.at} event={event} />
            ))}
            {lastGap && (
              <p className={s.dim}>
                {gaps.length > 1 ? gaps.length + ' gaps · Latest' : 'Observation gap'} · {ct(lastGap.start, precise)}–
                {ct(lastGap.end, precise)} CT
              </p>
            )}
          </div>
          <details className={s.under}>
            <summary>Full observation log</summary>
            {series?.events.map((event) => <EventLine key={event.at} event={event} />)}
            {series?.gaps.map((g) => (
              <p key={g.start}>
                Missing observations from {ct(g.start, true)} to {ct(g.end, true)} CT.
              </p>
            ))}
            <p>State age · {row.stateAt === null ? 'Unknown' : age(now - row.stateAt)}</p>
          </details>
          {children}
        </div>
      ) : note ? (
        <div className={s.empty}>{note}</div>
      ) : (
        children
      )}
    </aside>
  );
}
