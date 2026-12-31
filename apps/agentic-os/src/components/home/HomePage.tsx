'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useLiveData } from '@/hooks/useLiveData';
import { LIST_NOW_MS, oldReading } from '@/lib/home-old';
import { findItem, footText, goneText, HOME_MENU, openItemAddress } from '@/lib/home-page';
import type { HomeAnswer, HomeItem as Item } from '@/lib/home-types';
import { cn } from '@/lib/utils';

import s from './Home.module.css';
import { HomeIndex } from './HomeIndex';
import { HomeItem } from './HomeItem';
import { HomeVoice, NoList } from './HomeVoice';

/**
 * The only client part of Home that polls (card app-home-page, look 4). Everything below gets plain data as props.
 *
 * The id of the open item lives in the address and nowhere else: a new list cannot close it, a reload opens it again, and Back closes it.
 */

/** After this many failed reads in a row the page says that the app does not answer. One lost read is no news. */
const FAILED_READS = 2;
/** While the server reads again, the page asks for the new list after this pause, and not after the 5 seconds of every other list. */
const ASK_AGAIN_MS = 1000;
const MINUTE_MS = 60_000;

export type OpenItem = (id: string, from: HTMLElement) => void;

/** The row that opened an item, or the row of the same item when the list was drawn again, or the sentence. */
function focusBack(opener: HTMLElement | null, id: string): void {
  const row = opener?.isConnected ? opener : document.querySelector<HTMLElement>(`[data-item="${CSS.escape(id)}"]`);
  (row ?? document.querySelector<HTMLElement>('[data-testid="home-say"]'))?.focus();
}

/**
 * The item of the address. An item that leaves the list while it is open keeps its last text, because Dave can be reading it. An id that no list of this
 * visit held has no text at all: then `item` is undefined, and the page says so in one line.
 *
 * `outdated`: the list of protected ids changed since that last text came. It passed an older mask only, so nothing may show it any more.
 */
function useShownItem(view: HomeAnswer, id: string | null): { item: Item | undefined; gone: boolean; outdated: boolean } {
  const found = id === null ? undefined : findItem(view, id);
  const [last, setLast] = useState(found && { item: found, since: view.masked_since });
  if (found !== last?.item && (found !== undefined || id === null)) setLast(found && { item: found, since: view.masked_since });
  const kept = found === undefined && last?.item.id === id ? last : undefined;
  const outdated = kept !== undefined && kept.since !== view.masked_since;
  return { item: found ?? (outdated ? undefined : kept?.item), gone: id !== null && found === undefined && !outdated, outdated };
}

/**
 * Opening adds ONE step to the history: a second item takes the place of the first one, so one Back always closes. The mark `homeItem` in the step says
 * that the page made it. Without the mark (the address was opened as it is) there is no step of ours to go back to.
 */
function goTo(id: string, isOpen: boolean): void {
  const ours = window.history.state?.homeItem === true;
  // Also a step of ours whose item is gone: the new item takes its place, or one Back would do nothing.
  if (isOpen || ours) return window.history.replaceState({ homeItem: ours }, '', openItemAddress(id));
  // An address with an item that is gone must not stay behind this step: the item can come back, and then Back and Close would open it.
  if (window.location.search) window.history.replaceState(null, '', window.location.pathname);
  window.history.pushState({ homeItem: true }, '', openItemAddress(id));
}

function useOpenItem(view: HomeAnswer) {
  const openId = useSearchParams().get('item') || null;
  const { item, gone, outdated } = useShownItem(view, openId);
  // Not the id of the address: that one can name an item that is gone, and then nothing is open.
  const shownId = item?.id ?? null;
  const isOpen = shownId !== null;
  const opener = useRef<HTMLElement | null>(null);
  const before = useRef(shownId);
  const leaving = useRef(false);

  const open = useCallback<OpenItem>((id, from) => {
    opener.current = from;
    goTo(id, isOpen);
  }, [isOpen]);

  const close = useCallback(() => {
    // A second Escape before the step back has landed would leave the page.
    if (leaving.current) return;
    if (window.history.state?.homeItem !== true) return window.history.replaceState(null, '', window.location.pathname);
    leaving.current = true;
    window.history.back();
  }, []);

  // An outdated text goes from the address too. The address is cleaned before the step back, so that Forward does not bring the old id again.
  useEffect(() => {
    if (!outdated) return;
    const ours = window.history.state?.homeItem === true;
    window.history.replaceState(null, '', window.location.pathname);
    // A Close can be on its way already: a second step back would leave the page.
    if (!ours || leaving.current) return;
    leaving.current = true;
    window.history.back();
  }, [outdated]);

  // The step back is done when the browser says so. The id is no sign of it: the step before can name the same item.
  useEffect(() => {
    const landed = () => { leaving.current = false; };
    window.addEventListener('popstate', landed);
    return () => window.removeEventListener('popstate', landed);
  }, []);

  useEffect(() => {
    if (shownId === null && before.current !== null) {
      focusBack(opener.current, before.current);
      opener.current = null;
    }
    before.current = shownId;
  }, [shownId]);

  return { item, gone, open, close };
}

