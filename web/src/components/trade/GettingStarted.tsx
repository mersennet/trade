'use client';
import { useEffect, useState } from 'react';
import { faucetUrl } from '@/lib/links';
import { useStore } from '@/stores/useStore';
import { useWallet } from '@/hooks/useWallet';
import { cn } from '@/lib/utils';
import { getDefaultChain } from '@/lib/chain';
import { startPoll } from '@/lib/poll';
import { startTour } from '@/components/trade/OnboardingTour';

/**
 * First-trade checklist shown until the wallet has completed the onboarding
 * loop: connect → fund → deposit → enable one-click → first order. Dismissal
 * is persisted per wallet. Hyperliquid prompts "Enable trading" after the
 * first deposit; this covers the whole ramp.
 *
 * Every step is a row — including the completed "Connect a wallet" — so the
 * count and the list agree ("2 of 5 done" used to show four rows). Pending
 * steps carry their number, not an empty circle: an empty circle reads as a
 * radio button and invites a click that does nothing.
 *
 * "Get testnet MRSN" is one click: Claim opens the faucet in a new tab with
 * the wallet filled in, and the row ticks itself when the MRSN arrives (the
 * balance is read from the chain every few seconds while the step is open,
 * and at once when the visitor comes back to this tab).
 *
 * Once the first order has been placed (or four steps are done) the list has
 * done its job: it folds to one line naming the step that is left and opens
 * again on click. The × hides it for good for that wallet.
 */
const dismissKey = (address: string) => `mersennet-trade_onboarding_done_${address.toLowerCase()}`;
const firstOrderKey = (address: string) => `mersennet-trade_first_order_${address.toLowerCase()}`;
const readFlag = (key: string) => {
  try { return localStorage.getItem(key) === '1'; } catch { return false; }
};
const writeFlag = (key: string) => {
  try { localStorage.setItem(key, '1'); } catch { /* storage unavailable: lasts for this visit */ }
};

