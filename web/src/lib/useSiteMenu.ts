'use client';
import { useEffect, useState } from 'react';
import { MENU, TRADE, localHref, currentItem, readFolds, isOpen, saveFold } from '@/shared/siteMenu';

export interface MenuItem {
  label?: string; href?: string; icon?: string; also?: string[]; newTab?: boolean; action?: string; sep?: boolean;
}
export interface MenuEntry extends MenuItem { local: string; active: boolean }
export interface MenuGroup { id: string; label: string; open: boolean; toggle: () => void; items: MenuEntry[] }

/** The shared menu for this page: the open page marked, the groups as the visitor left them. */
export function useSiteMenu(pathname: string): MenuGroup[] {
  // The server does not read the cookie: the first paint shows the starting state.
  const [folds, setFolds] = useState<Record<string, boolean>>({});
  useEffect(() => { setFolds(readFolds(document.cookie) as Record<string, boolean>); }, []);
  const here = currentItem(TRADE, pathname);
  return (MENU as { id: string; label: string; items: MenuItem[] }[]).map((g) => {
    const open = isOpen(folds, g.id, here?.group);
    return {
      id: g.id, label: g.label, open,
      toggle: () => setFolds(saveFold(g.id, !open) as Record<string, boolean>),
      items: g.items.map((it) => ({ ...it, local: localHref(it.href ?? '', TRADE), active: !!it.href && it.href === here?.href })),
    };
  });
}
