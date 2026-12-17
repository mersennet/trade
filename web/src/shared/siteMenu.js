// THE MENU OF EVERY MERSENNET SITE (structure by Troy and Arturo, 17 Dec 2026).
// This file and siteMenu.css are byte-identical in two repositories:
//   explorer  assets/js/shared/siteMenu.js         assets/css/siteMenu.css
//   trade     web/src/shared/siteMenu.js           web/src/shared/siteMenu.css
// Change one, copy it to the other, publish both sites together.
// Plain data and plain DOM: the explorer renders it as HTML, the terminal with React.

export const TRADE = 'https://trade.mersennet.com';
export const EXPLORER = 'https://explorer.mersennet.com';
export const HOME = 'https://mersennet.com';
const DOCS = 'https://docs.mersennet.com';

const shield = '<path d="M12 2 4 6v6c0 5 3.5 8 8 10 4.5-2 8-5 8-10V6l-8-4Z"/>';

/**
 * Four groups, each folds. Items: label, href, icon (the inside of a 24 x 24 stroke SVG);
 * `also` = path prefixes that belong to the item (a block page marks Blocks); `newTab` shows
 * an arrow; `action: 'share'` opens the share window; `{ sep: true }` is a short line.
 */
export const MENU = [
  { id: 'trading', label: 'Trading', items: [
    { label: 'Trade', href: `${TRADE}/trade`, icon: '<path d="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM17.5 14v7M14 17.5h7"/>' },
    { label: 'Markets', href: `${TRADE}/markets`, icon: '<polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/>' },
    { label: 'Order books', href: `${EXPLORER}/clob`, also: ['/clob/'], icon: '<path d="M3 3v18h18"/><rect x="6" y="10" width="3" height="8"/><rect x="11" y="6" width="3" height="12"/><rect x="16" y="13" width="3" height="5"/>' },
    { label: 'Portfolio', href: `${TRADE}/portfolio`, icon: '<path d="M21 12V7H5a2 2 0 0 1 0-4h14v4"/><path d="M3 5v14a2 2 0 0 0 2 2h16v-5"/><path d="M18 12a2 2 0 0 0 0 4h4v-4Z"/>' },
    { label: 'Analytics', href: `${TRADE}/analytics`, icon: '<path d="M21 12a9 9 0 1 1-9-9"/><path d="M21 3v6h-6"/><path d="M12 7v5l3 2"/>' },
    { label: 'Large trades', href: `${TRADE}/whales`, icon: '<path d="M3 17h4l3-9 4 13 3-8h4"/>' },
  ] },
  { id: 'earn', label: 'Earn', items: [
    { label: 'Your Account', href: `${TRADE}/account`, icon: '<path d="M3 3v18h18"/><path d="m7 15 4-4 3 3 5-6"/>' },
    { label: 'Referrals', href: `${TRADE}/referrals`, icon: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M19 8v6M22 11h-6"/>' },
    { label: 'Staking', href: `${TRADE}/staking`, icon: '<path d="M12 2 2 7l10 5 10-5-10-5Z"/><path d="m2 17 10 5 10-5"/><path d="m2 12 10 5 10-5"/>' },
    { label: 'Maker vault', href: `${TRADE}/vault`, icon: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="12" cy="12" r="4"/><path d="M12 8v8M8 12h8"/>' },
    { sep: true },
    { label: 'Points', href: `${TRADE}/points`, icon: '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>' },
    { label: 'Competition', href: `${TRADE}/competitions`, icon: '<circle cx="12" cy="8" r="6"/><path d="M15.5 13 17 22l-5-3-5 3 1.5-9"/>' },
    { label: 'Leaderboard', href: `${TRADE}/leaderboard`, icon: '<path d="M6 9H4.5a2.5 2.5 0 0 1 0-5C7 4 6 9 6 9ZM18 9h1.5a2.5 2.5 0 0 0 0-5C17 4 18 9 18 9Z"/><path d="M4 22h16"/><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"/><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"/><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"/>' },
  ] },
  { id: 'protocol', label: 'Protocol', items: [
    { label: 'Explorer', href: `${EXPLORER}/`, icon: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/>' },
    { label: 'Blocks', href: `${EXPLORER}/blocks`, also: ['/block/'], icon: '<path d="M12 2 3 7l9 5 9-5-9-5Z"/><path d="m3 12 9 5 9-5"/><path d="m3 17 9 5 9-5"/>' },
    { label: 'Transactions', href: `${EXPLORER}/txs`, also: ['/tx/'], icon: '<path d="M7 7h11l-3-3"/><path d="M17 17H6l3 3"/>' },
    { label: 'Addresses', href: `${EXPLORER}/accounts`, also: ['/address/'], icon: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20c0-3.5 3-6 7-6s7 2.5 7 6"/>' },
    { sep: true },
    { label: 'Tokenomics', href: `${EXPLORER}/tokenomics`, icon: '<ellipse cx="9" cy="6" rx="6" ry="3"/><path d="M3 6v6c0 1.7 2.7 3 6 3s6-1.3 6-3"/><path d="M15 12v6c0 1.7-2.7 3-6 3s-6-1.3-6-3"/>' },
    { label: 'Network Specs', href: `${EXPLORER}/network`, icon: '<circle cx="12" cy="5" r="2.5"/><circle cx="5" cy="19" r="2.5"/><circle cx="19" cy="19" r="2.5"/><path d="M12 7.5 6 16.5M12 7.5l6 9"/>' },
    { label: 'Privacy hub', href: `${EXPLORER}/privacy`, icon: `${shield}<circle cx="12" cy="11" r="2.4"/><path d="M12 13.4V17"/>` },
    { label: 'Verifiable chain', href: `${EXPLORER}/verify`, also: ['/verify/'], icon: '<path d="M9 3h6l4 4v14H5V3Z"/><path d="m9 14 2 2 4-4"/>' },
    { label: 'Upgrades', href: `${EXPLORER}/upgrades`, icon: '<path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="m3 13 9 5 9-5"/>' },
    { label: 'Validators', href: `${EXPLORER}/validators`, icon: `${shield}<path d="m9 12 2 2 4-4"/>` },
  ] },
  { id: 'resources', label: 'Resources', items: [
    { label: 'Network Stats', href: `${TRADE}/stats`, icon: '<path d="M3 20h18M6 16V10M11 16V4M16 16v-7M21 16v-3"/>' },
    { label: 'Ecosystem Status', href: 'https://status.mersennet.com', icon: '<path d="M3 12h4l2-6 4 12 2-6h6"/>' },
    { label: 'Docs', href: DOCS, newTab: true, icon: '<path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2V5Z"/><path d="M19 19v2H6"/>' },
    { label: 'Share', href: HOME, action: 'share', icon: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.6 13.5 6.8 4M15.4 6.5l-6.8 4"/>' },
    { label: 'Feedback', href: `${TRADE}/feedback`, icon: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>' },
    { label: 'Faucet', href: 'https://faucet.mersennet.com', icon: '<path d="M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11Z"/>' },
    { label: 'Integrate chain', href: `${DOCS}/developers/integrate/`, newTab: true, icon: '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>' },
    { label: 'API', href: `${TRADE}/api`, icon: '<polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/>' },
  ] },
];

/** The link as this site uses it: its own pages become paths ("/staking"), the rest stay full addresses. */
export function localHref(href, site) {
  return href.startsWith(`${site}/`) ? href.slice(site.length) : href;
}

/** The item of the page being shown: { group, href } (href as in MENU), or null. */
export function currentItem(site, pathname) {
  const path = pathname.replace(/(.)\/+$/, '$1') || '/';
  for (const g of MENU) {
    for (const it of g.items) {
      if (it.sep || it.action || !it.href.startsWith(`${site}/`)) continue;
      if (localHref(it.href, site) === path || (it.also || []).some((p) => path.startsWith(p))) return { group: g.id, href: it.href };
    }
  }
  return null;
}

// ---- which groups are open ----
// Trading and Earn start open, and so does the group of the page being shown. What the
// visitor folds or unfolds is kept in one cookie for all of mersennet.com, so the menu
// looks the same on the next site. Value: "trading0.protocol1" (0 folded, 1 open).
const START_OPEN = ['trading', 'earn'];

export function readFolds(cookie) {
  const m = /(?:^|;\s*)mersennet_menu=([a-z0-9.]*)/.exec(cookie || '');
  const out = {};
  for (const part of (m ? m[1] : '').split('.')) {
    const p = /^([a-z]+)([01])$/.exec(part);
    if (p) out[p[1]] = p[2] === '1';
  }
  return out;
}
export function isOpen(folds, groupId, currentGroup) {
  return groupId in folds ? folds[groupId] : START_OPEN.includes(groupId) || groupId === currentGroup;
}
/** Remember one group's state; returns the new set. */
export function saveFold(groupId, open) {
  const folds = { ...readFolds(document.cookie), [groupId]: open };
  const value = Object.keys(folds).map((k) => `${k}${folds[k] ? 1 : 0}`).join('.');
  const h = location.hostname;
  const shared = h === 'mersennet.com' || h.endsWith('.mersennet.com');
  document.cookie = `mersennet_menu=${value}; path=/; max-age=31536000; samesite=lax${shared ? '; domain=.mersennet.com; secure' : ''}`;
  return folds;
}

// ---- Share: a small window with the link, and the ways to send it ----
const SHARE_TEXT = 'Mersennet: a Layer 1 blockchain with the order book built into the chain. The public testnet is open, try it with free test MRSN.';

export function openShare() {
  document.getElementById('sm-share')?.remove();
  const u = encodeURIComponent(HOME);
  const t = encodeURIComponent(SHARE_TEXT);
  const d = document.createElement('dialog');
  d.id = 'sm-share';
  d.className = 'sm-share';
  d.setAttribute('aria-labelledby', 'sm-share-title');
  d.innerHTML = `
    <div class="sm-share-head"><h2 id="sm-share-title">Share Mersennet</h2><button type="button" data-do="close" aria-label="Close">&times;</button></div>
    <p>${SHARE_TEXT}</p>
    <div class="sm-share-link"><input readonly value="${HOME}" aria-label="Link to Mersennet"><button type="button" data-do="copy">Copy link</button></div>
    <div class="sm-share-ways">
      <a href="https://t.me/share/url?url=${u}&text=${t}" target="_blank" rel="noopener">Telegram</a>
      <a href="https://x.com/intent/post?text=${t}&url=${u}" target="_blank" rel="noopener">X</a>
      ${typeof navigator.share === 'function' ? '<button type="button" data-do="device">More ways</button>' : ''}
    </div>
    <p class="sm-share-note">Your personal invite link is on the <a href="${TRADE}/referrals">Referrals</a> page.</p>`;
  d.addEventListener('click', async (e) => {
    const what = e.target === d ? 'close' : e.target.closest?.('[data-do]')?.dataset.do;
    if (what === 'close') d.close();
    if (what === 'device') navigator.share({ title: 'Mersennet', text: SHARE_TEXT, url: HOME }).catch(() => {});
    if (what === 'copy') {
      const b = e.target;
      try { await navigator.clipboard.writeText(HOME); } catch { d.querySelector('input').select(); document.execCommand('copy'); }
      b.textContent = 'Copied';
      setTimeout(() => { b.textContent = 'Copy link'; }, 1800);
    }
  });
  d.addEventListener('close', () => d.remove());
  document.body.appendChild(d);
  d.showModal();
}
