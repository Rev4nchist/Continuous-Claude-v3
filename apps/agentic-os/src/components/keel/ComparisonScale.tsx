import { age, ct, markerSeconds, WINDOW } from '../../lib/keel-types';
import s from './Keel.module.css';

export function ComparisonScale({ now, mark, onMark }: { now: number; mark: number; onMark: (at: number) => void }) {
  const start = now - WINDOW;
  return (
    <div className={s.scale}>
      <div className={s.ticks} aria-hidden="true">
        <span>−30m</span>
        <span>−15</span>
        <span>Now</span>
      </div>
      <input
        id="keel-mark"
        type="range"
        min={0}
        max={WINDOW / 1000}
        step={1}
        value={markerSeconds(now, mark)}
        aria-label="Comparison minute on the last 30 minutes"
        aria-valuetext={ct(mark, true) + ' Central, ' + age(now - mark) + ' ago'}
        onKeyDown={(event) => {
          if (event.ctrlKey || event.metaKey || event.altKey) return;
          // Home and End must move the absolute mark even when the browser
          // would suppress a change event for the current range value.
          if (event.key === 'Home' || event.key === 'End') {
            event.preventDefault();
            onMark(event.key === 'Home' ? start : now);
            return;
          }
          const step = ['ArrowLeft', 'ArrowDown'].includes(event.key)
            ? -1
            : ['ArrowRight', 'ArrowUp'].includes(event.key)
              ? 1
              : 0;
          if (!step) return;
          event.preventDefault();
          onMark(Math.max(start, Math.min(now, mark + step * (event.shiftKey ? 1000 : 60000))));
        }}
        onChange={(event) => onMark(start + Number(event.target.value) * 1000)}
      />
    </div>
  );
}
