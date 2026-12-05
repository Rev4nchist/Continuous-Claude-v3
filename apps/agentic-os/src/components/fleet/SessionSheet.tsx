'use client';

import { useEffect, type ReactNode } from 'react';

const PHONE = '(max-width: 639px)';

/**
 * Card agentic-os-session-sheet (card 6 of the nine, Dave's design answer 2): on a phone the open session is a bottom sheet over the page,
 * with a backdrop, a scroll lock on the page behind it, and Esc or a tap on the backdrop to close. From 640 px up the same markup is the
 * plain inline block it was (every sheet class is `max-[639px]:`), and the backdrop is hidden.
 * The page only reads: closing the sheet changes the view, never an answer.
 */
export function SessionSheet({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const phone = window.matchMedia(PHONE);
    const previous = document.body.style.overflow;
    const lock = () => {
      document.body.style.overflow = phone.matches ? 'hidden' : previous;
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && phone.matches && !event.defaultPrevented) onClose();
    };
    lock();
    phone.addEventListener('change', lock);
    document.addEventListener('keydown', onKey);
    return () => {
      phone.removeEventListener('change', lock);
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = previous;
    };
  }, [onClose]);

  return (
    <>
      <div
        data-testid="session-sheet-backdrop"
        aria-hidden="true"
        onClick={onClose}
        className="fixed inset-0 z-[45] bg-black/40 min-[640px]:hidden"
      />
      <div
        data-testid="session-sheet"
        className="max-[639px]:fixed max-[639px]:inset-x-0 max-[639px]:bottom-0 max-[639px]:z-50 max-[639px]:max-h-[85vh] max-[639px]:overflow-y-auto max-[639px]:overscroll-contain max-[639px]:rounded-t-xl max-[639px]:border-t max-[639px]:bg-background max-[639px]:p-2 max-[639px]:shadow-2xl"
      >
        {children}
      </div>
    </>
  );
}
