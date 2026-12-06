import { useEffect } from 'react';

let activeScrollLocks = 0;
let savedScrollY = 0;

/**
 * Locks background page scrolling reliably across Android WebView, iOS Safari,
 * Chrome Mobile, and Desktop while a modal or drawer is open, restoring the
 * exact scroll position on close.
 */
export function useBodyScrollLock(locked: boolean): void {
  useEffect(() => {
    if (!locked || typeof window === 'undefined' || typeof document === 'undefined') {
      return;
    }

    const html = document.documentElement;
    const body = document.body;

    if (activeScrollLocks === 0) {
      savedScrollY = window.scrollY || window.pageYOffset || 0;
      html.style.overflow = 'hidden';
      html.style.overscrollBehavior = 'none';
      body.style.overflow = 'hidden';
      body.style.overscrollBehavior = 'none';
      body.style.position = 'fixed';
      body.style.top = `-${savedScrollY}px`;
      body.style.left = '0';
      body.style.right = '0';
      body.style.width = '100%';
    }
    activeScrollLocks += 1;

    return () => {
      activeScrollLocks = Math.max(0, activeScrollLocks - 1);
      if (activeScrollLocks === 0) {
        html.style.overflow = '';
        html.style.overscrollBehavior = '';
        body.style.overflow = '';
        body.style.overscrollBehavior = '';
        body.style.position = '';
        body.style.top = '';
        body.style.left = '';
        body.style.right = '';
        body.style.width = '';
        window.scrollTo(0, savedScrollY);
      }
    };
  }, [locked]);
}
