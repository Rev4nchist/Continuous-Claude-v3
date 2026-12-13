import { signals, type Session } from '../../lib/keel-types';
import s from './Keel.module.css';

export function SeatStrip({
  seat,
  selected,
  choose,
  run,
}: {
  seat?: Session;
  selected: string | null;
  choose: (id: string) => void;
  run: React.ReactNode;
}) {
  return (
    <div className={s.seat}>
      {seat ? (
        <button
          className={s.seatButton}
          data-session={seat.id}
          onClick={() => choose(seat.id)}
          aria-controls="keel-inspector"
          aria-pressed={seat.id === selected}
        >
          <span className={s.label}>Program Seat</span>
          <strong className={s.stateword}>
            {signals[seat.signal].label}
            {seat.blocked && seat.request ? ' · Blocked' : ''}
          </strong>
          <i className={s.slash} />
          <span className={s.note}>
            {seat.work.kind !== 'Doing' && seat.work.kind !== 'Unknown' && (
              <span className={s.role}>{seat.work.kind}</span>
            )}
            {seat.work.text}
          </span>
        </button>
      ) : (
        <div className={s.seatButton}>
          <span className={s.label}>Program Seat</span>
          <strong>Seat unconfirmed</strong>
        </div>
      )}
      <span className={s.run}>{run}</span>
    </div>
  );
}
