import { useId } from 'react';
import { ct, signals, WINDOW, type Series, type Signal } from '../../lib/keel-types';
import s from './Keel.module.css';

function tip(signal: Signal) {
  switch (signal) {
    case 'request':
      return 'M-5 0 0-5 5 0 0 5Z';
    case 'blocked':
      return 'M-4 -4h3v8h-3zM1 -4h3v8h-3z';
    case 'working':
      return 'M-4 -4 4 0 -4 4Z';
    default:
      return 'M-3 -3h6v6h-6z';
  }
}

export function ObservationTrack({ series, now, mark }: { series?: Series; now: number; mark: number }) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const x = (at: number) => Math.max(0, Math.min(300, 300 * (1 - (now - at) / WINDOW)));
  const events = series?.events ?? [];
  const gaps = series?.gaps ?? [];
  const recent = events.filter((e) => e.at > mark && !e.baseline);
  const last = events.at(-1);
  const until = series?.until ?? now;
  return (
    <span className={s.trail}>
      <span className={s.visuallyHidden}>
        {last
          ? 'Observed from ' + ct(Math.max(now - WINDOW, events[0].at)) + ' to ' + ct(until) + ' CT. '
          : 'No observations. '}
        {recent.length} changes since mark. {gaps.map((g) => 'Gap ' + ct(g.start) + ' to ' + ct(g.end) + ' CT. ')}
      </span>
      <svg viewBox="0 0 300 46" preserveAspectRatio="none" aria-hidden="true">
        {gaps.length > 0 && (
          <defs>
            <pattern
              id={'gap' + id}
              width="6"
              height="46"
              patternUnits="userSpaceOnUse"
              patternTransform="skewX(-18)"
            >
              <rect width="6" height="46" fill="#0e1a23" />
              <path d="M3 5v36" stroke="#607a87" />
            </pattern>
          </defs>
        )}
        {events.map((event, i) => {
          const { color, y } = signals[event.signal];
          const next = events[i + 1];
          const end = next?.at ?? until;
          if (end < now - WINDOW || event.at > now) return null;
          const x1 = x(event.at),
            x2 = x(end);
          const changeY = next && !next.gap && x2 > x1 ? ' L' + x2 + ' ' + signals[next.signal].y : '';
          const lineTo = changeY ? Math.max(x1, x2 - 7) : x2;
          return (
            <g key={event.at + '-' + i}>
              <path
                d={'M' + x1 + ' ' + y + ' H' + lineTo + changeY}
                stroke={color}
                opacity={end <= mark ? 0.47 : 0.95}
                strokeWidth="1.7"
                fill="none"
              />
              {!event.baseline && event.at >= now - WINDOW && (
                <path d={'M' + x1 + ' ' + (y - 4) + 'v8'} stroke={color} strokeWidth="2.5" />
              )}
            </g>
          );
        })}
        {gaps.map((g, i) => {
          const width = x(g.end) - x(g.start);
          return (
            <g key={i}>
              <rect x={x(g.start)} width={width} height="46" fill={'url(#gap' + id + ')'} />
              {width < 5 && (
                <path d={'M' + x(g.start) + ' 38l' + width + ' -30'} stroke="#9bb1bf" strokeDasharray="3 3" />
              )}
            </g>
          );
        })}
        {last && until >= now - WINDOW && (
          <path
            transform={'translate(' + Math.max(5, x(until) - 5) + ' ' + signals[last.signal].y + ')'}
            d={tip(last.signal)}
            fill={signals[last.signal].color}
          />
        )}
      </svg>
      <span className={s.cursor} style={{ left: x(mark) / 3 + '%' }} />
    </span>
  );
}
