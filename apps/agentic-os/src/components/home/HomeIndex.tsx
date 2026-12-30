'use client';

import Link from 'next/link';
import { memo } from 'react';

import { dataAge, groupRows, groupWord, indexLines, lineParts, sectionAddress, sectionRows, sectionTitle, type IndexLine } from '@/lib/home-page';
import type { HomeAnswer, HomeSection } from '@/lib/home-types';
import { cn } from '@/lib/utils';

import s from './Home.module.css';
import { HomeLine, Rows, SmallFold } from './HomeLine';
import type { OpenItem } from './HomePage';

/** The contents page of the book (card app-home-page, look 4): the groups of what is due, then one line for each section. */

type Shared = { view: HomeAnswer; openId: string | null; onOpen: OpenItem };

function Group({ line: { groups, title }, view, openId, onOpen }: Shared & { line: IndexLine }) {
  const { open, rest } = groupRows(groups[0]);
  const word = groupWord(groups[0], view.read_at, view.reading_again);
  const unknown = word?.kind === 'not_checked' || word?.kind === 'part';
  const rows = { readAt: view.read_at, openId, onOpen };
  return (
    <div className={cn(open.length > 0 && s.has)} data-testid="home-group" data-group={groups.map(({ key }) => key).join(' ')}>
      <HomeLine
        id={`home-fold-${groups[0].key}`}
        name={title}
        word={word?.text ?? null}
        wordName="home-group-word"
        tone={unknown ? s.nc : undefined}
        between={open.length > 0 && <Rows items={open} now {...rows} />}
      >
        {rest.length > 0 && <Rows items={rest} {...rows} />}
      </HomeLine>
    </div>
  );
}

/** The words of a section. Bright only for what no group above says: the spend warning. */
function SectionWords({ section }: { section: HomeSection }) {
  const [head, tail] = lineParts(section);
  if (tail === null) return section.state === 'stall' && section.items.length === 0 ? <b>{head}</b> : head;
  return (
    <>
      <span>{head}</span>
      <span className={s.tail}>
        <span>, </span>
        {tail}
      </span>
    </>
  );
}

function SectionFold({ section, view, openId, onOpen }: Shared & { section: HomeSection }) {
  const { live, others, old } = sectionRows(section, view.groups);
  const age = dataAge(section, view.read_at);
  const title = sectionTitle(section.key);
  const rows = { readAt: view.read_at, openId, onOpen };
  return (
    <>
      {section.more.length > 0 && <p>{section.more.join(', ')}</p>}
      {live.length > 0 && <Rows items={live} {...rows} />}
      {others > 0 && <p>{`${others} more in ${title}`}</p>}
      {old.length > 0 && (
        <SmallFold id={`home-old-${section.key}`} name={`${old.length} old, please check`}>
          <Rows items={old} {...rows} />
        </SmallFold>
      )}
      {age !== null && <p className={cn(age.old && s.old)}>{age.text}</p>}
      <Link className={s.go} href={sectionAddress(section.key).href} prefetch={false} data-testid="home-section-link">
        {`Open ${title}`}
      </Link>
    </>
  );
}

function Section({ section, ...shared }: Shared & { section: HomeSection }) {
  const tone = section.state === 'not_checked' ? s.nc : lineParts(section)[1] === null ? undefined : s.long;
  return (
    <div data-testid="home-section" data-section={section.key}>
      <HomeLine id={`home-fold-${section.key}`} name={sectionTitle(section.key)} word={<SectionWords section={section} />} wordName="home-section-line" tone={tone}>
        <SectionFold section={section} {...shared} />
      </HomeLine>
    </div>
  );
}

export const HomeIndex = memo(function HomeIndex(shared: Shared) {
  const { view } = shared;
  return (
    <div className={s.index}>
      <section className={s.part} aria-label="Right now">
        {indexLines(view.groups, view.read_at).map((line) => (
          <Group key={line.groups[0].key} line={line} {...shared} />
        ))}
      </section>
      <section className={s.part} aria-label="Sections">
        {view.sections.map((section) => (
          <Section key={section.key} section={section} {...shared} />
        ))}
      </section>
    </div>
  );
});
