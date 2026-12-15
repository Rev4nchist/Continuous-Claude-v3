import { age, changes, signals, two, type Session, type Series } from '../../lib/keel-types';
import { ComparisonScale } from './ComparisonScale';
import { ObservationTrack } from './ObservationTrack';
import s from './Keel.module.css';

export function SessionPlot({
  rows,
  ids,
  selected,
  series,
  now,
  mark,
  onMark,
  onSelect,
  compact,
  empty,
}: {
  rows: Session[];
  ids: string[];
  selected: string | null;
  series: Map<string, Series>;
  now: number;
  mark: number;
  onMark: (at: number) => void;
  onSelect: (id: string) => void;
  compact: boolean;
  empty: React.ReactNode;
}) {
  return (
    <>
      <div className={s.plot}>
        <i className={s.cap} />
        <div className={s.hdr}>
          <span className={s.label}>Session</span>
          <span className={s.label}>Current work</span>
          <ComparisonScale now={now} mark={mark} onMark={onMark} />
          <span className={s.label}>Seen</span>
        </div>
        <div
          data-testid="rows"
          className={[s.rowList, rows.length > 6 ? s.tall : '', compact ? s.short : ''].join(' ')}
        >
          {!rows.length && <div className={s.empty}>{empty}</div>}
          {rows.map((row) => {
            const sig = signals[row.signal];
            const trace = series.get(row.id);
            const delta = changes(trace, mark).length > 0;
            const number = ids.indexOf(row.id) + 1;
            const seen = row.seen === null ? '—' : age(now - row.seen);
            return (
              <button
                type="button"
                key={row.id}
                data-session={row.id}
                aria-controls="keel-inspector"
                aria-pressed={selected === row.id}
                onClick={() => onSelect(row.id)}
                className={s.track}
              >
                <span className={s.ident}>
                  <span className={s.index}>{number ? two(number) : '··'}</span>
                  <span>
                    <span className={s.name}>{row.name}</span>
                    <span className={s.stacked}>
                      <span className={s.state + ' ' + s[sig.tone]}>
                        <i />
                        {sig.label}
                      </span>
                      {row.blocked && row.signal !== 'blocked' && (
                        <span className={s.state + ' ' + s.r}>
                          <i />
                          Blocked
                        </span>
                      )}
                      {row.quiet && <span className={s.state + ' ' + s.dim}>Quiet</span>}
                    </span>
                  </span>
                </span>
                <span className={s.task}>
                  <span className={s.line}>
                    {row.work.kind !== 'Unknown' && (
                      <span className={s.role} data-kind={row.work.kind}>
                        {row.work.kind}
                      </span>
                    )}
                    {row.work.text}
                  </span>
                </span>
                <ObservationTrack series={trace} now={now} mark={mark} />
                <span
                  className={[s.age, s.mono, delta ? s.changed : ''].join(' ')}
                  aria-label={
                    (row.seen === null ? 'Seen unknown' : 'Seen ' + seen + ' ago') +
                    (delta ? ', changed since mark' : '')
                  }
                >
                  {seen}
                </span>
              </button>
            );
          })}
        </div>
      </div>
      <div className={s.legend}>
        <span className={s.key}>
          <i className={s.c} />
          Working
        </span>
        <span className={s.key}>
          <i className={s.a} />
          Needs you
        </span>
        <span className={s.key}>
          <i className={s.r} />
          Blocked
        </span>
        <span className={s.key}>
          <span className={s.hatch} />
          Gap
        </span>
        <span className={s.key + ' ' + s.c}>Δ Changed since mark</span>
      </div>
    </>
  );
}
