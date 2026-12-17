'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ANNOUNCEMENTS } from '@/config/announcements';
import { api, type ClobProtocol } from '@/lib/api';
import { startPoll } from '@/lib/poll';
import { formatUtcShort } from '@/lib/utils';

/**
 * Incident notice written by ops/deploy/incident.sh: a static file Caddy
 * serves on this origin, so it answers even while the API is down.
 */
interface IncidentNotice {
  active: boolean;
  id: string;
  severity: 'danger' | 'warning' | 'info';
  title: string;
  text: string;
  since: string;
  link?: string;
}

const INCIDENT_TONE: Record<IncidentNotice['severity'], { line: string; text: string }> = {
  danger: { line: 'bg-red/10 border-red/50', text: 'text-red' },
  warning: { line: 'bg-yellow/10 border-yellow/40', text: 'text-yellow' },
  info: { line: 'bg-surface border-border', text: 'text-cyan' },
};

async function fetchIncident(): Promise<IncidentNotice | null> {
  // ?notice=preview shows what `incident.sh --preview` staged, to nobody else.
  const preview = new URLSearchParams(window.location.search).get('notice') === 'preview';
  const r = await fetch(preview ? '/status/notice-preview.json' : '/status/notice.json', { cache: 'no-store' });
  if (!r.ok) return null;
  const n = (await r.json()) as Partial<IncidentNotice>;
  return n.active && n.id && n.title && n.text && n.severity && n.severity in INCIDENT_TONE
    ? (n as IncidentNotice)
    : null;
}

// How many entries take turns, and for how long each one stays.
const ROTATE_MAX = 3;
const ROTATE_MS = 12_000;
// Set once the bar had nothing to show, so the next page load does not hold a
// blank line open for it and then jump when it turns out to be empty again.
const EMPTY_KEY = 'mersennet-trade_announcements_empty';

/**
 * Announcement line under the header. An active incident notice comes first.
 * Otherwise the three newest entries of config/announcements.ts that apply
 * take turns on one line, 12 seconds each, with a short fade and nothing
 * else moving: the line keeps its height, the rotation waits while the
 * pointer or the keyboard focus is on it, and a visitor who asked for reduced
 * motion sees the first entry only. Dismissing hides every entry that applies.
 */
