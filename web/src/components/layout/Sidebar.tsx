'use client';
import Link from 'next/link';
import Image from 'next/image';
import { usePathname } from 'next/navigation';
import { cn } from '@/lib/utils';
import { useTranslation } from '@/i18n';
import { EXPLORER_ORIGIN, faucetUrl } from '@/lib/links';
import { useMenuFold } from '@/lib/menuFold';

function Icon({ d, size = 16 }: { d: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d={d} />
    </svg>
  );
}

// Navigation is scoped to the features that are live and backed by real
// on-chain data. Pages that are hidden until the chain supports them
// (config/hiddenRoutes.ts) and the one remaining preview (/create-market) are
// not linked here: surfacing a dozen empty "coming soon" screens made the
// flagship feel unfinished.
//
// ONE MENU ON EVERY SITE (Dec 2026, a community admin: "two different menus is
// very confusing"). The terminal and the explorer show the same groups, links,
// icons, order and width: Trade, Earn, Explorer, More. The explorer's copy is
// explorer/assets/js/menu.js: change both together. The other site's groups are
// folded to one line; unfolding one is remembered on both sites (lib/menuFold).
// The DOM order is the reading and the keyboard order.
interface NavItem { href: string; label: string; tKey?: string; icon: React.ReactNode; newTab?: boolean }
interface NavGroup { id: string; label: string; items: NavItem[]; home?: string; icon?: React.ReactNode }

/** Stroke icon from the inner SVG markup the explorer uses for the same link. */
function Svg({ children }: { children: React.ReactNode }) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{children}</svg>
  );
}
const SHIELD = 'M12 2 4 6v6c0 5 3.5 8 8 10 4.5-2 8-5 8-10V6l-8-4Z';

