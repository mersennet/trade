'use client';
import { useEffect, useRef, useState } from 'react';
import type { JsonRpcSigner } from 'ethers';
import { useWallet } from '@/hooks/useWallet';
import ReferralShare from '@/components/shared/ReferralShare';
import { useToast } from '@/components/shared/Toast';
import { api, type BuilderCode, type ReferralStatus } from '@/lib/api';
import { formatNumber } from '@/lib/utils';

const failureText = (e: unknown) => {
  const msg = (e as Error).message || '';
  return /rejected|denied/i.test(msg) ? 'Cancelled in wallet' : `Failed: ${msg}`;
};

const REFERRAL_BASE = 'https://trade.mersennet.com/?ref=';

/**
 * Copy `text`. The clipboard API needs a secure page and the browser's
 * permission (some in-app browsers refuse it): without it the text is selected,
 * in `field` when there is one, and the old copy command is tried.
 * 'selected': nothing was copied, the text is selected for a manual copy.
 */
async function copyText(text: string, field?: HTMLInputElement | null): Promise<'copied' | 'selected' | 'failed'> {
  try {
    if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); return 'copied'; }
  } catch { /* fall through to the selection */ }
  let target: HTMLInputElement | HTMLTextAreaElement | null = field ?? null;
  let temporary: HTMLTextAreaElement | null = null;
  if (!target) {
    temporary = document.createElement('textarea');
    temporary.value = text;
    temporary.readOnly = true;
    temporary.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
    document.body.appendChild(temporary);
    target = temporary;
  }
  let copied = false;
  try {
    target.focus();
    target.select();
    target.setSelectionRange(0, text.length);
    copied = document.execCommand('copy');
  } catch { /* the text stays selected */ }
  temporary?.remove();
  return copied ? 'copied' : field ? 'selected' : 'failed';
}