export default function AnnouncementBar() {
  const [dismissed, setDismissed] = useState<string[]>([]);
  const [hydrated, setHydrated] = useState(false);
  // Live protocol state drives the switch-related entries (see showWhen).
  const [protocol, setProtocol] = useState<ClobProtocol | null>(null);
  const [incident, setIncident] = useState<IncidentNotice | null>(null);
  // Live ETAs by height for `{eta:<height>}` tokens in announcement copy, so
  // the bar never states a time the schedule has drifted away from.
  const [etas, setEtas] = useState<Record<number, string>>({});
  // Wait for the first /protocol answer (or 2.5 s) before rendering, so a
  // lower-priority entry does not flash and get replaced a moment later.
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    let alive = true;
    const load = () => Promise.all([
      fetchIncident().then((n) => { if (alive) setIncident(n); }).catch(() => {}),
      api.getProtocol().then((p) => { if (alive) setProtocol(p); }),
      api.getProtocolSwitches().then((s) => {
        if (!alive) return;
        const m: Record<number, string> = {};
        for (const sw of s.switches) m[sw.height] = sw.etaAt;
        setEtas(m);
      }).catch(() => {}),
    ]).finally(() => { if (alive) setSettled(true); });
    load().catch(() => {});
    const t = setTimeout(() => { if (alive) setSettled(true); }, 2500);
    const stop = startPoll(load, 60_000);
    return () => { alive = false; stop(); clearTimeout(t); };
  }, []);

  const [wasEmpty, setWasEmpty] = useState(false);
  useEffect(() => {
    try {
      setDismissed(JSON.parse(localStorage.getItem('mersennet-trade_announcements_dismissed') || '[]'));
      setWasEmpty(localStorage.getItem(EMPTY_KEY) === '1');
    } catch { /* ignore */ }
    setHydrated(true);
  }, []);

  const armed = new Set(Object.keys(etas).map(Number));
  const active = ANNOUNCEMENTS.filter((a) => !dismissed.includes(a.id) && (a.showWhen ? a.showWhen(protocol, armed) : true));
  // "{eta:1605600}" → "Sun 20 Sep, 16:23 UTC (live estimate, block 1,605,600)"; falls back to "block 1,605,600" when no ETA is known.
  const withEtas = (text: string) => text.replace(/\{eta:(\d+)\}/g, (_m, h: string) => {
    const iso = etas[Number(h)];
    if (!iso) return `block ${Number(h).toLocaleString()}`;
    const when = formatUtcShort(iso);
    return `${when} UTC (live estimate, block ${Number(h).toLocaleString()})`;
  });

  const dismissIds = (ids: string[]) => {
    const next = [...new Set([...dismissed, ...ids])];
    setDismissed(next);
    try { localStorage.setItem('mersennet-trade_announcements_dismissed', JSON.stringify(next)); } catch { /* storage unavailable: lasts for this visit */ }
  };
  const dismissId = (id: string) => dismissIds([id]);

  // ---- Rotation ----
  const rotating = active.slice(0, ROTATE_MAX);
  const count = rotating.length;
  const [turn, setTurn] = useState(0);
  // Waits while the pointer rests on the line or the keyboard focus is in it.
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const paused = hovered || focused;
  const [reducedMotion, setReducedMotion] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const on = () => setReducedMotion(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  const showing = hydrated && settled && !(incident && !dismissed.includes(incident.id));
  useEffect(() => {
    if (!showing || count < 2 || paused || reducedMotion) return;
    const t = setInterval(() => setTurn((n) => n + 1), ROTATE_MS);
    return () => clearInterval(t);
  }, [showing, count, paused, reducedMotion]);
  const current = count > 0 ? rotating[reducedMotion ? 0 : turn % count] : null;
  // A short fade when the entry changes (never on the first one).
  const lineRef = useRef<HTMLDivElement>(null);
  const shownId = useRef<string | null>(null);
  const currentId = showing && current ? current.id : null;
  useEffect(() => {
    if (!currentId) return;
    const first = shownId.current === null;
    const changed = shownId.current !== currentId;
    shownId.current = currentId;
    if (first || !changed || reducedMotion) return;
    lineRef.current?.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 350, easing: 'ease-out' });
  }, [currentId, reducedMotion]);

  // Remember whether the bar had anything to show (see EMPTY_KEY).
  useEffect(() => {
    if (!hydrated || !settled) return;
    try {
      if (active.length === 0) localStorage.setItem(EMPTY_KEY, '1');
      else localStorage.removeItem(EMPTY_KEY);
    } catch { /* ignore */ }
  }, [hydrated, settled, active.length]);

  // Until the first /protocol answer says what the line shows, keep its height
  // with an empty line, so the page does not jump down when it appears. Not
  // for a visitor whose bar was empty last time (everything dismissed).
  if (!hydrated || !settled) {
    if (hydrated && (wasEmpty || ANNOUNCEMENTS.every((a) => dismissed.includes(a.id)))) return null;
    return (
      <div aria-hidden className="bg-surface border-b border-border px-3 md:px-4 py-1.5 flex items-center gap-2 text-[12px]">
        <span className="text-primary font-bold shrink-0 select-none">&gt;&gt;</span>
        <p className="text-muted truncate">&nbsp;</p>
      </div>
    );
  }

  if (incident && !dismissed.includes(incident.id)) {
    const tone = INCIDENT_TONE[incident.severity];
    return (
      <div className={`${tone.line} border-b px-3 md:px-4 py-1.5 pr-8 flex items-start gap-2 text-[12px] relative`} role="status">
        <span className={`${tone.text} font-bold shrink-0 select-none`}>!!</span>
        <p className="text-foreground leading-snug">
          <span className={`${tone.text} font-bold mr-2`}>{incident.title}</span>
          {incident.text}
          <span className="text-dim"> Posted {formatUtcShort(incident.since)} UTC.</span>
          <a
            href={incident.link || 'https://status.mersennet.com'}
            target="_blank"
            rel="noopener noreferrer"
            className="ml-2 text-primary-bright font-semibold hover:underline whitespace-nowrap"
          >
            Live status →
          </a>
        </p>
        <button
          onClick={() => dismissId(incident.id)}
          aria-label="Dismiss incident notice"
          className="absolute right-1 top-1/2 -translate-y-1/2 min-w-6 min-h-6 flex items-center justify-center text-dim hover:text-foreground transition-colors text-sm"
        >×</button>
      </div>
    );
  }

  if (!current) return null;
  const position = (reducedMotion ? 0 : turn % count) + 1;
  const text = withEtas(current.text);
  // Phone line: the short form when the entry has one, else the lead and the text, cut with an ellipsis.
  const phoneText = current.short || (current.lead ? `${current.lead} ${text}` : text);

  return (
    // One quiet line: left-aligned, prompt-prefixed. Every entry is a single
    // line of the same height, so a change of entry moves nothing below it.
    <div
      className="bg-surface border-b border-border px-3 md:px-4 py-1.5 pr-9 flex items-center gap-2 text-[12px] relative"
      onPointerEnter={(e) => { if (e.pointerType === 'mouse') setHovered(true); }}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false); }}
      data-testid="announcement-bar"
      data-announcement={current.id}
    >
      <span aria-hidden className="text-primary font-bold shrink-0 select-none">&gt;&gt;</span>
      <div ref={lineRef} className="flex items-center gap-2 min-w-0 flex-1">
        {/* Phone: the short form, and the whole line is the link. */}
        {current.link ? (
          <Link href={current.link.href} className="sm:hidden flex items-center gap-1.5 min-w-0 text-muted">
            <span className="truncate">{phoneText}</span>
            <span aria-hidden className="text-primary-bright font-semibold shrink-0">→</span>
          </Link>
        ) : (
          <p className="sm:hidden text-muted truncate">{phoneText}</p>
        )}
        {/* Wider screens: the full sentence and a named link. */}
        {current.lead && (
          <span className="hidden sm:inline text-primary-bright font-bold shrink-0">{current.lead}</span>
        )}
        <p className="hidden sm:block text-muted truncate" title={text}>{text}</p>
        {current.link && (
          <Link href={current.link.href} className="hidden sm:inline text-primary-bright font-semibold hover:underline shrink-0">
            {current.link.label} →
          </Link>
        )}
      </div>
      {count > 1 && !reducedMotion && (
        <button
          type="button"
          onClick={() => setTurn((n) => n + 1)}
          aria-label={`Next announcement (${position} of ${count} showing)`}
          title="Next announcement"
          className="hidden sm:inline-flex items-center shrink-0 px-1.5 rounded text-dim hover:text-foreground hover:bg-surface-2 font-mono tabular-nums transition-colors"
        >{position}/{count}</button>
      )}
      <button
        onClick={() => dismissIds(active.map((a) => a.id))}
        aria-label="Dismiss announcements"
        className="absolute right-1 top-1/2 -translate-y-1/2 min-w-6 min-h-6 flex items-center justify-center text-dim hover:text-foreground transition-colors text-sm"
      >×</button>
    </div>
  );
}
