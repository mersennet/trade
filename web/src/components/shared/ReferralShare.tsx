'use client';
import { useEffect, useState } from 'react';

const TEXT = 'Trade on the Mersennet testnet with me: an exchange built into its own blockchain, with free test MRSN.';

/** Ways to pass a referral link on: a QR code for a phone, Telegram, X, and the device's own share sheet. */
export default function ReferralShare({ link }: { link: string }) {
  const [qr, setQr] = useState<string | null>(null);
  const [canShare, setCanShare] = useState(false);
  useEffect(() => { setCanShare(typeof navigator !== 'undefined' && typeof navigator.share === 'function'); }, []);
  useEffect(() => {
    let alive = true;
    // Made in the browser: the link is sent to nobody.
    import('qrcode')
      .then((m) => m.toString(link, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#0c0e0d', light: '#ffffff' } }))
      .then((svg) => { if (alive) setQr(svg); })
      .catch(() => {});
    return () => { alive = false; };
  }, [link]);
  const button = 'px-3 py-2 rounded-lg border border-border bg-surface-2 text-xs font-medium text-foreground hover:border-primary transition-colors';
  const u = encodeURIComponent(link);
  const t = encodeURIComponent(TEXT);
  return (
    <div className="mt-3 flex items-center gap-4 flex-wrap" data-testid="referral-share">
      <div className="w-[104px] h-[104px] rounded-lg bg-white p-1 shrink-0 [&>svg]:w-full [&>svg]:h-full" role="img" aria-label="QR code of your referral link" dangerouslySetInnerHTML={qr ? { __html: qr } : undefined} />
      <div className="min-w-0">
        <p className="text-xs text-dim mb-2">Scan it with a phone, or send it:</p>
        <div className="flex gap-2 flex-wrap">
          <a className={button} href={`https://t.me/share/url?url=${u}&text=${t}`} target="_blank" rel="noopener noreferrer">Telegram</a>
          <a className={button} href={`https://x.com/intent/post?text=${t}&url=${u}`} target="_blank" rel="noopener noreferrer">X</a>
          {canShare && <button type="button" className={button} onClick={() => { navigator.share({ title: 'Mersennet', text: TEXT, url: link }).catch(() => {}); }}>More ways</button>}
        </div>
      </div>
    </div>
  );
}
