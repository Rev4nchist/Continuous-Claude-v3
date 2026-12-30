'use client';

import { memo, type ReactNode } from 'react';

import { ageText, asker, groupRows, groupTitle, groupWord, problemsText, questionHidden, readTime } from '@/lib/home-page';
import type { HomeAnswer, HomeItem, HomeView } from '@/lib/home-types';
import { cn } from '@/lib/utils';

import s from './Home.module.css';
import { HomeLine, Rows, Turn } from './HomeLine';
import type { OpenItem } from './HomePage';

/** The voice of the page: the sentence, what was not read, and the questions (card app-home-page, look 4). */

const HIDDEN_QUESTION = 'A question may be waiting in a session.';

/** The line for an item that the list does not hold. */
export const Gone = ({ text }: { text: string }) => (
  <p className={s.gone} data-testid="home-item-gone">
    {text}
  </p>
);

/** The red box: something can be wrong that no number shows. One box at most, whatever the reasons are. */
function Blind({ children }: { children: ReactNode }) {
  return (
    <div className={s.blind} role="status" data-testid="home-blind">
      <div>{children}</div>
    </div>
  );
}

function NotRead({ view, stopped }: { view: HomeAnswer; stopped: boolean }) {
  // An old list says so in its sentence, and that alone is no alarm. A problem is one: a source that was not read, or no new list for 30 seconds.
  const hidden = questionHidden(view.groups) && !(view.reading_again && view.problems.length === 0);
  const problems = problemsText(view.problems);
  const line = problems === null ? null : (
    <p className={s.missed} data-testid="home-problems">
      {problems}
    </p>
  );
  return (
    <>
      {(stopped || hidden) && (
        <Blind>
          {stopped && <p>{`This is the state of ${readTime(view.read_at)}. The app does not answer now.`}</p>}
          {hidden && <p>{HIDDEN_QUESTION}</p>}
          {hidden && line}
        </Blind>
      )}
      {!hidden && line}
    </>
  );
}

/** Who asks, in orange: the one colour of a question that needs Dave now. */
export function Asks({ item, readAt, children }: { item: HomeItem; readAt: string; children?: ReactNode }) {
  const age = ageText(item.since, item.since_at_least, readAt);
  return (
    <span className={s.who}>
      <b>{asker(item)}</b> {age !== null && <span className={s.age}>{age}</span>} {children}
    </span>
  );
}

function Question({ item, second, readAt, onOpen }: { item: HomeItem; second: boolean; readAt: string; onOpen: OpenItem }) {
  return (
    <button
      type="button"
      className={cn(s.ask, second && s.two)}
      data-testid="home-question"
      data-item={item.id}
      aria-haspopup="dialog"
      onClick={(event) => onOpen(item.id, event.currentTarget)}
    >
      <Asks item={item} readAt={readAt}>
        <Turn />
      </Asks>
      <span className={s.q}>{item.sentence}</span>
    </button>
  );
}

/** Two questions at most stand open. The line below them opens exactly the others. */
function Questions({ view, onOpen }: { view: HomeView; onOpen: OpenItem }) {
  const group = view.groups.find(({ key }) => key === 'question');
  if (!group || group.items.length === 0) return null;
  const { open, rest } = groupRows(group);
  return (
    <section className={s.slot} aria-label={groupTitle('question')}>
      {open.map((item, i) => (
        <Question key={item.id} item={item} second={i > 0} readAt={view.read_at} onOpen={onOpen} />
      ))}
      <HomeLine id="home-fold-question" name="More questions" word={rest.length > 0 ? <b>{groupWord(group, view.read_at)?.text}</b> : null}>
        {rest.length > 0 && <Rows items={rest} readAt={view.read_at} openId={null} onOpen={onOpen} />}
      </HomeLine>
    </section>
  );
}

type VoiceProps = {
  view: HomeAnswer;
  /** The app does not answer, so all of this is the state of the last good read. */
  stopped: boolean;
  /** The words for an address with an item that no list holds. Null: there is none. */
  gone: string | null;
  onOpen: OpenItem;
};

export const HomeVoice = memo(function HomeVoice({ view, stopped, gone, onOpen }: VoiceProps) {
  return (
    <>
      <h1 className={cn(s.say, stopped && s.dim)} aria-live="polite" tabIndex={-1} data-testid="home-say">
        {view.sentence}
      </h1>
      <NotRead view={view} stopped={stopped} />
      {gone !== null && <Gone text={gone} />}
      <Questions view={view} onOpen={onOpen} />
    </>
  );
});

/** The page with no list at all: the fixed text of the server, never an empty page that looks calm. */
export function NoList({ reason }: { reason: string | null }) {
  return (
    <main className={s.book}>
      <div className={s.voice}>
        <h1 className={s.say} data-testid="home-say">
          Home
        </h1>
        <Blind>
          <p>{HIDDEN_QUESTION}</p>
          <p className={s.missed}>{reason ?? 'the item list of Home could not be made'}</p>
        </Blind>
      </div>
    </main>
  );
}