/** The live hook draws the page once a second for its clock, so each part below takes only what it shows. */
const TopLine = memo(function TopLine() {
  return (
    <header className={s.top}>
      <span>Agentic OS</span>
      <button type="button" popoverTarget="home-menu">
        Menu
      </button>
      <nav id="home-menu" popover="auto" className={s.menu} aria-label="Parts of the app" data-testid="home-menu">
        {HOME_MENU.map(({ title, href }) => (
          <Link key={title} href={href} prefetch={false}>
            {title}
          </Link>
        ))}
      </nav>
    </header>
  );
});

const Book = memo(function Book({ view, stopped }: { view: HomeAnswer; stopped: boolean }) {
  const { item, gone, open, close } = useOpenItem(view);
  const line = gone ? goneText(view.problems, item?.source ?? null, view.reading_again) : null;
  return (
    <>
      <main className={s.book}>
        <div className={cn(s.voice, item && s.reading)}>
          <HomeVoice view={view} stopped={stopped} gone={item ? null : line} onOpen={open} />
          {item && <HomeItem item={item} gone={line} readAt={view.read_at} onClose={close} />}
        </div>
        <HomeIndex view={view} openId={item?.id ?? null} onOpen={open} />
      </main>
      <footer className={s.foot} data-testid="home-foot">
        {footText(view)}
      </footer>
    </>
  );
});

/**
 * The list as the screen may show it. `sinceMs`: the time since `list` came.
 *
 * A list that the screen shows already keeps its words up to LIST_NOW_MS, also when the server gives it again with a mark: else the sentence would jump at each
 * question on a busy computer. After that it gets the words of an old one, also when no answer comes at all (a phone that wakes up, a server that hangs).
 * The age counts in whole minutes in the new words, so the page is not drawn again each second.
 */
function useShownList(list: HomeAnswer | null, sinceMs: number): HomeAnswer | null {
  const [calm, setCalm] = useState(list);
  if (list !== calm && list !== null && !list.reading_again) setCalm(list);
  const ageMs = (list?.age_ms ?? 0) + sinceMs;
  const oldMs = ageMs > LIST_NOW_MS ? Math.floor(ageMs / MINUTE_MS) * MINUTE_MS : null;
  return useMemo(() => {
    if (list === null) return null;
    if (oldMs === null) return list.reading_again && calm?.read_at === list.read_at ? calm : list;
    return list.reading_again ? list : oldReading(list, Date.parse(list.read_at) + oldMs, 'unknown');
  }, [list, calm, oldMs]);
}

export function HomePage({ initial, failure }: { initial: HomeAnswer | null; failure: string | null }) {
  const { data: list, status, ageMs, consecutiveFailures, refresh } = useLiveData<HomeAnswer | null>({ endpoint: '/api/home', initialData: initial });
  const stopped = consecutiveFailures >= FAILED_READS;
  // The hook counts from its first answer. When none comes, the list of the server gets old all the same.
  const [noAnswer, setNoAnswer] = useState(false);
  const view = useShownList(list, ageMs ?? (noAnswer ? LIST_NOW_MS + 1 : 0));
  const hidden = status === 'paused';

  useEffect(() => {
    const late = setTimeout(() => setNoAnswer(true), LIST_NOW_MS);
    return () => clearTimeout(late);
  }, []);

  useEffect(() => {
    if (!list?.reading_again || hidden) return;
    const soon = setTimeout(refresh, ASK_AGAIN_MS);
    return () => clearTimeout(soon);
  }, [list, hidden, refresh]);

  return (
    <div className={s.page} data-testid="home-page">
      <TopLine />
      {view === null ? <NoList reason={failure} /> : <Book view={view} stopped={stopped} />}
    </div>
  );
}
