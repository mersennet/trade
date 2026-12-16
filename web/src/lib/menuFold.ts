'use client';
import { useCallback, useEffect, useState } from 'react';

/**
 * Which folded groups of the shared menu the visitor has opened. Kept in one
 * cookie for all of mersennet.com, so a group opened in the terminal is also
 * open in the explorer (explorer/assets/js/menu.js reads the same cookie).
 * Value: group ids joined by a dot, for example "explorer.trade".
 */
const COOKIE = 'mersennet_menu';

export function parseMenuCookie(cookie: string): string[] {
  const m = cookie.match(/(?:^|;\s*)mersennet_menu=([a-z.]*)/);
  return m && m[1] ? m[1].split('.').filter(Boolean) : [];
}

export function menuCookie(open: string[], hostname: string): string {
  const shared = hostname === 'mersennet.com' || hostname.endsWith('.mersennet.com');
  return `${COOKIE}=${open.join('.')}; path=/; max-age=31536000; samesite=lax${shared ? '; domain=.mersennet.com; secure' : ''}`;
}

/** [is the group open, toggle it]. Folded until the page has read the cookie. */
export function useMenuFold(group: string): [boolean, () => void] {
  const [open, setOpen] = useState(false);
  useEffect(() => { setOpen(parseMenuCookie(document.cookie).includes(group)); }, [group]);
  const toggle = useCallback(() => {
    const now = parseMenuCookie(document.cookie);
    const next = now.includes(group) ? now.filter((g) => g !== group) : [...now, group];
    document.cookie = menuCookie(next, window.location.hostname);
    setOpen(next.includes(group));
  }, [group]);
  return [open, toggle];
}
