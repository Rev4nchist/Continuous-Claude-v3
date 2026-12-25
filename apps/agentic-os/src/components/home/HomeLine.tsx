'use client';

import { useState, type ReactNode } from 'react';

import { rowNote } from '@/lib/home-page';
import type { HomeItem } from '@/lib/home-types';
import { cn } from '@/lib/utils';

import s from './Home.module.css';
import type { OpenItem } from './HomePage';

/**
 * One line of the index and its fold, and the rows that open an item (card app-home-page, look 4).
 *
 * The state of a fold lives in its line, and a line keeps its place in the page by the key of its group or section: so a new list closes no fold.
 */

/** The small arrow at the end of a line: down opens a fold, right opens an item. */
export const Turn = () => <span className={s.turn} aria-hidden="true" />;

type RowProps = { readAt: string; openId: string | null; onOpen: OpenItem; now?: boolean };

/** A row that opens an item. `now`: it stands in the open, because Dave can act on it now. */
function Row({ item, readAt, openId, onOpen, now = false }: RowProps & { item: HomeItem }) {
  const note = rowNote(item, readAt);
  return (
    <button
      type="button"
      className={now ? s.now : s.row}
      data-testid={now ? 'home-now' : 'home-row'}
      data-item={item.id}
      aria-haspopup="dialog"
      aria-current={item.id === openId ? 'true' : undefined}
      onClick={(event) => onOpen(item.id, event.currentTarget)}
    >
      {item.kind === 'stall' && item.certainty === 'sure' && <span className={s.sure} aria-hidden="true" />}
      <span className={s.s}>{item.sentence}</span> {note !== null && <span className={s.m}>{note}</span>}
      {now && <Turn />}
    </button>
  );
}

export function Rows({ items, ...row }: RowProps & { items: HomeItem[] }) {
  return (
    <ul>
      {items.map((item) => (
        <li key={item.id}>
          <Row item={item} {...row} />
        </li>
      ))}
    </ul>
  );
}

/** A second fold inside the fold of a section: "3 old, please check". */
export function SmallFold({ id, name, children }: { id: string; name: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={s.go} aria-expanded={open} aria-controls={id} data-testid="home-toggle" onClick={() => setOpen(!open)}>
        {name}
        <Turn />
      </button>
      <div id={id} hidden={!open}>
        {open && children}
      </div>
    </>
  );
}

type LineProps = {
  id: string;
  name: string;
  /** What stands at the right. Null: the line has no number, so its name is a small label over the rows that stand open. */
  word: ReactNode;
  /** The test name of `word`. */
  wordName?: string;
  tone?: string;
  /** The rows that stand open, between the line and its fold. */
  between?: ReactNode;
  /** What the line opens. Without it the line is no button. */
  children?: ReactNode;
};

export function HomeLine({ id, name, word, wordName, tone, between, children }: LineProps) {
  const [open, setOpen] = useState(false);
  if (word === null && !between) return null;
  // The rows are the second child in each form, so they stay the same elements when the line gets or loses its number.
  if (word === null) return <><h2 className={s.label}>{name}</h2>{between}</>;
  const words = (
    <>
      <span className={s.name}>{name}</span> <span className={s.lead} aria-hidden="true" />{' '}
      <span className={cn(s.val, tone)} data-testid={wordName}>{word}</span>
    </>
  );
  if (!children) return <><h2 className={s.line}>{words}</h2>{between}</>;
  return (
    <>
      <h2>
        <button type="button" className={s.line} aria-expanded={open} aria-controls={id} data-testid="home-toggle" onClick={() => setOpen(!open)}>
          {words}
          <Turn />
        </button>
      </h2>
      {between}
      <div id={id} className={s.fold} hidden={!open}>
        {open && children}
      </div>
    </>
  );
}
