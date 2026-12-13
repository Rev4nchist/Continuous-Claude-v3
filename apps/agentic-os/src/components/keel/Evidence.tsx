import Link from 'next/link';
import type { SessionDetail } from '@/server/queries/mission-control';
import type { Frame, Snapshot } from '../../lib/keel-model';
import { age, ct, type Session } from '../../lib/keel-types';
import s from './Keel.module.css';

export function Run({ feed, now }: { feed: Snapshot['seatFeed']; now: number }) {
  if (feed?.bay?.status !== 'ok') return <>Run state unavailable</>;
  const run = feed.bay.open;
  return run ? (
    <>
      Heavy run　
      <strong>
        {run.kind} · {age(now - Date.parse(run.startedAt))}
      </strong>
    </>
  ) : (
    <>No open heavy run</>
  );
}
export function Sources({ data, frame, now }: { data: Snapshot; frame: Frame; now: number }) {
  const { seatFeed, waiting, coord } = data;
  const due = coord?.rows.filter((r) => r.kind === 'reminder') ?? [];
  return (
    <>
      <ul>
        {data.sources.map((src) => {
          const last = frame.healthyAt.get(src.id);
          return (
            <li key={src.id}>
              <strong className={src.status === 'ok' ? s.c : src.status === 'error' ? s.r : s.a}>{src.status}</strong>
              <div>
                {src.label}
                <small>{src.detail}</small>
                <small>
                  {last === undefined
                    ? 'No healthy read this tab'
                    : 'Last healthy ' + ct(last, true) + ' CT · ' + age(now - last) + ' ago'}
                </small>
              </div>
            </li>
          );
        })}
      </ul>
      <section>
        <details>
          <summary>Seat reports and heavy runs</summary>
          {seatFeed?.bay?.status === 'ok' ? (
            <>
              <p>
                <Run feed={seatFeed} now={now} />
              </p>
              <p>
                {seatFeed.bay.queueLabel} · {seatFeed.bay.queue.length}
              </p>
              <ol>
                {seatFeed.bay.queue.map((q) => (
                  <li key={q.lane}>
                    {q.lane} · {ct(Date.parse(q.goAt))} CT
                  </li>
                ))}
              </ol>
              <p>Slot order unknown.</p>
            </>
          ) : (
            <p>Run state unavailable</p>
          )}
          {seatFeed?.seatWords?.status === 'ok' ? (
            <>
              <p>Recent Seat reports</p>
              <ol>
                {seatFeed.seatWords.words.map((word, i) => (
                  <li key={i}>{word.text}</li>
                ))}
              </ol>
            </>
          ) : (
            <p>Seat reports unavailable</p>
          )}
        </details>
        <details>
          <summary>Other decisions, lane questions and reminders</summary>
          <p>Open decisions · {data.decisionsOpen ?? 'Not checked'}</p>
          {waiting?.groups.map((group) => (
            <div key={group.id}>
              <p>
                {group.title} · {group.checked ? group.items.length : 'Not checked'}
              </p>
              {group.checked && (
                <ol>
                  {group.items.map((item, i) => (
                    <li key={i}>
                      {item.title}
                      {item.recommended && <small>Suggested · {item.recommended}</small>}
                    </li>
                  ))}
                </ol>
              )}
            </div>
          ))}
          <p>Due reminders · {coord?.status === 'ok' ? due.length + (coord.truncated ? '+' : '') : 'Not checked'}</p>
          {coord?.status === 'ok' && (
            <ol>
              {due.map((r, i) => (
                <li key={i}>{r.text}</li>
              ))}
            </ol>
          )}
        </details>
      </section>
      <p>
        Snapshot · <time dateTime={data.generatedAt}>{ct(Date.parse(data.generatedAt), true)} CT</time> ·{' '}
        {data.generatedAt}
      </p>
      <p>
        Seen uses session activity. The state age measures the last state file. History starts when this tab opens.
      </p>
    </>
  );
}

// With an empty roster the inspector can still show verified inputs and Seat
// facts. Never use those reports to infer a holder, a session or an open ask.
export function SourceOverview({ data }: { data: Snapshot }) {
  const reports = data.seatFeed?.seatWords;
  const core: Record<string, string> = {
    database: 'Database',
    'active-sessions': 'Live roster',
    'state-files': 'Session files',
    'lane-registry': 'Lane registry',
  };
  const readers = data.sources.filter((source) => core[source.id] || source.status !== 'ok');
  return (
    <div className={s.overview}>
      <h2>Source status</h2>
      <div className={s.readout}>Snapshot · {ct(Date.parse(data.generatedAt), true)} CT</div>
      <dl>
        {readers.map((source) => (
          <div key={source.id}>
            <dt>{core[source.id] || source.label}</dt>
            <dd className={source.status === 'ok' ? s.c : source.status === 'error' ? s.r : s.a}>{source.status}</dd>
          </div>
        ))}
      </dl>
      <h3 className={s.label}>Recent Seat reports</h3>
      {reports?.status !== 'ok' ? (
        <p>Seat reports unavailable</p>
      ) : reports.words.length ? (
        <ol>
          {reports.words.slice(0, 3).map((word, i) => (
            <li key={i}>{word.text}</li>
          ))}
        </ol>
      ) : (
        <p>No recent reports</p>
      )}
    </div>
  );
}

export function Evidence({ row, detail }: { row: Session; detail: SessionDetail | null }) {
  return (
    <>
      <details className={s.under}>
        <summary>Plan, lanes and proof</summary>
        <p>{row.work.kind === 'Unknown' ? row.work.text : row.work.kind + ' · ' + row.work.text}</p>
        {detail?.goal && detail.goal !== row.work.text && <p>Goal · {detail.goal}</p>}
        <p>Held lanes · {row.lanes.join(', ') || 'None reported'}</p>
        <p>Wait unknown</p>
        {detail && (
          <>
            <p>Plan source · {detail.planSource}</p>
            <ol>
              {detail.steps
                .filter((step) => step.status !== 'done')
                .map((step, i) => (
                  <li key={i}>
                    {step.status} · {step.text}
                  </li>
                ))}
            </ol>
            {detail.planMore > 0 && <p>{detail.planMore} further steps outside this detail.</p>}
          </>
        )}
        {row.plan && <p>Completed without proof · {row.plan.unproven}</p>}
        {detail && (
          <ol>
            {detail.done.map((item, i) => (
              <li key={i}>
                {item.text} · {item.proof?.artifact || 'Proof unavailable'}
              </li>
            ))}
          </ol>
        )}
        <Link prefetch={false} href={'/?view=sessions&session=' + encodeURIComponent(row.id)}>
          Open this session in Fleet
        </Link>
      </details>
      {detail && (
        <details className={s.under}>
          <summary>Tools and past decisions</summary>
          <p>{detail.step ? detail.step.tool + ' · ' + detail.step.label : 'No running tool reported'}</p>
          {detail.agents.map((agent, i) => (
            <p key={i}>
              {agent.type} · {agent.status} · {agent.description}
            </p>
          ))}
          {detail.decisions.map((item, i) => (
            <p key={i}>
              {item.by} · {item.text}
            </p>
          ))}
          {!detail.decisions.length && <p>No recorded decisions.</p>}
        </details>
      )}
    </>
  );
}