export default function GettingStarted() {
  const { address, isConnected } = useWallet();
  const balance = useStore((s) => Number(s.wallet.balance) || 0);
  const collateral = useStore((s) => Number(s.wallet.collateral) || 0);
  const positions = useStore((s) => s.positions);
  const orders = useStore((s) => s.orders);
  const oneClickEnabled = useStore((s) => s.oneClickEnabled);
  const setShowSettings = useStore((s) => s.setShowSettings);
  const requestDeposit = useStore((s) => s.requestDeposit);
  const requestFirstOrder = useStore((s) => s.requestFirstOrder);
  const marketBase = useStore((s) => s.market.base);
  const requestConnect = useStore((s) => s.requestConnect);
  const positionsOwner = useStore((s) => s.positionsOwner);
  // Both flags are per wallet, and the wallet reconnects after the first
  // render: they are read when the address changes, not once at mount.
  const [flags, setFlags] = useState<{ address: string | null; dismissed: boolean; ordered: boolean }>(
    { address: null, dismissed: false, ordered: false },
  );
  const [expanded, setExpanded] = useState(false);
  // Set by the Claim click: the row then says it is waiting, and the balance is read more often.
  const [claimOpened, setClaimOpened] = useState(false);
  const setWallet = useStore((s) => s.setWallet);
  const account = address ?? null;
  if (flags.address !== account) {
    setFlags({
      address: account,
      dismissed: !!account && readFlag(dismissKey(account)),
      ordered: !!account && readFlag(firstOrderKey(account)),
    });
    setExpanded(false);
    setClaimOpened(false);
  }
  // An open position or resting order proves the first order; remember it, so
  // the step stays done after the position is closed or the order fills.
  const hasOrderNow = !!address
    && ((positions.length > 0 && positionsOwner === address.toLowerCase())
      || orders.some((o) => o.owner?.toLowerCase() === address.toLowerCase()));
  if (hasOrderNow && flags.address === account && !flags.ordered) setFlags({ ...flags, ordered: true });
  useEffect(() => {
    if (address && hasOrderNow) writeFlag(firstOrderKey(address));
  }, [address, hasOrderNow]);
  const dismissed = flags.dismissed;

  // The faucet step, while it is open: read the wallet's balance from the chain
  // until the claim lands, then stop (the step is done and this effect ends).
  const awaitingFunds = isConnected && !!address && !dismissed && balance <= 0 && collateral <= 0;
  useEffect(() => {
    if (!awaitingFunds || !address) return;
    let alive = true;
    const read = async () => {
      const res = await fetch(getDefaultChain().rpcUrls[0], {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getBalance', params: [address, 'latest'] }),
      });
      const json = await res.json();
      if (!alive || typeof json.result !== 'string') return;
      const wei = BigInt(json.result);
      // Still the same wallet, and something arrived: the store's balance ticks the step.
      if (wei > 0n && useStore.getState().wallet.address?.toLowerCase() === address.toLowerCase()) {
        setWallet({ balance: wei.toString() });
      }
    };
    const readNow = () => { read().catch(() => { /* the next read tries again */ }); };
    readNow();
    const stop = startPoll(read, claimOpened ? 3000 : 8000);
    window.addEventListener('focus', readNow);
    return () => { alive = false; stop(); window.removeEventListener('focus', readNow); };
  }, [awaitingFunds, address, claimOpened, setWallet]);

  // Before a wallet is connected the whole ramp is one step; make it the
  // obvious first action instead of an empty account panel.
  if (!isConnected || !address) {
    return (
      <div className="bg-surface border border-primary/20 rounded-xl md:rounded-none md:border-0 md:border-b p-3 shrink-0" data-testid="getting-started">
        <div className="flex items-baseline justify-between mb-2">
          <p className="text-[11px] font-semibold text-foreground">
            Getting started <span className="text-dim font-normal">· 0 of 5 done</span>
          </p>
          {/* The tour points at the desktop layout: a phone shows one part at a time. */}
          <button type="button" onClick={startTour} className="hidden md:block text-[10px] text-dim hover:text-foreground underline underline-offset-2" data-testid="show-me-around">Show me around</button>
        </div>
        <div className="flex items-center gap-2">
          <StepMark n={1} done={false} current />
          <span className="text-[11px] flex-1 text-foreground">Connect a wallet <span className="block text-[10px] text-dim">Testnet: free tokens, nothing at stake.</span></span>
          <button
            onClick={() => requestConnect()}
            className="text-[10px] text-primary hover:underline font-medium"
          >Connect</button>
        </div>
      </div>
    );
  }
  if (dismissed) return null;

  const connected = isConnected && !!address;
  const steps = [
    {
      label: 'Connect a wallet',
      done: connected,
      action: null,
      note: null,
    },
    {
      label: 'Get testnet MRSN',
      note: claimOpened ? 'Waiting for your MRSN. This ticks by itself.' : null,
      // Having collateral implies the faucet step happened — don't show
      // step 2 done while step 1 is pending just because gas was spent.
      done: balance > 0 || collateral > 0,
      action: (
        <a
          href={faucetUrl(address)}
          target="_blank"
          rel="noopener"
          onClick={() => setClaimOpened(true)}
          title="Opens the faucet in a new tab with this wallet filled in"
          data-testid="faucet-claim"
          className="text-[10px] text-primary hover:underline font-medium whitespace-nowrap"
        >{claimOpened ? 'Open faucet' : 'Claim'}<span className="sr-only"> testnet MRSN from the faucet (opens in a new tab)</span></a>
      ),
    },
    {
      // `collateral` is the margin the chain counts: native MRSN plus
      // registered token collateral (USDC at its weight), so a USDC-only
      // deposit completes this step too.
      label: 'Deposit collateral',
      note: null,
      done: collateral > 0,
      action: (
        <button
          onClick={() => requestDeposit()}
          className="text-[10px] text-primary hover:underline font-medium"
        >Deposit</button>
      ),
    },
    {
      // Before the first order: with it enabled the order needs no wallet popup.
      label: 'Enable one-click trading',
      note: null,
      done: oneClickEnabled,
      action: (
        <button
          onClick={() => setShowSettings(true)}
          className="text-[10px] text-primary hover:underline font-medium"
        >Settings</button>
      ),
    },
    {
      label: 'Place first order',
      note: null,
      done: hasOrderNow || flags.ordered,
      // Prefill the smallest real trade — a 1-unit market buy on the selected
      // market — and bring the ticket on screen; the user only presses Buy.
      action: collateral > 0 ? (
        <button
          onClick={() => requestFirstOrder()}
          className="text-[10px] text-primary hover:underline font-medium"
        >Try 1 {marketBase} market buy</button>
      ) : null,
    },
  ];

  const doneCount = steps.filter((s) => s.done).length;
  if (doneCount === steps.length) return null;
  const currentIdx = steps.findIndex((s) => !s.done);

  const dismiss = () => {
    writeFlag(dismissKey(address));
    setFlags((f) => ({ ...f, dismissed: true }));
  };

  const firstOrderDone = steps[steps.length - 1].done;
  const collapsible = firstOrderDone || doneCount >= 4;
  const collapsed = collapsible && !expanded;
  const next = steps[currentIdx];

  const dismissButton = (
    <button
      onClick={dismiss}
      aria-label="Hide the getting started checklist for good"
      title="Hide for good"
      className="text-dim hover:text-foreground text-xs leading-none px-1 py-1 shrink-0"
    >×</button>
  );

  if (collapsed) {
    return (
      <div className="bg-surface border border-primary/20 rounded-xl md:rounded-none md:border-0 md:border-b px-3 py-1.5 shrink-0 flex items-center gap-1" data-testid="getting-started">
        <button
          onClick={() => setExpanded(true)}
          aria-expanded={false}
          aria-label={`Getting started: ${doneCount} of ${steps.length} done. Next: ${next.label}. Show the checklist`}
          title="Getting started: show the checklist"
          className="flex-1 min-w-0 flex items-center gap-1.5 text-left text-[10px] text-dim hover:text-foreground transition-colors py-0.5"
        >
          {/* The 280 px desktop column has no room for the title: the list
              icon stands in for it there; a phone shows the whole line. */}
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-primary min-[360px]:max-md:hidden" aria-hidden>
            <path d="m3 7 2 2 4-4" /><path d="m3 17 2 2 4-4" /><line x1="13" y1="7" x2="21" y2="7" /><line x1="13" y1="17" x2="21" y2="17" />
          </svg>
          <span className="truncate">
            <span className="hidden min-[360px]:max-md:inline"><span className="font-semibold text-foreground">Getting started</span>{' · '}</span>
            {doneCount} of {steps.length}{' · '}
            <span className="text-foreground">{next.label}</span>
          </span>
          <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" className="shrink-0" aria-hidden><polyline points="6 9 12 15 18 9" /></svg>
        </button>
        {dismissButton}
      </div>
    );
  }

  return (
    <div className="bg-surface border border-primary/20 rounded-xl md:rounded-none md:border-0 md:border-b p-3 shrink-0" data-testid="getting-started">
      <div className="flex items-center justify-between mb-2">
        {collapsible ? (
          <button
            onClick={() => setExpanded(false)}
            aria-expanded
            title="Fold the checklist"
            className="flex items-center gap-1.5 text-[11px] font-semibold text-foreground hover:text-primary-bright transition-colors"
          >
            <span>Getting started <span className="text-dim font-normal">· {doneCount} of {steps.length} done</span></span>
            <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" className="text-dim rotate-180"><polyline points="6 9 12 15 18 9" /></svg>
          </button>
        ) : (
          <p className="text-[11px] font-semibold text-foreground">
            Getting started <span className="text-dim font-normal">· {doneCount} of {steps.length} done</span>
          </p>
        )}
        {dismissButton}
      </div>
      <div className="space-y-1.5">
        {steps.map((s, i) => (
          <div key={s.label} className="flex items-center gap-2">
            <StepMark n={i + 1} done={s.done} current={i === currentIdx} />
            <span className={cn('text-[11px] flex-1', s.done ? 'text-dim line-through' : i === currentIdx ? 'text-foreground' : 'text-dim')}>
              {s.label}
              {!s.done && s.note && (
                <span className="flex items-start gap-1.5 text-[10px] text-dim" role="status">
                  <span aria-hidden className="w-1.5 h-1.5 mt-[5px] rounded-full bg-yellow animate-pulse motion-reduce:animate-none shrink-0" />
                  {s.note}
                </span>
              )}
            </span>
            {!s.done && s.action}
          </div>
        ))}
      </div>
    </div>
  );
}

/** Green check when done; otherwise the step number — yellow for the next step, dim for the ones after. */
function StepMark({ n, done, current }: { n: number; done: boolean; current: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        'w-3.5 h-3.5 rounded-sm flex items-center justify-center shrink-0 text-[8px] font-mono font-bold leading-none select-none',
        done
          ? 'bg-green/20 text-green'
          : current
            ? 'bg-yellow/15 text-yellow'
            : 'bg-surface-2 text-dim',
      )}
    >
      {done ? '✓' : n}
    </span>
  );
}
