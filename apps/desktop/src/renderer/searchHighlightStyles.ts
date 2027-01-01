import { useLayoutEffect } from 'react';

/**
 * Turns on the stylesheet's search highlights while a search box is open.
 *
 * A bare `::highlight()` rule is matched and styled for every element of the
 * app on every restyle, whether or not anything is highlighted, and that was
 * part of what each chat switch paid for (#1998). The rules in styles.css hang
 * off this attribute instead, so they cost nothing until somebody searches.
 */
const ATTRIBUTE = 'data-search-highlights';
let open = 0;

export function useSearchHighlightStyles(on = true): void {
  useLayoutEffect(() => {
    if (!on) return;
    if (++open === 1) document.documentElement.setAttribute(ATTRIBUTE, '');
    return () => { if (--open === 0) document.documentElement.removeAttribute(ATTRIBUTE); };
  }, [on]);
}
