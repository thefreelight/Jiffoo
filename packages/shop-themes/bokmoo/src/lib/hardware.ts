import React from 'react';

/**
 * Where the home page offers its cards, and how to get there. "Get BOKMOO" used to leave for the catalog page;
 * it now brings the two cards into view — scrolling when they are on the page, otherwise asking for the home
 * page with the hash, which the home page honours once the cards have rendered.
 */
export const HARDWARE_SECTION_ID = 'hardware';
export const HARDWARE_HASH = `#${HARDWARE_SECTION_ID}`;

const reducedMotion = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Scrolls to the cards when they are on the page (true); otherwise asks for the home page with the hash (false). */
export function goToHardware(onNavigate?: (path: string) => void): boolean {
  const section = typeof document !== 'undefined' ? document.getElementById(HARDWARE_SECTION_ID) : null;
  if (section) {
    section.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' });
    return true;
  }
  onNavigate?.(`/${HARDWARE_HASH}`);
  return false;
}

/**
 * On the home page under #hardware: scroll to the cards once they are there. They are read from the catalog, so
 * the section can arrive after the browser has already looked for the hash.
 */
export function useHardwareHash(): void {
  React.useEffect(() => {
    if (typeof window === 'undefined' || window.location.hash !== HARDWARE_HASH) return;
    let tries = 0;
    const timer = window.setInterval(() => {
      tries += 1;
      const section = document.getElementById(HARDWARE_SECTION_ID);
      if (section) {
        window.clearInterval(timer);
        section.scrollIntoView({ block: 'start' });
      } else if (tries >= 40) {
        window.clearInterval(timer);
      }
    }, 250);
    return () => window.clearInterval(timer);
  }, []);
}
