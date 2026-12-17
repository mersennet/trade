'use client';
import { useMemo, useState, useEffect, useCallback, useRef } from 'react';
import { faucetUrl } from '@/lib/links';
import Link from 'next/link';
import { useStore } from '@/stores/useStore';
import { useWallet } from '@/hooks/useWallet';
import { useToast } from '@/components/shared/Toast';
import { readRpc } from '@/lib/readRpc';
import { api } from '@/lib/api';
import { formatNumber, formatPoints, cn } from '@/lib/utils';
import { explorerTx, MERSENNET_TESTNET } from '@/lib/chain';
import {
  depositCollateral, withdrawCollateral,
  getCollateralAssets, getTokenWalletBalance, getTokenCollateralBalance,
  depositTokenCollateral, withdrawTokenCollateral,
  type CollateralAsset,
} from '@/lib/collateral';
import { startPoll } from '@/lib/poll';
import TelegramAlerts from '@/components/shared/TelegramAlerts';
import Disclosure from '@/components/trade/Disclosure';
import type { ClobProtocol } from '@/lib/api';

// Test USDC stops counting as margin at this block (chain 131071); the chain
// then reports its weight as zero and the row switches to withdraw-only.
const USDC_MARGIN_OFF = { token: '0xa44b23d1d0c0133da71dece399d5d5ade6dd22d1', height: 2_670_700, when: '~Fri 16 Oct 11:10 UTC' };