const NAV_GROUPS: NavGroup[] = [
  {
    id: 'trade',
    label: 'Trade',
    items: [
      { href: '/trade', label: 'Trade', tKey: 'nav.trade', icon: <Icon d="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM17.5 14v7M14 17.5h7" /> },
      { href: '/markets', label: 'Markets', tKey: 'nav.markets', icon: (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />
        </svg>
      )},
      { href: '/portfolio', label: 'Portfolio', tKey: 'nav.portfolio', icon: (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M21 12V7H5a2 2 0 0 1 0-4h14v4" /><path d="M3 5v14a2 2 0 0 0 2 2h16v-5" /><path d="M18 12a2 2 0 0 0 0 4h4v-4Z" />
        </svg>
      )},
      { href: '/account', label: 'Account', tKey: 'nav.account', icon: (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3 3v18h18" /><path d="m7 15 4-4 3 3 5-6" />
        </svg>
      )},
      { href: '/analytics', label: 'Analytics', tKey: 'nav.analytics', icon: (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M21 12a9 9 0 1 1-9-9" /><path d="M21 3v6h-6" /><path d="M12 7v5l3 2" />
        </svg>
      )},
    ],
  },
  {
    id: 'earn',
    label: 'Earn',
    items: [
      { href: '/vault', label: 'Maker Vault', tKey: 'nav.vault', icon: (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="12" cy="12" r="4" /><path d="M12 8v8M8 12h8" />
        </svg>
      )},
      { href: '/staking', label: 'Staking', tKey: 'nav.staking', icon: (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 2 2 7l10 5 10-5-10-5Z" /><path d="m2 17 10 5 10-5" /><path d="m2 12 10 5 10-5" />
        </svg>
      )},
      { href: '/points', label: 'Points', tKey: 'nav.points', icon: (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
        </svg>
      )},
      { href: '/referrals', label: 'Referrals', tKey: 'nav.referrals', icon: (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M19 8v6M22 11h-6" />
        </svg>
      )},
      { href: '/leaderboard', label: 'Leaderboard', tKey: 'nav.leaderboard', icon: (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M6 9H4.5a2.5 2.5 0 0 1 0-5C7 4 6 9 6 9ZM18 9h1.5a2.5 2.5 0 0 0 0-5C17 4 18 9 18 9Z" /><path d="M4 22h16" /><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22" /><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22" /><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z" />
        </svg>
      )},
      { href: '/competitions', label: 'Competitions', tKey: 'nav.competitions', icon: (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="8" r="6" /><path d="M15.5 13 17 22l-5-3-5 3 1.5-9" />
        </svg>
      )},
    ],
  },
  {
    id: 'explorer',
    label: 'Explorer',
    home: `${EXPLORER_ORIGIN}/`,
    icon: <Svg><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></Svg>,
    items: [
      { href: `${EXPLORER_ORIGIN}/`, label: 'Overview', icon: <Svg><path d="M3 10.5 12 3l9 7.5" /><path d="M5 9.5V21h14V9.5" /></Svg> },
      { href: `${EXPLORER_ORIGIN}/blocks`, label: 'Blocks', icon: <Svg><path d="M12 2 3 7l9 5 9-5-9-5Z" /><path d="m3 12 9 5 9-5" /><path d="m3 17 9 5 9-5" /></Svg> },
      { href: `${EXPLORER_ORIGIN}/txs`, label: 'Transactions', icon: <Svg><path d="M7 7h11l-3-3" /><path d="M17 17H6l3 3" /></Svg> },
      { href: `${EXPLORER_ORIGIN}/accounts`, label: 'Accounts', icon: <Svg><circle cx="12" cy="8" r="3.5" /><path d="M5 20c0-3.5 3-6 7-6s7 2.5 7 6" /></Svg> },
      { href: `${EXPLORER_ORIGIN}/validators`, label: 'Validators', icon: <Svg><path d={SHIELD} /><path d="m9 12 2 2 4-4" /></Svg> },
      { href: `${EXPLORER_ORIGIN}/clob`, label: 'Order books', icon: <Svg><path d="M3 3v18h18" /><rect x="6" y="10" width="3" height="8" /><rect x="11" y="6" width="3" height="12" /><rect x="16" y="13" width="3" height="5" /></Svg> },
      { href: `${EXPLORER_ORIGIN}/network`, label: 'Network', icon: <Svg><circle cx="12" cy="5" r="2.5" /><circle cx="5" cy="19" r="2.5" /><circle cx="19" cy="19" r="2.5" /><path d="M12 7.5 6 16.5M12 7.5l6 9" /></Svg> },
      { href: `${EXPLORER_ORIGIN}/tokenomics`, label: 'Tokenomics', icon: <Svg><ellipse cx="9" cy="6" rx="6" ry="3" /><path d="M3 6v6c0 1.7 2.7 3 6 3s6-1.3 6-3" /><path d="M15 12v6c0 1.7-2.7 3-6 3s-6-1.3-6-3" /></Svg> },
      { href: `${EXPLORER_ORIGIN}/upgrades`, label: 'Upgrades', icon: <Svg><path d="m12 3 9 5-9 5-9-5 9-5Z" /><path d="m3 13 9 5 9-5" /></Svg> },
      { href: `${EXPLORER_ORIGIN}/privacy`, label: 'Privacy hub', icon: <Svg><path d={SHIELD} /><circle cx="12" cy="11" r="2.4" /><path d="M12 13.4V17" /></Svg> },
      { href: `${EXPLORER_ORIGIN}/verify`, label: 'Verifiable chain', icon: <Svg><path d="M9 3h6l4 4v14H5V3Z" /><path d="m9 14 2 2 4-4" /></Svg> },
    ],
  },
  {
    id: 'more',
    label: 'More',
    items: [
      { href: '/stats', label: 'Stats', tKey: 'nav.stats', icon: (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3 20h18M6 16V10M11 16V4M16 16v-7M21 16v-3" />
        </svg>
      )},
      { href: '/whales', label: 'Large trades', icon: (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3 17h4l3-9 4 13 3-8h4" />
        </svg>
      )},
      { href: '/feedback', label: 'Feedback', icon: (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
        </svg>
      )},
      { href: '/api', label: 'API', tKey: 'nav.api', icon: (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <polyline points="16 18 22 12 16 6" /><polyline points="8 6 2 12 8 18" />
        </svg>
      )},
      { href: faucetUrl(), label: 'Faucet', newTab: true, icon: <Svg><path d="M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11Z" /></Svg> },
      { href: 'https://docs.mersennet.com', label: 'Docs', newTab: true, icon: <Svg><path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2V5Z" /><path d="M19 19v2H6" /></Svg> },
      { href: 'https://status.mersennet.com', label: 'Status', newTab: true, icon: <Svg><path d="M3 12h4l2-6 4 12 2-6h6" /></Svg> },
    ],
  },
];

export default function Sidebar() {
  const pathname = usePathname();
  const { t } = useTranslation();
  const [explorerOpen, toggleExplorer] = useMenuFold('explorer');
  // On the trade screen the menu is an icon rail at every desktop width, so the
  // chart keeps the room. Pointing at it, or reaching it with the keyboard,
  // opens the labelled menu over the page: nothing is pushed aside, and the
  // icons stay where they are (the labels appear beside them).
  const rail = pathname === '/trade' || pathname.startsWith('/trade/');
  const reveal = 'opacity-0 transition-opacity duration-150 motion-reduce:transition-none group-hover/nav:opacity-100 group-hover/nav:delay-100 group-has-[:focus-visible]/nav:opacity-100';

  return (
    <aside
      data-nav-rail={rail ? '' : undefined}
      className={cn(
        'hidden md:flex flex-col h-screen bg-surface border-r border-border fixed left-0 top-0 z-40 w-[52px]',
        rail
          ? 'group/nav overflow-hidden transition-[width,box-shadow] duration-150 motion-reduce:transition-none hover:w-[180px] hover:delay-100 hover:shadow-xl has-[:focus-visible]:w-[180px] has-[:focus-visible]:shadow-xl'
          : 'xl:w-[180px] transition-all duration-200',
      )}
    >
      <div className={cn('h-12 border-b border-border flex items-center gap-2 shrink-0', rail ? 'px-[10px]' : 'justify-center xl:justify-start px-2 xl:px-3')}>
        <Link href="/trade" aria-label="Mersennet Trade" className="flex items-center gap-2 group">
          <Image src="/logo.png" alt="Mersennet Trade" width={30} height={30} className="shrink-0 drop-shadow-[0_0_10px_rgba(43,217,106,0.35)]" priority />
          <span className={cn('font-extrabold text-primary-bright tracking-[0.08em] text-[12px] crt-glow', rail ? cn('whitespace-nowrap', reveal) : 'hidden xl:block')}>MERSENNET</span>
        </Link>
      </div>

      {/* One list, three groups. "More" keeps its place at the bottom of the
          column; pb-7 keeps the last item clear of the fixed 24px status line.
          The headings show with the labels (xl and up); the icon-only rail
          separates the groups with a hairline instead (so does the trade
          screen's rail when it opens: a heading appearing there would move the
          icons under the pointer). */}
      <nav aria-label="Main" className={cn('flex-1 min-h-0 overflow-y-auto flex flex-col pt-1 pb-7', rail ? 'px-1.5 overflow-x-hidden' : 'px-1.5 xl:px-2')}>
        {NAV_GROUPS.map((group, gi) => {
          const last = gi === NAV_GROUPS.length - 1;
          const foldable = !!group.home;
          // Folded (and always on the icon rails): one line that opens the explorer.
          const folded = foldable && (rail || !explorerOpen);
          return (
            <div
              key={group.id}
              role="group"
              aria-labelledby={`nav-group-${group.id}`}
              className={cn('space-y-0.5', last && 'mt-auto')}
            >
              <div className={cn(gi > 0 && 'border-t border-border mt-1.5', gi > 0 && !last && !rail && 'xl:border-t-0 xl:mt-0', rail && gi > 0 && 'mb-1.5')}>
                <p
                  id={`nav-group-${group.id}`}
                  className={cn('text-[0.75rem] font-medium text-dim select-none', rail || foldable ? 'sr-only' : 'sr-only xl:not-sr-only xl:block xl:px-3 xl:pt-3 xl:pb-1')}
                >{group.label}</p>
              </div>
              {foldable && (
                <div className="flex items-center">
                  <a
                    href={group.home}
                    title={group.label}
                    aria-label={group.label}
                    className={cn(
                      'flex flex-1 min-w-0 items-center gap-2.5 py-1.5 text-[13px] font-medium text-muted hover:text-foreground hover:bg-surface-2 transition-colors duration-200',
                      // Open, the line becomes a group heading like the others.
                      !folded && 'xl:text-[0.75rem] xl:leading-[18px] xl:text-dim xl:pt-3 xl:pb-1 xl:hover:bg-transparent',
                      rail ? 'justify-start pl-[10px] pr-3' : 'justify-center xl:justify-start px-0 xl:px-3',
                    )}
                  >
                    <span className={cn('w-5 flex items-center justify-center shrink-0', !folded && 'xl:hidden')}>{group.icon}</span>
                    <span className={rail ? cn('whitespace-nowrap', reveal) : 'hidden xl:block truncate'}>{group.label}</span>
                  </a>
                  {!rail && (
                    <button
                      type="button"
                      onClick={toggleExplorer}
                      aria-expanded={explorerOpen}
                      aria-label={explorerOpen ? 'Fold the explorer links' : 'Show the explorer links'}
                      className="hidden xl:flex h-8 w-8 items-center justify-center shrink-0 text-dim hover:text-foreground hover:bg-surface-2"
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={cn('transition-transform duration-150 motion-reduce:transition-none', explorerOpen && 'rotate-90')}><path d="m9 6 6 6-6 6" /></svg>
                    </button>
                  )}
                </div>
              )}
              {!folded && group.items.map((item) => {
                const active = pathname === item.href;
                const label = item.tKey ? t(item.tKey, item.label) : item.label;
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    title={item.newTab ? `${label} (opens in a new tab)` : label}
                    aria-label={label}
                    target={item.newTab ? '_blank' : undefined}
                    rel={item.newTab ? 'noopener' : undefined}
                    aria-current={active ? 'page' : undefined}
                    className={cn(
                      'items-center gap-2.5 py-1.5 text-[13px] font-medium transition-colors duration-200',
                      foldable ? 'hidden xl:flex' : 'flex',
                      rail ? 'justify-start pl-[10px] pr-3' : 'justify-center xl:justify-start px-0 xl:px-3',
                      active
                        ? 'bg-[var(--primary-dim)] text-primary-bright'
                        : 'text-muted hover:text-foreground hover:bg-surface-2'
                    )}
                  >
                    <span className={cn('w-5 flex items-center justify-center shrink-0', active && 'text-primary-bright')}>{item.icon}</span>
                    <span className={rail ? cn('whitespace-nowrap', reveal) : 'hidden xl:block truncate'}>{label}</span>
                  </Link>
                );
              })}
            </div>
          );
        })}
      </nav>
    </aside>
  );
}
