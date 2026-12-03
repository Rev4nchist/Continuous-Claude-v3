import type { HealthStrip as Strip } from '@/lib/health-strip';
import { cn } from '@/lib/utils';

/**
 * Card agentic-os-app-health: one strip, always on the home. The app process, the auto-start word, and each reader's last refresh
 * with a stale mark. A pure function of its props. It only reads: no click changes anything.
 */
export function HealthStrip({ health }: { health: Strip }) {
  const upText = health.app.upMin === null ? 'up' : `up ${health.app.upMin} min`;
  return (
    <section data-testid="health-strip" aria-label="App health" className="min-w-0 rounded-lg border bg-card p-3">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-xs">
        <span className="text-sm font-medium tracking-tight">App health</span>
        <span data-testid="health-app">
          <span aria-hidden className="mr-1.5 inline-block size-2 rounded-full bg-done" />
          App {upText}
        </span>
        <span data-testid="health-autostart" className={cn(health.autoStart === 'set' ? 'text-done' : 'text-muted-foreground')}>
          Auto-start: {health.autoStart}
        </span>
        <span
          data-testid="health-summary"
          className={cn('font-medium', health.staleCount === 0 ? 'text-done' : health.staleCount === null ? 'text-muted-foreground' : 'text-warn')}
        >
          Readers: {health.summary}
        </span>
      </div>
      <ul className="mt-2 flex flex-wrap gap-1.5">
        {health.readers.map((reader) => (
          <li
            key={reader.id}
            data-testid={`health-reader-${reader.id}`}
            data-stale={reader.stale ? 'true' : 'false'}
            data-status={reader.status}
            title={reader.detail}
            className={cn(
              'min-w-0 rounded-md border px-2 py-1 text-[0.6875rem] [overflow-wrap:anywhere]',
              reader.stale ? 'border-warn text-warn' : 'text-muted-foreground',
            )}
          >
            {reader.label.replace(/\s*\(.*\)$/, '')}
            {': '}
            {reader.stale ? 'stale' : 'fresh'}
            {/* Card agentic-os-polish-1, fault 5: a reader that did not answer well (degraded or error) shows its reason; its age would read as data age. */}
            {reader.status !== 'ok' && reader.detail !== ''
              ? `, ${reader.detail}`
              : reader.ageMin === null
                ? ''
                : `, ${reader.ageMin} min`}
          </li>
        ))}
      </ul>
    </section>
  );
}
