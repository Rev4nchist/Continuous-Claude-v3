'use client';

import Link from 'next/link';
import { Mark } from '@/components/keel/Instruments';
import s from '@/components/keel/Keel.module.css';

export default function KeelError({ retry }: { retry: () => void }) {
  return (
    <main className={s.shell}>
      <header className={s.top}>
        <h1>
          <Mark />
          <span className={s.visuallyHidden}>KEEL</span>
        </h1>
      </header>
      <div className={s.loss} role="alert">
        Session data unavailable. No snapshot to display.
      </div>
      <div className={s.seat}>
        <button className={s.smallbtn} onClick={retry}>
          Retry
        </button>
        <Link prefetch={false} href="/">
          Open Fleet
        </Link>
      </div>
    </main>
  );
}
