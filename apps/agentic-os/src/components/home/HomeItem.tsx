'use client';

import Link from 'next/link';
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';

import { ageText, groupTitle, itemAddress, itemFacts, itemLinkText } from '@/lib/home-page';
import type { HomeItem as Item } from '@/lib/home-types';
import { cn } from '@/lib/utils';

import s from './Home.module.css';
import { Asks, Gone } from './HomeVoice';

/**
 * An open item (card app-home-page, look 4). Phone: a sheet from the bottom, over the page. From 960 px up it stands in the place of the question.
 *
 * It only reads: no field, no button that answers. Every text is text: nothing in it becomes a link or markup. The one link has an address that code made
 * from a reference of an exact form (home-page.ts).
 */

/** The same width as in Home.module.css, part 10. */
const WIDE = '(min-width: 960px)';
function onWidth(change: () => void): () => void {
  const query = window.matchMedia(WIDE);
  query.addEventListener('change', change);
  return () => query.removeEventListener('change', change);
}
/** Null on the server and in the first draw: nobody knows the width there, and a guess would show the item in the wrong form for a moment. */
const useWide = (): boolean | null => useSyncExternalStore<boolean | null>(onWidth, () => window.matchMedia(WIDE).matches, () => null);

/** Escape closes an item that stands in the page. The browser does that by itself only for a sheet. An open menu takes the key first. */
function useEscape(on: boolean, onClose: () => void): void {
  useEffect(() => {
    if (!on) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector(':popover-open')) onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [on, onClose]);
}

function ItemLink({ item }: { item: Item }) {
  const address = itemAddress(item);
  if (address === null) return null;
  const shared = { className: s.go, href: address.href, 'data-testid': 'home-item-link' };
  if (!address.external) return <Link {...shared} prefetch={false}>{itemLinkText(item)}</Link>;
  return <a {...shared} target="_blank" rel="noopener noreferrer">{`${itemLinkText(item)}, in a new tab`}</a>;
}

function Details({ item, readAt }: { item: Item; readAt: string }) {
  return (
    <>
      {item.detail !== null && item.detail !== item.sentence && <p className={s.full}>{item.detail}</p>}
      <dl>
        {itemFacts(item, readAt).map(({ name, text }) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{text}</dd>
          </div>
        ))}
      </dl>
      <ItemLink item={item} />
    </>
  );
}

function Head({ item, readAt }: { item: Item; readAt: string }) {
  if (item.kind === 'question') return <Asks item={item} readAt={readAt} />;
  return <span>{[groupTitle(item.kind), ageText(item.since, item.since_at_least, readAt)].filter(Boolean).join(', ')}</span>;
}

type ItemProps = {
  item: Item;
  /** The item left the list while it was open. Its last text stays, and one line says so. */
  gone: boolean;
  readAt: string;
  onClose: () => void;
};

/** Opens the pane in its form once, and gives the focus to the title. A new list with the same item does not move the focus. */
function usePane(id: string, sheet: boolean, onClose: () => void) {
  const pane = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    if (pane.current?.open) return;
    if (sheet) pane.current?.showModal();
    else pane.current?.show();
  }, [sheet]);
  useEffect(() => title.current?.focus(), [id]);
  useEscape(!sheet, onClose);
  return { pane, title };
}

function Pane({ item, gone, readAt, sheet, onClose }: ItemProps & { sheet: boolean }) {
  const { pane, title } = usePane(item.id, sheet, onClose);
  // The server cut the sentence, and the whole text stands right below it: two rows of the title are enough.
  const cut = item.sentence.endsWith('\u2026') && item.detail !== null;
  return (
    <dialog
      ref={pane}
      className={s.item}
      aria-labelledby="home-item-title"
      data-testid="home-item"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClose={onClose}
      onClick={(event) => { if (sheet && event.target === event.currentTarget) onClose(); }}
    >
      <div className={s.in}>
        <div className={s.bar}>
          <Head item={item} readAt={readAt} />
          <button type="button" className={s.shut} data-testid="home-item-close" onClick={onClose}>Close</button>
        </div>
        {gone && <Gone />}
        <h2 ref={title} id="home-item-title" className={cn(cut && s.cut)} tabIndex={-1} data-testid="home-item-title">
          {item.sentence}
        </h2>
        <Details item={item} readAt={readAt} />
      </div>
    </dialog>
  );
}

export function HomeItem(props: ItemProps) {
  const wide = useWide();
  if (wide === null) return null;
  // The key makes a new element when the screen turns: an open dialog cannot change between a sheet and a part of the page.
  return <Pane key={wide ? 'page' : 'sheet'} sheet={!wide} {...props} />;
}
