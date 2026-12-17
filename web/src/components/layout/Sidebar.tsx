'use client';
import { useEffect, useRef } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@/lib/utils';
import { useSiteMenu, type MenuItem } from '@/lib/useSiteMenu';
import { HOME, openShare } from '@/shared/siteMenu';

// The list, the order, the icons and the folding live in src/shared/siteMenu.js, the
// same file the explorer uses (its styles: src/shared/siteMenu.css). Pages hidden until
// the chain supports them (config/hiddenRoutes.ts) are not in it.
function Icon({ d }: { d: string }) {
  return <span className="sm-ico"><svg viewBox="0 0 24 24" aria-hidden="true" dangerouslySetInnerHTML={{ __html: d }} /></span>;
}

function Item({ item, href, active }: { item: MenuItem; href: string; active: boolean }) {
  const inside = (
    <>
      <Icon d={item.icon ?? ''} />
      <span className="sm-label">{item.label}</span>
      {item.newTab && <span className="sm-out" aria-hidden="true">↗</span>}
    </>
  );
  if (item.action === 'share') {
    return <button type="button" className="sm-item" title={item.label} onClick={openShare}>{inside}</button>;
  }
  return (
    <Link
      href={href}
      className={cn('sm-item', active && 'active')}
      title={item.newTab ? `${item.label} (opens in a new tab)` : item.label}
      target={item.newTab ? '_blank' : undefined}
      rel={item.newTab ? 'noopener' : undefined}
      aria-current={active ? 'page' : undefined}
    >{inside}</Link>
  );
}

export default function Sidebar() {
  const pathname = usePathname();
  const groups = useSiteMenu(pathname);
  // On the trade screen the menu is an icon rail at every desktop width, so the chart
  // keeps the room; it opens over the page (siteMenu.css), nothing is pushed aside.
  const rail = pathname === '/trade' || pathname.startsWith('/trade/');
  // A long menu on a small screen: bring the open page's line into view.
  const nav = useRef<HTMLElement>(null);
  useEffect(() => { nav.current?.querySelector('.sm-item.active')?.scrollIntoView({ block: 'nearest' }); }, [pathname]);
  return (
    <aside className={cn('sm max-md:hidden!', rail && 'rail')}>
      <a className="sm-brand" href={HOME} title="mersennet.com">
        <Image src="/logo.png" alt="" width={30} height={30} priority />
        <span>MERSENNET</span>
      </a>
      <nav ref={nav} className="sm-nav" aria-label="Main">
        {groups.map((g) => (
          <div key={g.id} className={cn('sm-group', g.open && 'open')}>
            <button type="button" className="sm-head" aria-expanded={g.open} aria-controls={`sm-${g.id}`} onClick={g.toggle}>
              <Icon d='<path d="m9 6 6 6-6 6"/>' />
              <span className="sm-label">{g.label}</span>
            </button>
            <div className="sm-items" id={`sm-${g.id}`}>
              {g.items.map((it, i) => it.sep
                ? <hr key={`sep-${i}`} className="sm-sep" />
                : <Item key={it.label} item={it} href={it.local} active={it.active} />)}
            </div>
          </div>
        ))}
      </nav>
    </aside>
  );
}