export default function AccountPanel({ compact = false }: { compact?: boolean } = {}) {
  const { positions } = useStore();
  const collateral = useStore((s) => Number(s.wallet.collateral) || 0);
  // Native part of the margin — the only part a native (MRSN) withdrawal can move.
  const collateralNative = useStore((s) => Number(s.wallet.collateralNative) || 0);
  const setWallet = useStore((s) => s.setWallet);
  const { address, balance, provider, isConnected } = useWallet();
  const { toast } = useToast();
  const [showTransfer, setShowTransfer] = useState(false);
  const [transferMode, setTransferMode] = useState<'deposit' | 'withdraw'>('deposit');
  const [transferAmount, setTransferAmount] = useState('');
  const [transferring, setTransferring] = useState(false);
  const [walletMrsn, setWalletMrsn] = useState(0);
  // Registered ERC-20 collateral (USDC today; the chain allowlist is dynamic).
  const [tokenAssets, setTokenAssets] = useState<CollateralAsset[]>([]);
  const [tokenBalances, setTokenBalances] = useState<Record<string, { wallet: number; deposited: number }>>({});
  // 'MRSN' or a registered token symbol — which asset the transfer panel moves.
  const [transferAsset, setTransferAsset] = useState('MRSN');
  // A token whose margin weight is zero takes no deposits, only withdrawals.
  const assetChoices = transferMode === 'deposit' ? tokenAssets.filter((a) => a.weightBps > 0) : tokenAssets;
  const shownAsset = transferAsset === 'MRSN' || assetChoices.some((a) => a.symbol === transferAsset) ? transferAsset : 'MRSN';
  if (shownAsset !== transferAsset) setTransferAsset(shownAsset);
  const [feeTier, setFeeTier] = useState<{ name: string; makerFee: number; takerFee: number } | null>(null);
  const [feesCharged, setFeesCharged] = useState(false);
  const [points, setPoints] = useState<{ total: number; tier: string } | null>(null);

  // Points balance chip (Paradex keeps XP visible while trading).
  useEffect(() => {
    if (!address) return;
    api.getPoints(address)
      .then((r) => setPoints({ total: r.totalPoints, tier: r.tier }))
      .catch(() => {});
  }, [address]);

  // Fee tier from 30d volume (protocol tiers come from /api/v1/stats).
  useEffect(() => {
    if (!address) return;
    Promise.all([api.getStats(), api.getTraderProfile(address)])
      .then(([stats, profile]) => {
        const tiers = (stats.feeTiers || []) as { name: string; minVolume: number; makerFee: number; takerFee: number }[];
        const vol = Number(profile?.stats?.['monthly']?.volume ?? profile?.stats?.['alltime']?.volume ?? 0);
        const tier = [...tiers].sort((a, b) => b.minVolume - a.minVolume).find((t) => vol >= t.minVolume) || tiers[0];
        if (tier) setFeeTier(tier);
        setFeesCharged(stats.feesCharged === true);
      })
      .catch(() => {});
  }, [address]);

  // The header's Deposit button navigates here and bumps this timestamp —
  // open the transfer panel in deposit mode when it fires.
  const depositRequestTs = useStore((s) => s.depositRequestTs);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [flash, setFlash] = useState(false);
  useEffect(() => {
    if (!depositRequestTs) return;
    setTransferMode('deposit');
    setShowTransfer(true);
    // The panel sits at the bottom of the right column (or inside the mobile
    // Trade sheet): bring it on screen and flash it so the click visibly did
    // something ("deposit doesn't work" report, 17 Sep).
    const t = setTimeout(() => {
      panelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setFlash(true);
      setTimeout(() => setFlash(false), 1600);
    }, 120);
    return () => clearTimeout(t);
  }, [depositRequestTs]);

  const refreshBalances = useCallback(async () => {
    if (!address || !provider) { setWalletMrsn(0); setTokenBalances({}); return; }
    try {
      const { ethers } = await import('ethers');
      type EthersLike = typeof import('ethers');
      const e = ethers as EthersLike;
      // Native MRSN balance, read from the Mersennet RPC directly so it is
      // correct even when the wallet provider briefly serves another chain
      // (Rabby right after an add/switch).
      const rpc = await readRpc();
      const bal = await rpc.getBalance(address);
      setWalletMrsn(Number(e.formatEther(bal)));
    } catch { /* ignore */ }
    // Registered token collateral (USDC): wallet balance + deposited margin.
    try {
      const assets = await getCollateralAssets();
      setTokenAssets(assets);
      const entries = await Promise.all(
        assets.map(async (a) => {
          const [wallet, deposited] = await Promise.all([
            getTokenWalletBalance(address, a).catch(() => 0),
            getTokenCollateralBalance(address, a).catch(() => 0),
          ]);
          return [a.symbol, { wallet, deposited }] as const;
        }),
      );
      setTokenBalances(Object.fromEntries(entries));
    } catch { /* ignore */ }
  }, [address, provider]);

  useEffect(() => {
    refreshBalances();
    if (!address) return;
    return startPoll(refreshBalances, 12_000);
  }, [address, refreshBalances]);

  // Maintenance margin from the chain (0 until the settlement switch): drives
  // the liquidation-risk banner below. Refreshed every minute.
  const [protocol, setProtocol] = useState<ClobProtocol | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => api.getProtocol().then((p) => { if (alive) setProtocol(p); }).catch(() => {});
    load();
    const stop = startPoll(load, 60_000);
    return () => { alive = false; stop(); };
  }, []);
  const warnedRef = useRef(false);

  const stats = useMemo(() => {
    const totalUnrealizedPnl = positions.reduce((sum, p) => sum + (p.unrealizedPnl || 0), 0);
    const totalNotional = positions.reduce((sum, p) => {
      const size = Math.abs(Number(p.size));
      const mark = p.markPrice || Number(p.entryPrice);
      return sum + (size * mark);
    }, 0);
    const accountEquity = collateral + totalUnrealizedPnl;
    // provider.getBalance returns the wallet's native MRSN balance (18 decimals).
    const nativeBalance = Number(balance || '0') / 1e18;

    // Liquidation math (settlement era): equity vs maintenance margin.
    const mmBps = protocol?.settlementActive ? Number(protocol.maintenanceMarginBps || 0) : 0;
    const imBps = protocol?.settlementActive ? Number(protocol.initialMarginBps || 0) : 0;
    const maintenance = totalNotional * mmBps / 10_000;
    // What new orders can use: equity above the initial margin open positions need.
    const availableMargin = Math.max(0, accountEquity - totalNotional * imBps / 10_000);
    // Margin ratio as exchanges show it: maintenance margin over equity (100% = liquidation).
    const marginRatio = maintenance > 0 ? (accountEquity > 0 ? Math.min(100, (maintenance / accountEquity) * 100) : 100) : 0;
    const liqRatio = maintenance > 0 ? accountEquity / maintenance : Infinity;
    const liqRisk = maintenance > 0 && liqRatio < 1.6;
    const liquidatable = maintenance > 0 && accountEquity <= maintenance;

    return { accountEquity, totalUnrealizedPnl, totalNotional, marginRatio, availableMargin, nativeBalance, maintenance, liqRatio, liqRisk, liquidatable, mmBps };
  }, [positions, collateral, balance, protocol]);
  useEffect(() => {
    if (stats.liqRisk && !warnedRef.current) {
      warnedRef.current = true;
      toast(stats.liquidatable ? 'Your account is liquidatable: the keeper can close positions now. Deposit collateral or reduce size.' : `Liquidation risk: equity is ${stats.liqRatio.toFixed(2)}× maintenance margin. Deposit collateral or reduce size.`, 'warning');
    }
    if (!stats.liqRisk) warnedRef.current = false;
  }, [stats.liqRisk, stats.liquidatable, stats.liqRatio, toast]);

  if (!isConnected) {
    // A preview of what the panel holds, and the three steps to get there,
    // instead of a blank prompt.
    return (
      <div className={cn('bg-surface border border-border rounded-xl md:border-0 md:rounded-none p-3 shrink-0', compact && 'md:border-t')}>
        <h2 className="text-[11px] text-dim font-medium uppercase tracking-wider mb-2">Account</h2>
        <div className="space-y-1.5 opacity-60 select-none" aria-hidden>
          {[['Equity', '- MRSN'], ['Unrealized PnL', '-'], ['Margin used', '-'], ['Available', '-']].map(([k, v]) => (
            <div key={k} className="flex items-center justify-between"><span className="text-[11px] text-dim">{k}</span><span className="text-xs font-mono text-foreground/60">{v}</span></div>
          ))}
        </div>
        <div className="mt-3 pt-3 border-t border-border/60 space-y-1.5">
          <p className="text-[11px] text-muted leading-relaxed">Testnet MRSN is free. Connect, claim from the faucet, deposit as collateral, trade.</p>
          <div className="flex gap-1.5">
            <button onClick={() => useStore.getState().requestConnect()} className="flex-1 py-1.5 text-[10px] font-semibold uppercase tracking-wider bg-primary text-[#02120a] rounded-md">Connect</button>
            <a href={faucetUrl(address)} target="_blank" rel="noopener noreferrer" className="flex-1 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-center border border-border rounded-md text-foreground hover:border-primary/40">Faucet ↗</a>
          </div>
        </div>
      </div>
    );
  }

  // The same blocks serve the full panel and the compact one (desktop trade screen).
  const marginBalanceRow = (
    <div className="flex items-center justify-between">
      <span className="text-[11px] text-dim">Margin Balance</span>
      <span className="text-xs font-mono font-medium text-foreground">{formatNumber(collateral, 2)} MRSN</span>
    </div>
  );
  const ratioBar = (
    <div className="h-1 bg-surface-2 rounded-full overflow-hidden" title="Margin ratio: maintenance margin / equity (at 100% the keeper can liquidate)">
      <div
        className={cn(
          'h-full rounded-full transition-all duration-500',
          stats.marginRatio > 80 ? 'bg-red' : stats.marginRatio > 50 ? 'bg-yellow' : 'bg-green'
        )}
        style={{ width: `${Math.min(100, stats.marginRatio)}%` }}
      />
    </div>
  );
  const notionalRows = (
    <>
      <div className="flex items-center justify-between">
        <span className="text-[11px] text-dim">Open Notional</span>
        <span className="text-xs font-mono font-medium text-foreground/70">{formatNumber(stats.totalNotional, 2)} MRSN</span>
      </div>
      {stats.mmBps > 0 && stats.totalNotional > 0 && (
        <div className="flex items-center justify-between" title={`Maintenance margin is ${stats.mmBps / 100}% of open notional; below it the keeper liquidates.`}>
          <span className="text-[11px] text-dim">Maintenance margin</span>
          <span className={cn('text-xs font-mono font-medium', stats.liqRisk ? 'text-red' : 'text-foreground/70')}>{formatNumber(stats.maintenance, 2)} MRSN · equity {Number.isFinite(stats.liqRatio) ? `${stats.liqRatio.toFixed(2)}×` : '-'}</span>
        </div>
      )}
    </>
  );
  const liqAlert = stats.liqRisk && (
    <div className="rounded-lg border border-red/50 bg-red/10 px-3 py-2 text-[11px] text-red leading-relaxed" role="alert">
      {stats.liquidatable
        ? <>Your account is <b>liquidatable</b>: equity {formatNumber(stats.accountEquity, 2)} MRSN is at or below maintenance {formatNumber(stats.maintenance, 2)} MRSN. The keeper can close positions any moment. Deposit collateral or reduce size now.</>
        : <><b>Liquidation risk.</b> Equity {formatNumber(stats.accountEquity, 2)} MRSN is {stats.liqRatio.toFixed(2)}× maintenance ({formatNumber(stats.maintenance, 2)} MRSN); liquidation at 1.0×. Deposit collateral or reduce size.</>}
    </div>
  );
  const walletRows = (
    <>
      {/* Native MRSN is both the gas asset and the depositable balance —
          one row, not two rows disagreeing about the same number. */}
      <div className="flex items-center justify-between" title="Native MRSN in your wallet: pays gas, and is what you deposit as collateral">
        <span className="text-[11px] text-dim">Wallet (gas)</span>
        <span className={cn(
          'text-xs font-mono font-medium',
          walletMrsn < 1 ? 'text-yellow' : 'text-foreground',
        )}>
          {formatNumber(walletMrsn, walletMrsn >= 1 ? 2 : 4)} MRSN
        </span>
      </div>
      {/* Registered token collateral (multi-collateral margin, e.g. USDC at
          90% weight). One row per asset: deposited margin + wallet balance. */}
      {tokenAssets.map((a) => {
        const b = tokenBalances[a.symbol];
        if (!b) return null;
        return (
          <div
            key={a.token}
            className="flex items-center justify-between"
            title={a.weightBps > 0
              ? `${a.symbol} margin collateral, counted at ${(a.weightBps / 100).toFixed(0)}% of value · wallet balance ${formatNumber(b.wallet, 2)}`
              : `${a.symbol} no longer counts as margin and is no longer accepted as a deposit; what you deposited can be withdrawn at any time`}
          >
            <span className="text-[11px] text-dim">{a.symbol} Collateral</span>
            <span className="text-xs font-mono font-medium text-foreground text-right">
              {formatNumber(b.deposited, 2)}
              {b.deposited > 0 && a.weightBps > 0 && <span className="text-dim"> → {formatNumber(b.deposited * a.weightBps / 10_000, 2)} MRSN margin</span>}
              <span className="block text-[10px] text-dim font-normal">
                {formatNumber(b.wallet, 2)} in wallet · {a.weightBps > 0 ? `counts at ${(a.weightBps / 100).toFixed(0)}%` : 'no longer counts as margin · withdraw anytime'}
              </span>
              {a.weightBps > 0 && b.deposited > 0 && a.token.toLowerCase() === USDC_MARGIN_OFF.token && (
                <span className="block text-[10px] text-yellow font-normal">
                  stops counting as margin at block {USDC_MARGIN_OFF.height.toLocaleString()} ({USDC_MARGIN_OFF.when})
                </span>
              )}
            </span>
          </div>
        );
      })}
      {(feeTier || !feesCharged) && (
        <div className="flex items-center justify-between" title={feesCharged ? 'Your fee tier from 30d trading volume (maker / taker)' : 'The testnet charges no trading fee'}>
          <span className="text-[11px] text-dim">{feesCharged ? 'Fee Tier' : 'Fees'}</span>
          <span className="text-xs font-mono font-medium text-primary">
            {feesCharged && feeTier
              ? `${feeTier.name} · ${(feeTier.makerFee * 100).toFixed(3)}%/${(feeTier.takerFee * 100).toFixed(3)}%`
              : '0% on testnet'}
          </span>
        </div>
      )}
      {points && points.total > 0 && (
        <div className="flex items-center justify-between" title="Mersennet points balance">
          <span className="text-[11px] text-dim">Points</span>
          <Link href="/points" className="text-xs font-mono font-medium text-yellow hover:underline">
            {formatPoints(points.total)} · {points.tier}
          </Link>
        </div>
      )}
    </>
  );
  const transferButtons = (
    <div className="flex gap-px bg-background rounded-md border border-border overflow-hidden mt-1">
      <button
        onClick={() => { setShowTransfer(true); setTransferMode('deposit'); }}
        className="flex-1 py-1.5 text-[11px] font-semibold bg-surface-2 text-foreground hover:bg-foreground/[0.07] transition-colors"
      >Deposit</button>
      <button
        onClick={() => { setShowTransfer(true); setTransferMode('withdraw'); }}
        className="flex-1 py-1.5 text-[11px] font-semibold bg-surface-2 text-dim hover:text-foreground transition-colors"
      >Withdraw</button>
    </div>
  );
  const transferPanel = showTransfer && (
    <div className="p-2.5 bg-surface-2 rounded-lg border border-border space-y-2">
      <div className="flex gap-0.5 p-0.5 bg-surface rounded-md">
        <button onClick={() => setTransferMode('deposit')} className={cn(
          'flex-1 py-1.5 text-[11px] font-semibold rounded transition-all',
          transferMode === 'deposit' ? 'bg-green/10 text-green' : 'text-dim'
        )}>Deposit</button>
        <button onClick={() => setTransferMode('withdraw')} className={cn(
          'flex-1 py-1.5 text-[11px] font-semibold rounded transition-all',
          transferMode === 'withdraw' ? 'bg-red/10 text-red' : 'text-dim'
        )}>Withdraw</button>
      </div>
      {/* Asset selector — native MRSN plus every token the chain accepts as
          margin (mersennet_orders_getCollateralAssets; USDC at 90% today —
          the faucet's USDT/DAI are not registered, so they are not offered).
          Segmented up to three assets, a dropdown beyond that. */}
      {assetChoices.length > 0 && assetChoices.length <= 2 && (
        <div className="flex gap-0.5 p-0.5 bg-surface rounded-md">
          {['MRSN', ...assetChoices.map((a) => a.symbol)].map((sym) => (
            <button
              key={sym}
              onClick={() => setTransferAsset(sym)}
              className={cn(
                'flex-1 py-1 text-[11px] font-semibold rounded transition-all',
                transferAsset === sym ? 'bg-primary/10 text-primary' : 'text-dim hover:text-foreground'
              )}
            >{sym}</button>
          ))}
        </div>
      )}
      {assetChoices.length > 2 && (
        <select
          value={transferAsset}
          onChange={(e) => setTransferAsset(e.target.value)}
          aria-label="Collateral asset"
          className="w-full bg-surface border border-border rounded-md px-2 py-1.5 text-[11px] font-semibold text-foreground outline-none focus:border-primary/40"
        >
          <option value="MRSN">MRSN</option>
          {assetChoices.map((a) => <option key={a.token} value={a.symbol}>{a.symbol} · {a.weightBps > 0 ? `counts at ${(a.weightBps / 100).toFixed(0)}%` : 'withdraw only'}</option>)}
        </select>
      )}
      <div className="relative">
        <input
          type="number"
          value={transferAmount}
          onChange={(e) => setTransferAmount(e.target.value)}
          placeholder="0.00"
          className="w-full bg-surface border border-border rounded-lg px-3 py-2 text-sm font-mono text-foreground outline-none focus:border-primary/40"
        />
        <button
          onClick={async () => {
            // Floor to the cent: rounding up asks for more than the balance and the transfer fails.
            const floorCents = (x: number) => (Math.floor(x * 100 + 1e-6) / 100).toFixed(2);
            if (transferAsset === 'MRSN') {
              if (transferMode === 'deposit') { setTransferAmount(floorCents(Math.max(0, walletMrsn - 0.01))); return; }
              // Open positions keep their maintenance margin, so a withdrawal can release less than is deposited.
              const r = address ? await api.getCollateral(address).catch(() => null) : null;
              setTransferAmount(floorCents(Math.min(collateralNative, r?.withdrawable ?? collateralNative)));
            } else {
              const b = tokenBalances[transferAsset];
              setTransferAmount(floorCents(transferMode === 'deposit' ? b?.wallet ?? 0 : b?.deposited ?? 0));
            }
          }}
          className="absolute right-2 top-1/2 -translate-y-1/2 text-[10px] text-primary font-medium hover:underline"
        >MAX</button>
      </div>
      <button
        onClick={async () => {
          if (!address || !transferAmount || !provider) {
            toast('Connect wallet first', 'error');
            return;
          }
          // Refuse before the wallet asks for a signature when the amount cannot
          // work: more than the wallet holds (deposit) or more than is deposited
          // (withdraw) — the chain would revert after a pointless signing prompt.
          const want = Number(transferAmount);
          if (!Number.isFinite(want) || want <= 0) { toast('Enter a positive amount', 'error'); return; }
          if (transferAsset !== 'MRSN') {
            const asset = tokenAssets.find((a) => a.symbol === transferAsset);
            if (transferMode === 'deposit' && asset && asset.weightBps === 0) {
              toast(`${transferAsset} is no longer accepted as collateral; deposit MRSN instead (what you deposited can still be withdrawn)`, 'error'); return;
            }
            const b = tokenBalances[transferAsset];
            if (transferMode === 'deposit' && b && want > b.wallet + 1e-9) {
              toast(`You have ${b.wallet.toLocaleString(undefined, { maximumFractionDigits: 2 })} ${transferAsset} in this wallet: you can deposit at most that`, 'error'); return;
            }
            if (transferMode === 'withdraw' && b && want > b.deposited + 1e-9) {
              toast(`You have ${b.deposited.toLocaleString(undefined, { maximumFractionDigits: 2 })} ${transferAsset} deposited: you can withdraw at most that`, 'error'); return;
            }
          } else if (transferMode === 'withdraw' && want > collateralNative + 1e-9) {
            toast(`You have ${collateralNative.toLocaleString(undefined, { maximumFractionDigits: 2 })} MRSN deposited: you can withdraw at most that (USDC collateral is withdrawn as USDC)`, 'error'); return;
          }
          // Native deposits move whole MRSN from the wallet: refuse before the
          // chain does when the wallet cannot cover the amount plus gas.
          if (transferMode === 'deposit' && transferAsset === 'MRSN') {
            if (want < 1) { toast('Deposit at least 1 MRSN (whole MRSN)', 'error'); return; }
            if (want + 0.01 > walletMrsn) { toast(`You have ${walletMrsn.toLocaleString(undefined, { maximumFractionDigits: 2 })} MRSN in this wallet. Keep a little for gas (the faucet gives 1,001 an hour)`, 'error'); return; }
          }
          setTransferring(true);
          try {
            let res;
            const tokenAsset = tokenAssets.find((a) => a.symbol === transferAsset);
            if (transferMode === 'deposit') {
              res = tokenAsset
                ? await depositTokenCollateral(provider, tokenAsset, transferAmount)
                : await depositCollateral(provider, address, transferAmount);
              toast(`Deposited ${transferAmount} ${transferAsset}`, 'success');
              useStore.getState().addNotification('info', 'Deposit confirmed', `${transferAmount} ${transferAsset} added to trading collateral`);
            } else {
              res = tokenAsset
                ? await withdrawTokenCollateral(provider, tokenAsset, transferAmount)
                : await withdrawCollateral(provider, address, transferAmount);
              toast(`Withdrew ${transferAmount} ${transferAsset}`, 'success');
              useStore.getState().addNotification('info', 'Withdrawal confirmed', `${transferAmount} ${transferAsset} returned to your wallet`);
            }
            if (typeof window !== 'undefined' && res?.vaultTx) {
              console.log('[collateral] tx:', explorerTx(res.vaultTx));
            }
            setTransferAmount('');
            setShowTransfer(false);
            const r = await api.getCollateral(address);
            setWallet({ collateral: String(Number(r.collateral) || 0), collateralNative: String(Number(r.native) || 0) });
            refreshBalances();
          } catch (e) {
            const msg = (e as Error).message || '';
            const friendly = /user (rejected|denied)/i.test(msg)
              ? 'Cancelled in wallet'
              : msg.replace(/^Error: /, '');
            toast(`${transferMode === 'deposit' ? 'Deposit' : 'Withdrawal'} failed: ${friendly}`, 'error');
          } finally {
            setTransferring(false);
          }
        }}
        disabled={transferring || !transferAmount}
        className={cn(
          'w-full py-2 rounded-md text-[12px] font-semibold text-white transition-colors disabled:cursor-not-allowed disabled:opacity-50',
          transferMode === 'deposit' ? 'bg-green hover:bg-green/90' : 'bg-red hover:bg-red/90'
        )}
      >
        {transferring
          ? (transferMode === 'deposit' ? 'Depositing…' : 'Withdrawing…')
          : transferMode === 'deposit' ? 'Confirm Deposit' : 'Confirm Withdraw'}
      </button>
    </div>
  );

  // Compact: four lines and the two buttons; everything else under "Account details".
  if (compact) {
    const line = 'flex items-center justify-between gap-3 leading-5';
    const label = 'text-[12px] leading-5 text-dim';
    const value = 'text-[13px] leading-5 font-mono tabular-nums';
    return (
      <div ref={panelRef} className={cn('bg-surface border-t border-border shrink-0 transition-shadow duration-500', flash && 'ring-2 ring-primary/70 ring-inset')} data-account-compact>
        <div className="px-3 py-2.5 flex flex-col gap-2">
          <div className="space-y-1">
            <div className={line}>
              <span className={label}>Equity</span>
              <span className={cn(value, 'font-semibold text-foreground')}>{formatNumber(stats.accountEquity, 2)} MRSN</span>
            </div>
            <div className={line}>
              <span className={label}>Available</span>
              <span className={cn(value, 'text-foreground')}>{formatNumber(stats.availableMargin, 2)} MRSN</span>
            </div>
            <div className={line} title="Margin ratio: maintenance margin / equity (at 100% the keeper can liquidate)">
              <span className={label}>Margin ratio</span>
              <span className={cn(value, stats.marginRatio > 80 ? 'text-red' : stats.marginRatio > 50 ? 'text-yellow' : 'text-foreground')}>
                {formatNumber(stats.marginRatio, 1)}%
              </span>
            </div>
            <div className={line}>
              <span className={label}>Unrealised PnL</span>
              <span className={cn(value, 'font-semibold', stats.totalUnrealizedPnl >= 0 ? 'text-green' : 'text-red')}>
                {stats.totalUnrealizedPnl >= 0 ? '+' : ''}{formatNumber(stats.totalUnrealizedPnl, 2)}
              </span>
            </div>
          </div>
          {liqAlert}
          {transferButtons}
          {transferPanel}
        </div>
        <Disclosure title="Account details" className="border-t border-border">
          <div className="px-3 pb-3 space-y-1.5">
            {marginBalanceRow}
            {ratioBar}
            {notionalRows}
            <TelegramAlerts kind="trader" compact className="pt-1" />
            <div className="h-px bg-border" />
            {walletRows}
            <p className="text-[12px] text-dim pt-1" title="Prices are quoted in USD. Balances, margin and PnL are MRSN; on the testnet one MRSN of collateral counts as one dollar of margin (no MRSN/USD conversion).">
              Prices in USD, balances in MRSN
            </p>
          </div>
        </Disclosure>
      </div>
    );
  }

  return (
    <div ref={panelRef} className={cn('bg-surface border border-border rounded-xl md:border-0 md:rounded-none p-3 flex flex-col gap-2 shrink-0 transition-shadow duration-500', flash && 'ring-2 ring-primary/70 ring-inset')}>
      <h3 className="text-[11px] text-dim font-medium uppercase tracking-wider flex items-center justify-between">
        <span>Account</span>
        <span className="normal-case tracking-normal font-normal text-[10px] text-dim/80" title="Prices are quoted in USD. Balances, margin and PnL are MRSN; on the testnet one MRSN of collateral counts as one dollar of margin (no MRSN/USD conversion).">
          prices in USD · balances in MRSN
        </span>
      </h3>
      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <span className="text-[11px] text-dim">Equity</span>
          <span className="text-xs font-mono font-semibold text-foreground">{formatNumber(stats.accountEquity, 2)} MRSN</span>
        </div>
        {marginBalanceRow}
        <div className="flex items-center justify-between">
          <span className="text-[11px] text-dim">Unrealized PnL</span>
          <span className={cn('text-xs font-mono font-semibold', stats.totalUnrealizedPnl >= 0 ? 'text-green' : 'text-red')}>
            {stats.totalUnrealizedPnl >= 0 ? '+' : ''}{formatNumber(stats.totalUnrealizedPnl, 2)}
          </span>
        </div>
        <div className="h-px bg-border" />
        <div className="flex items-center justify-between">
          <span className="text-[11px] text-dim">Available</span>
          <span className="text-xs font-mono font-medium text-foreground">{formatNumber(stats.availableMargin, 2)} MRSN</span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-[11px] text-dim">Cross Margin Ratio</span>
          <span className={cn(
            'text-xs font-mono font-semibold',
            stats.marginRatio > 80 ? 'text-red' : stats.marginRatio > 50 ? 'text-yellow' : 'text-foreground'
          )}>
            {formatNumber(stats.marginRatio, 1)}%
          </span>
        </div>
        {/* Margin usage bar — HL-style color states so risk is glanceable */}
        {ratioBar}
        {notionalRows}
        {liqAlert}
        <TelegramAlerts kind="trader" compact className="pt-1" />
        <div className="h-px bg-border" />
        {walletRows}
      </div>

      {/* Deposit/Withdraw — neutral pair with visible 1px divider */}
      {transferButtons}

      {transferPanel}
    </div>
  );
}