export default function ReferralsPage() {
  const { address, isConnected, signer, connect } = useWallet();
  const { toast } = useToast();
  const [myCodes, setMyCodes] = useState<BuilderCode[]>([]);
  const [newLabel, setNewLabel] = useState('');
  const [newCode, setNewCode] = useState('');
  const [referralPoints, setReferralPoints] = useState(0);
  const [referralStatus, setReferralStatus] = useState<ReferralStatus | null>(null);

  // Whose codes have been read: until then the page cannot say "you have no link yet".
  const [codesFor, setCodesFor] = useState<{ address: string; ok: boolean } | null>(null);

  const loadMyCodes = (addr: string) =>
    api.getBuilderCodesByOwner(addr)
      .then((r) => { setMyCodes(r.codes || []); setCodesFor({ address: addr, ok: true }); })
      .catch(() => { setCodesFor((c) => (c && c.address === addr && c.ok ? c : { address: addr, ok: false })); });

  useEffect(() => {
    if (address) {
      loadMyCodes(address);
      api.getPoints(address)
        .then((r) => setReferralPoints(r.referralPoints || 0))
        .catch(() => {});
      api.getReferralStatus(address).then(setReferralStatus).catch(() => {});
    }
  }, [address]);

  // The wallet signs the code and label; the API registers only codes their owner signed.
  const signAndCreate = async (owner: string, code?: string, label?: string) => {
    if (!signer) throw new Error('Connect your wallet first');
    const m = await api.getBuilderCodeMessage(owner, code, label);
    const signature = await (signer as JsonRpcSigner).signMessage(m.message);
    return api.createBuilderCode({ owner: m.owner, code: m.code, label: m.label, issuedAt: m.issuedAt, signature });
  };

  const createCode = async () => {
    if (!address) { toast('Connect wallet first', 'error'); return; }
    try {
      const res = await signAndCreate(address, newCode.trim() || undefined, newLabel.trim() || undefined);
      toast(`Builder code created: ${res.code}`, 'success');
      setNewLabel('');
      setNewCode('');
      // Refresh the list that is actually rendered ("Your Builder Codes").
      loadMyCodes(address);
    } catch (e) { toast(failureText(e), 'error'); }
  };

  const linkField = useRef<HTMLInputElement>(null);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const copyLink = async (code: string, field?: HTMLInputElement | null) => {
    const link = `${REFERRAL_BASE}${code}`;
    const outcome = await copyText(link, field);
    if (outcome === 'copied') {
      setCopiedCode(code);
      setTimeout(() => setCopiedCode((c) => (c === code ? null : c)), 2000);
      toast('Referral link copied', 'info');
    } else if (outcome === 'selected') {
      toast('The link is selected. Press Ctrl+C (Cmd+C on a Mac) to copy it.', 'info');
    } else {
      toast(`Copy this link by hand: ${link}`, 'info');
    }
  };

  // The referral link is any of the wallet's builder codes as ?ref=.
  const codesState = !address || codesFor?.address !== address ? 'loading' : codesFor.ok ? 'ready' : 'failed';
  const refCode = codesState === 'ready' ? myCodes[0]?.code : undefined;
  const [creatingLink, setCreatingLink] = useState(false);
  const createLink = async () => {
    if (!address) return;
    setCreatingLink(true);
    try {
      await signAndCreate(address);
      await loadMyCodes(address);
    } catch (e) { toast(failureText(e), 'error'); }
    finally { setCreatingLink(false); }
  };

  return (
    <div className="page-shell space-y-6">
      <div className="text-center mb-6">
        <h1 className="page-title">Referrals & Builder Codes</h1>
        <p className="page-sub mx-auto">Earn points by referring traders; tag your integration&apos;s orders with a builder code</p>
      </div>

      {/* The link first. Creating it registers a builder code, which the wallet
          must sign: it is never asked for without a click (no signature prompt
          on page load). */}
      <div className="max-w-2xl mx-auto bg-surface border border-border rounded-xl p-4" data-testid="referral-link-row">
        <h2 className="text-sm font-semibold text-foreground">Your referral link</h2>
        {!isConnected ? (
          <div className="mt-2 flex items-center justify-between flex-wrap gap-3">
            <p className="text-xs text-dim">Connect your wallet to see your link.</p>
            <button onClick={() => { connect().catch(() => {}); }} className="px-4 py-2 bg-primary hover:bg-primary-hover text-white rounded-lg text-xs font-medium transition-colors duration-200">
              Connect wallet
            </button>
          </div>
        ) : refCode ? (
          <>
            <div className="mt-2 flex items-stretch gap-2">
              <input
                ref={linkField}
                readOnly
                value={`${REFERRAL_BASE}${refCode}`}
                onFocus={(e) => e.currentTarget.select()}
                aria-label="Your referral link"
                data-testid="referral-link"
                className="flex-1 min-w-0 bg-surface-2 border border-border rounded-lg px-3 py-2 text-xs font-mono text-foreground outline-none focus:border-primary transition-colors duration-200"
              />
              <button
                onClick={() => copyLink(refCode, linkField.current)}
                data-testid="referral-copy"
                className="shrink-0 px-4 py-2 bg-primary hover:bg-primary-hover text-white rounded-lg text-xs font-medium transition-colors duration-200"
              >
                {copiedCode === refCode ? 'Copied' : 'Copy'}
              </button>
            </div>
            <ReferralShare link={`${REFERRAL_BASE}${refCode}`} />
            <p className="mt-3 text-xs text-dim">Anyone who opens this link and confirms it in the terminal counts as your referral.</p>
          </>
        ) : codesState === 'loading' ? (
          <div className="mt-2 h-[34px] rounded-lg bg-surface-2/70 animate-pulse" aria-label="Loading your link" />
        ) : codesState === 'failed' ? (
          <div className="mt-2 flex items-center justify-between flex-wrap gap-3">
            <p className="text-xs text-dim">Your link could not be loaded.</p>
            <button onClick={() => address && loadMyCodes(address)} className="px-4 py-2 bg-surface-2 border border-border hover:border-primary text-foreground rounded-lg text-xs font-medium transition-colors duration-200">
              Try again
            </button>
          </div>
        ) : (
          <div className="mt-2 flex items-center justify-between flex-wrap gap-3">
            <p className="text-xs text-dim max-w-md">
              You have no link yet. Creating it asks your wallet for one signature. It is free and sends no transaction.
            </p>
            <button onClick={createLink} disabled={creatingLink} data-testid="referral-create" className="px-4 py-2 bg-primary hover:bg-primary-hover text-white rounded-lg text-xs font-medium transition-colors duration-200 disabled:opacity-50">
              {creatingLink ? 'Waiting for your wallet…' : 'Create my link'}
            </button>
          </div>
        )}
      </div>

      {/* How attribution works: the referee signs a one-line statement once
          (ReferralConfirm on the trade page); the indexer then credits 10 % of
          their trading points to the referrer every few minutes. */}
      <div className="max-w-2xl mx-auto px-4 py-3 rounded-lg bg-primary/[0.06] border border-primary/20">
        <p className="text-xs text-foreground/85 leading-relaxed">
          <span className="text-primary font-semibold">How it works:</span> Share your link. When a trader opens it and connects a wallet, the terminal asks them to
          confirm the referral with one signature. That is what makes it trustworthy. From then on you earn <span className="font-mono">10%</span> of their trading points
          as a bonus (nothing is deducted from them), updated every few minutes. First code wins; self-referrals do not count.
          {referralStatus?.referredBy && (
            <> You were referred by code <span className="font-mono text-primary">{referralStatus.referredBy.code}</span>.</>
          )}
        </p>
      </div>

      <div className="grid md:grid-cols-2 gap-4">
        <div className="bg-surface border border-border rounded-xl p-4">
          <h3 className="text-xs font-medium text-foreground uppercase tracking-wider mb-2">Referral Program</h3>
          <p className="text-sm text-dim mb-3">Earn 10% of referred traders&apos; trading points</p>
          <div className="space-y-2">
            <div className="flex justify-between text-sm">
              <span className="text-dim">Your Referral Points</span>
              <span className="text-foreground font-medium font-mono">{formatNumber(referralPoints)}</span>
            </div>
            <div className="flex justify-between text-sm">
              <span className="text-dim">Traders you referred</span>
              <span className="text-foreground font-medium font-mono">{referralStatus?.referees ?? 0}</span>
            </div>
          </div>
        </div>
        <div className="bg-surface border border-border rounded-xl p-4">
          <h3 className="text-xs font-medium text-foreground uppercase tracking-wider mb-2">Builder Codes</h3>
          <p className="text-sm text-dim mb-3">
            {/* The testnet charges no trading fee, so a builder code has no fee to share: it
                attributes orders (and their volume) to the integration that sent them. */}
            Orders sent with your builder code are attributed to you. The testnet charges no trading fee, so there is no fee share.
          </p>
          <div className="space-y-2">
            <div className="flex justify-between text-sm">
              <span className="text-dim">Your Codes</span>
              <span className="text-foreground font-medium font-mono">{myCodes.length}</span>
            </div>
            <div className="flex justify-between text-sm">
              <span className="text-dim">Total Volume</span>
              <span className="text-foreground font-medium font-mono">{formatNumber(myCodes.reduce((s, c) => s + (Number(c.total_volume) || 0), 0))} MRSN</span>
            </div>
          </div>
        </div>
      </div>

      {isConnected && (
        <div className="bg-surface border border-border rounded-xl p-4">
          <h3 className="text-xs font-medium text-foreground uppercase tracking-wider mb-3">Create Builder Code</h3>
          <div className="flex flex-wrap gap-2">
            <input value={newCode} onChange={(e) => setNewCode(e.target.value)} placeholder="Code (optional, auto-generated)" className="flex-1 min-w-[12rem] bg-surface-2 border border-border rounded-lg px-3 py-2 text-sm text-foreground outline-none focus:border-primary transition-colors duration-200" />
            <input value={newLabel} onChange={(e) => setNewLabel(e.target.value)} placeholder="Label" className="flex-1 sm:flex-none sm:w-32 bg-surface-2 border border-border rounded-lg px-3 py-2 text-sm text-foreground outline-none focus:border-primary transition-colors duration-200" />
            <button onClick={createCode} className="px-4 py-2 bg-primary hover:bg-primary-hover text-white rounded-lg text-sm font-medium hover:shadow-[0_0_16px_rgba(43,217,106,0.15)] transition-all duration-200">
              Create
            </button>
          </div>
        </div>
      )}

      {myCodes.length > 0 && (
        <div className="bg-surface border border-border rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-border">
            <h3 className="text-xs font-medium text-foreground uppercase tracking-wider">Your Builder Codes</h3>
          </div>
          <div className="divide-y divide-border">
            {myCodes.map((c) => (
              <div key={c.code} className="flex items-center justify-between px-4 py-3">
                <div>
                  <p className="text-sm font-mono text-foreground">{c.code}</p>
                  <p className="text-xs text-dim">{c.label || 'No label'} | <span className="font-mono">{c.total_orders}</span> orders | <span className="font-mono">{formatNumber(Number(c.total_volume))} MRSN</span> volume</p>
                </div>
                <button onClick={() => copyLink(c.code)} className="shrink-0 px-3 py-1 bg-surface-2 text-dim hover:text-muted rounded text-xs transition-colors duration-200">
                  {copiedCode === c.code ? 'Copied' : 'Copy link'}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
