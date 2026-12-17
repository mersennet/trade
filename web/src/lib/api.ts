// Same-origin by default — Caddy on trade.mersennet.com proxies /api and /ws
// to the Mersennet Trade API service.
export const API_BASE = process.env.NEXT_PUBLIC_API_URL || '/api/v1';
const WS_BASE =
  process.env.NEXT_PUBLIC_WS_URL ||
  (typeof window !== 'undefined'
    ? `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}/ws`
    : 'ws://localhost:4005/ws');

// Requests that hang (network stall, dead upstream) would otherwise spin
// forever. Abort after a fixed timeout so callers surface an error instead.
const REQUEST_TIMEOUT_MS = 15000;

/**
 * Share one in-flight request and its result for `ttlMs` across components:
 * several widgets poll the same endpoint on their own timers, which multiplied
 * identical requests (the two status chips alone hit /stats 16× per 30 s).
 */
const memoCache = new Map<string, { at: number; p: Promise<unknown> }>();
function memo<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
  const hit = memoCache.get(key);
  const now = Date.now();
  if (hit && now - hit.at < ttlMs) return hit.p as Promise<T>;
  const p = fn().catch((e) => { memoCache.delete(key); throw e; });
  memoCache.set(key, { at: now, p });
  return p;
}

async function apiFetch<T>(path: string, options?: RequestInit): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      ...options,
      signal: options?.signal ?? controller.signal,
      headers: { 'Content-Type': 'application/json', ...options?.headers },
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') {
      throw new Error('Request timed out');
    }
    throw e;
  } finally {
    clearTimeout(timeout);
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    // Keep the server's remediation hint (e.g. node verification) on the error.
    throw Object.assign(new Error(err.error || res.statusText), { hint: err.hint as string | undefined });
  }
  return res.json();
}

export const api = {
  getMarkets: () => memo('markets', 5_000, () => apiFetch<{ markets: Market[] }>('/markets')),
  getOrderBook: (id: number) => apiFetch<{ orderbook: OrderBook }>(`/markets/${id}/orderbook`),
  getTicker: (id: number) => apiFetch<Ticker>(`/markets/${id}/ticker`),
  /** Every listed market's ticker in one request, in the order of getMarkets (one call where a page asked getTicker per market). */
  /** Outside market prices by market id (display only). */
  getIndexPrices: () => memo('index-prices', 10_000, () => apiFetch<{ prices: Record<string, number>; at: number | null }>('/markets/index-prices')),
  getTickers: () => memo('tickers', 2_000, () => apiFetch<{ tickers: MarketTicker[]; timestamp: number }>('/markets/tickers')),
  getCandles: (id: number, resolution = '1h', from?: number, to?: number) => {
    const params = new URLSearchParams({ resolution });
    if (from) params.set('from', from.toString());
    if (to) params.set('to', to.toString());
    return apiFetch<{ candles: Candle[] }>(`/candles/${id}?${params}`);
  },
  getTrades: (marketId: number, limit = 50) =>
    apiFetch<{ trades: Trade[]; total: number }>(`/trades/${marketId}?limit=${limit}`),
  /** A wallet's fills (as taker or maker), newest first, `limit` at most 500 per page. */
  getUserTrades: (addr: string, limit = 50, offset = 0) =>
    apiFetch<{ trades: Trade[]; limit: number; offset: number }>(`/trades/user/${addr}?limit=${limit}&offset=${offset}`),
  getPositions: (addr: string) => apiFetch<{ positions: Position[]; collateral: number }>(`/positions/${addr}`),
  getOrders: (addr: string) => apiFetch<{ orders: Order[] }>(`/orders/${addr}`),
  getOrderHistory: (addr: string, limit = 50) =>
    apiFetch<{ orders: Order[] }>(`/orders/${addr}/history?limit=${limit}`),
  submitOrder: (data: OrderSubmit | SignedOrderSubmit) =>
    apiFetch<{ result: unknown }>('/orders', { method: 'POST', body: JSON.stringify(data) }),
  // NOTE: on-chain orders are cancelled with a signed tx via
  // cancelOrderOnChain (lib/orderSigning.ts) — there is no server-side cancel.
  getCollateral: (addr: string) =>
    apiFetch<{ collateral: number; native: number; tokenMarginValue: number; tokens: { token: string; symbol: string; amount: number; marginValue: number; weightBps: number }[]; withdrawable: number; free: number; collateralRaw: string; decimals: number }>(`/collateral/${addr}`),
  // The collateral endpoints return calldata + the raw amount; the FRONTEND
  // then prompts the wallet to sign the approval + deposit/withdraw txs.
  // Use `useVault()` (lib/vault.ts) instead of calling these directly.
  buildDeposit: (owner: string, amount: string) =>
    apiFetch<{
      tx: { to: string; data: string; value: string };
      approve: { token: string; spender: string; amount: string };
      amountRaw: string; decimals: number;
    }>('/collateral/deposit', { method: 'POST', body: JSON.stringify({ owner, amount }) }),
  buildWithdraw: (owner: string, amount: string) =>
    apiFetch<{
      tx: { to: string; data: string; value: string };
      amountRaw: string; decimals: number;
    }>('/collateral/withdraw', { method: 'POST', body: JSON.stringify({ owner, amount }) }),
  // NOTE: cancel-all only clears server-side conditional orders and is used by
  // the dead-man switch via sendBeacon (DeadManSwitch.tsx), not through here.
  getConditionalOrders: (addr: string) =>
    apiFetch<{ orders: ConditionalOrder[] }>(`/orders/${addr}/conditional`),
  cancelConditional: (orderId: number) =>
    apiFetch<{ result: unknown }>(`/orders/${orderId}/cancel-conditional`, { method: 'POST' }),
  getFundingHistory: (marketId: number) =>
    apiFetch<{ rates: FundingRate[] }>(`/markets/${marketId}/funding-history`),
  exportTrades: (address: string) => {
    window.open(`${API_BASE}/trades/export/${address}`, '_blank');
  },
  exportOrders: (address: string) => {
    window.open(`${API_BASE}/trades/export-orders/${address}`, '_blank');
  },
  getFeeTiers: () => apiFetch<{ feeTiers: FeeTier[] }>('/stats'),
  getLeaderboard: (period = 'alltime', sort = 'pnl', limit = 50) =>
    apiFetch<LeaderboardResponse>(`/leaderboard?period=${period}&sort=${sort}&limit=${limit}`),
  getTraderProfile: (addr: string) => apiFetch<TraderProfile>(`/leaderboard/trader/${addr}`),
  getPoints: (addr: string, season = 1) => apiFetch<PointsResponse>(`/points/${addr}?season=${season}`),
  // Verified node runners
  getMyNodes: (addr: string) => apiFetch<{ nodes: VerifiedNode[]; pointsPerDay: number; latest_sha?: string | null }>(`/nodes/mine/${addr}`),
  probeNode: (host: string) => apiFetch<{ reachable: boolean; identity?: string | null; height?: number | null; version?: string | null; error?: string }>(`/nodes/probe?host=${encodeURIComponent(host)}`),
  getVerifiedNodes: () => apiFetch<{ nodes: VerifiedNode[]; total: number; active: number; pointsPerDay: number }>('/nodes/verified'),
  /** Build of every node that answers whoami (fleet validators included), by identity. */
  getNodeBuilds: () => memo('nodes-builds', 30_000, () => apiFetch<{ latest: string | null; nodes: NodeBuild[] }>('/nodes/builds')),
  verifyNode: (body: { host: string; wallet: string; signature: string }) =>
    apiFetch<{ ok: boolean; identity: string; height: number; version: string; pointsPerDay: number }>('/nodes/verify', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  getAdoption: () => memo('adoption', 60_000, () => apiFetch<AdoptionStats>('/stats/adoption')),
  getNetworkFees: () => memo('network-fees', 30_000, () => apiFetch<NetworkFees>('/stats/fees')),
  getAccountSummary: (addr: string) => apiFetch<AccountSummary>(`/account/${addr}/summary`),
  /** The whole result history, or with `range` (24h, 7d, 30d, all) the points from that range's baseline snapshot on. */
  getAccountHistory: (addr: string, range?: ResultRange) =>
    apiFetch<AccountHistory>(`/account/${addr}/history${range ? `?range=${range}` : ''}`),
  /** A wallet's own fills aggregated per day, market and hour for the range. */
  getAccountAnalytics: (addr: string, range: ResultRange) =>
    apiFetch<AccountAnalytics>(`/account/${addr}/analytics?range=${range}`),
  getRevenue: (adminKey: string) => apiFetch<RevenueReport>('/admin/revenue', { headers: { 'X-Admin-Key': adminKey } }),
  getPointsLeaderboard: (season = 1) => apiFetch<{ leaderboard: PointsEntry[] }>(`/points/leaderboard/season/${season}?limit=100`),
  getSprint: () => memo('sprint', 15_000, () => apiFetch<SprintStatus>('/points/sprint')),
  getVaultState: () => apiFetch<VaultState>('/vault/state'),
  getVaultInfo: () => memo('vault-info', 30_000, () => apiFetch<VaultInfo>('/vault/info')),
  /** Live CLOB parameters (margin, switches) straight from the node via the API. */
  getProtocol: () => memo('protocol', 30_000, () => apiFetch<ClobProtocol>('/protocol')),
  getProtocolSwitches: () => memo('protocol-switches', 30_000, () => apiFetch<ProtocolSwitches>('/protocol/switches')),
  getProtocolUpgrades: () => memo('protocol-upgrades', 30_000, () => apiFetch<ProtocolUpgrades>('/protocol/upgrades')),
  getVaultUser: (addr: string) => apiFetch<VaultUserState>(`/vault/user/${addr}`),
  getStakingState: () => apiFetch<StakingState>('/staking/state'),
  getStakingUser: (addr: string) => apiFetch<StakingUserState>(`/staking/user/${addr}`),
  stake: (address: string, amount: number) =>
    apiFetch<{ staked: number }>('/staking/stake', { method: 'POST', body: JSON.stringify({ address, amount }) }),
  unstake: (address: string, amount: number) =>
    apiFetch<{ unstaked: number }>('/staking/unstake', { method: 'POST', body: JSON.stringify({ address, amount }) }),
  claimRewards: (address: string) =>
    apiFetch<{ claimed: number }>('/staking/claim', { method: 'POST', body: JSON.stringify({ address }) }),
  /** The weekly sprint in full: both boards, past winners and, with an address, that wallet's own places. */
  getSprintOverview: (address?: string | null) =>
    memo(`sprint-overview:${address || ''}`, 15_000, () => apiFetch<SprintOverview>(`/competitions/sprint${address ? `?address=${address}` : ''}`)),
  // Referral attribution (wallet-signed, first code wins)
  getReferralStatus: (wallet: string) => apiFetch<ReferralStatus>(`/referrals/status/${wallet}`),
  getReferralMessage: (code: string, wallet: string) => apiFetch<{ message: string }>(`/referrals/message?code=${encodeURIComponent(code)}&wallet=${wallet}`),
  attributeReferral: (wallet: string, code: string, signature: string) =>
    apiFetch<{ ok: boolean; referrer: string; code: string; alreadyAttributed?: boolean }>('/referrals/attribute', { method: 'POST', body: JSON.stringify({ wallet, code, signature }) }),
  getBuilderCodes: () => apiFetch<{ codes: BuilderCode[] }>('/builder-codes'),
  getBuilderCodesByOwner: (address: string) => apiFetch<{ codes: BuilderCode[] }>(`/builder-codes/owner/${address}`),
  // Creating a code is wallet-signed: fetch the exact text, sign it, post it back.
  getBuilderCodeMessage: (owner: string, code?: string, label?: string) =>
    apiFetch<{ owner: string; code: string; label: string; issuedAt: number; message: string }>(
      `/builder-codes/message?owner=${owner}&code=${encodeURIComponent(code || '')}&label=${encodeURIComponent(label || '')}`),
  createBuilderCode: (body: { owner: string; code: string; label: string; issuedAt: number; signature: string }) =>
    apiFetch<{ code: string }>('/builder-codes', { method: 'POST', body: JSON.stringify(body) }),
  getStats: () => memo('stats', 5_000, () => apiFetch<ProtocolStats>('/stats')),
  /** Cheap RPC-backed head/interval reading for status chips (no DB aggregates). */
  getChainHealth: () => memo('chain-health', 2_000, () => apiFetch<ChainHealth>('/health/chain')),
  getBalance: (addr: string) => apiFetch<{ balance: string }>(`/balance/${addr}`),
  getHealth: () => apiFetch<{ status: string }>('/health'),
  getProposals: (status?: string) =>
    apiFetch<{ proposals: GovernanceProposal[] }>(`/governance/proposals${status && status !== 'all' ? `?status=${status}` : ''}`),
  getProposal: (id: number) =>
    apiFetch<{ proposal: GovernanceProposal; votes: GovernanceVote[] }>(`/governance/proposals/${id}`),
  voteOnProposal: (id: number, voter: string, direction: 'for' | 'against') =>
    apiFetch<{ success: boolean; votingPower: number }>(`/governance/proposals/${id}/vote`, {
      method: 'POST', body: JSON.stringify({ voter, direction }),
    }),
  createProposal: (title: string, description: string, proposer: string, end_days?: number) =>
    apiFetch<{ proposal: GovernanceProposal }>('/governance/proposals', {
      method: 'POST', body: JSON.stringify({ title, description, proposer, end_days }),
    }),
  getVotingPower: (address: string) =>
    apiFetch<{ address: string; votingPower: number }>(`/governance/voting-power/${address}`),

  // TWAP / Algorithmic orders
  submitTwap: (data: { owner: string; market_id: number; side: string; total_size: number; price_limit?: number; slices: number; duration_ms: number; order_type: string }) =>
    apiFetch<{ order: TwapOrder }>('/orders/twap', { method: 'POST', body: JSON.stringify(data) }),
  getTwapOrders: (address: string) =>
    apiFetch<{ orders: TwapOrder[] }>(`/orders/twap/${address}`),
  cancelTwap: (id: number) =>
    apiFetch<{ cancelled: boolean }>(`/orders/twap/${id}`, { method: 'DELETE' }),

  // Spot trading
  getSpotMarkets: () => apiFetch<{ markets: SpotMarket[] }>('/spot'),
  getSpotOrderbook: (pair: string) => apiFetch<{ orderbook: { bids: [number, number][]; asks: [number, number][] } }>(`/spot/orderbook/${encodeURIComponent(pair)}`),
  submitSpotOrder: (data: { owner: string; pair: string; side: string; price: number; size: number }) =>
    apiFetch<{ order: SpotOrder }>('/spot/order', { method: 'POST', body: JSON.stringify(data) }),
  cancelSpotOrder: (id: number) => apiFetch<{ cancelled: boolean }>(`/spot/order/${id}`, { method: 'DELETE' }),
  getSpotTrades: (pair: string) => apiFetch<{ trades: SpotTrade[] }>(`/spot/trades/${encodeURIComponent(pair)}`),
  getSpotBalances: (address: string) => apiFetch<{ balances: SpotBalance[] }>(`/spot/balances/${address}`),

  // Options
  getOptionChains: () => apiFetch<{ chains: OptionChain[] }>('/options/chains'),
  getOptionChain: (underlying: string) => apiFetch<{ contracts: OptionContract[] }>(`/options/chain/${underlying}`),
  submitOptionOrder: (data: { owner: string; contract_id: number; side: string; size: number; price: number }) =>
    apiFetch<{ order: unknown }>('/options/order', { method: 'POST', body: JSON.stringify(data) }),
  getOptionPositions: (address: string) => apiFetch<{ positions: OptionPosition[] }>(`/options/positions/${address}`),
  getOptionGreeks: (contractId: number) => apiFetch<OptionGreeks>(`/options/greeks/${contractId}`),
  getOptionGreeksBulk: (underlying: string) =>
    apiFetch<{ greeks: OptionGreeks[] }>(`/options/greeks?underlying=${encodeURIComponent(underlying)}`),

  // Pre-launch
  getPrelaunchMarkets: () => apiFetch<{ markets: PrelaunchMarket[] }>('/prelaunch'),
  submitPrelaunchOrder: (data: { owner: string; market_id: number; side: string; price: number; size: number }) =>
    apiFetch<{ order: unknown }>('/prelaunch/order', { method: 'POST', body: JSON.stringify(data) }),
  getPrelaunchPositions: (address: string) => apiFetch<{ positions: PrelaunchPosition[] }>(`/prelaunch/positions/${address}`),

  // Large trades by people (bots and the Maker Vault left out)
  getLargeTrades: (filter: { market?: number | null; min?: number | null; hours?: number; limit?: number } = {}) => {
    const q = new URLSearchParams();
    if (filter.market != null) q.set('market', String(filter.market));
    if (filter.min != null) q.set('min', String(filter.min));
    if (filter.hours != null) q.set('hours', String(filter.hours));
    if (filter.limit != null) q.set('limit', String(filter.limit));
    const qs = q.toString();
    return apiFetch<LargeTradesFeed>(`/whales/activity${qs ? `?${qs}` : ''}`);
  },
  getLargeTradesToday: () => memo('whales-today', 30_000, () => apiFetch<LargeTradesToday>('/whales/today')),

  // AI Agents
  getAgents: (address: string) => apiFetch<{ agents: TradingAgent[] }>(`/agents/${address}`),
  createAgent: (data: { owner: string; name: string; strategy: string; markets: number[]; params: Record<string, number>; risk_limits: Record<string, number> }) =>
    apiFetch<{ agent: TradingAgent }>('/agents', { method: 'POST', body: JSON.stringify(data) }),
  updateAgent: (id: number, data: Partial<TradingAgent>) =>
    apiFetch<{ agent: TradingAgent }>(`/agents/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  startAgent: (id: number, owner: string) =>
    apiFetch<{ agent: TradingAgent }>(`/agents/${id}/start`, { method: 'POST', body: JSON.stringify({ owner }) }),
  stopAgent: (id: number, owner: string) =>
    apiFetch<{ agent: TradingAgent }>(`/agents/${id}/stop`, { method: 'POST', body: JSON.stringify({ owner }) }),
  getAgentPerformance: (id: number) => apiFetch<AgentPerformance>(`/agents/${id}/performance`),

  // OTC/RFQ
  submitRfq: (data: { address: string; market: string; side: string; size: number }) =>
    apiFetch<{ quote: OtcQuote }>('/otc/rfq', { method: 'POST', body: JSON.stringify(data) }),
  getOtcQuotes: (address: string) => apiFetch<{ quotes: OtcQuote[] }>(`/otc/quotes/${address}`),
  acceptOtcQuote: (id: number, address: string) =>
    apiFetch<{ accepted: boolean; trade: OtcTrade }>(`/otc/accept/${id}`, { method: 'POST', body: JSON.stringify({ address }) }),
  getOtcHistory: (address: string) => apiFetch<{ history: OtcTrade[] }>(`/otc/history/${address}`),

  // Bridge
  getBridgeChains: () => apiFetch<{ chains: BridgeChain[] }>('/bridge/chains'),
  initBridgeDeposit: (data: { address: string; chain: string; amount: number; tx_hash: string }) =>
    apiFetch<{ deposit: BridgeDeposit }>('/bridge/deposit', { method: 'POST', body: JSON.stringify(data) }),
  getBridgeDeposits: (address: string) => apiFetch<{ deposits: BridgeDeposit[] }>(`/bridge/deposits/${address}`),
  getBridgeStatus: (txHash: string) => apiFetch<{ deposit: BridgeDeposit }>(`/bridge/status/${txHash}`),

  // Market listing
  getMarketProposals: () => apiFetch<{ proposals: MarketProposal[] }>('/market-listing/proposals'),
  proposeMarket: (data: { proposer: string; symbol: string; base: string; quote: string; max_leverage: number }) =>
    apiFetch<{ proposal: MarketProposal }>('/market-listing/propose', { method: 'POST', body: JSON.stringify(data) }),
  voteOnMarketProposal: (id: number, voter: string, direction: 'for' | 'against') =>
    apiFetch<{ success: boolean }>(`/market-listing/proposals/${id}/vote`, { method: 'POST', body: JSON.stringify({ voter, direction }) }),

  // Oracle
  getOraclePrices: () => apiFetch<{ prices: OraclePrice[] }>('/oracle/prices'),
  getOracleHealth: () => apiFetch<{ status: string; sources: number; stale: string[] }>('/oracle/health'),

  // Paper trading
  initPaper: (address: string) => apiFetch<{ balance: number }>(`/paper/init/${address}`, { method: 'POST' }),
  getPaperBalance: (address: string) => apiFetch<{ balance: number; equity: number }>(`/paper/balance/${address}`),
  submitPaperOrder: (data: { owner: string; market_id: number; side: string; price: number; size: number; leverage: number }) =>
    apiFetch<{ order: unknown }>('/paper/order', { method: 'POST', body: JSON.stringify(data) }),
  getPaperPositions: (address: string) => apiFetch<{ positions: PaperPosition[] }>(`/paper/positions/${address}`),
  getPaperTrades: (address: string) => apiFetch<{ trades: PaperTrade[] }>(`/paper/trades/${address}`),

  // Funding arb
  getFundingComparison: () => apiFetch<{ comparison: FundingComparison[] }>('/funding-arb/comparison'),
  getFundingOpportunities: () => apiFetch<{ opportunities: FundingOpportunity[] }>('/funding-arb/opportunities'),

  // Portfolio margin
  getPortfolioMargin: (address: string) => apiFetch<PortfolioMarginData>(`/positions/${address}?mode=portfolio`),

  // Email login is "coming soon" in the wallet menu — magic-link client
  // methods will be added alongside the server implementation, not before.
};

export function createWsConnection() {
  return new WebSocket(WS_BASE);
}

export interface Market { id: number; symbol: string; base: string; quote: string; fundingRate: number | null; maxLeverage: number; marginEnforced?: boolean; tickSize?: number; lotSize?: number; /** on-chain price = human × priceScale (1 = integer prices) */ priceScale?: number; }
export interface OrderBook { bids: [number, number][]; asks: [number, number][]; }
export interface Ticker { marketId: number; bestBid: number; bestAsk: number; markPrice: number; volume24h: number; trades24h: number; change24h?: number; oracleMarkUsd?: number; oracleAgeSec?: number; openInterest?: number | null; longAccounts?: number | null; shortAccounts?: number | null; halted?: boolean; /** Highest / lowest price traded in the last 24 h; null when nothing traded. REST ticker only: the WebSocket ticker does not carry them. */ high24h?: number | null; low24h?: number | null; }
/** One entry of GET /markets/tickers: the market's ticker plus its symbol ("BTC/USD"). */
export type MarketTicker = Ticker & { symbol: string };
export interface Candle { time: number; open: number; high: number; low: number; close: number; volume: number; trades: number; }
/**
 * A fill's side as `address` traded it and its role. The API's `side` is the
 * taker's: for the maker the fill is the opposite. A wallet that filled its own
 * order counts as the taker.
 */
export function walletFill(t: Pick<Trade, 'taker' | 'side'>, address: string): { side: 'buy' | 'sell'; role: 'taker' | 'maker' } {
  const taker = String(t.taker).toLowerCase() === address.toLowerCase();
  const takerSide = t.side === 'sell' ? 'sell' : 'buy';
  return { side: taker ? takerSide : takerSide === 'buy' ? 'sell' : 'buy', role: taker ? 'taker' : 'maker' };
}
/** `side` is the taker's side. `id` and `block` arrive as strings from the API (64-bit columns). */
export interface Trade { id: number; block: number; time: string; marketId: number; taker: string; maker: string; side: string; price: number; size: number; }
export interface Position {
  marketId: number;
  symbol: string;
  size: string;
  entryPrice: string;
  markPrice?: number;
  unrealizedPnl?: number;
  liquidationPrice?: number;
  margin?: number;
  maintenanceMargin?: number;
  leverage?: number;
  fundingRate?: number;
  notional?: number;
}
export interface Order { id?: number; order_id?: number; owner?: string; market_id?: number; side: string; price: string; size: string; status?: string; tif?: string; }
export interface ConditionalOrder {
  id: number; owner: string; market_id: number; side: string; size: string;
  order_type: string; trigger_price: string | null; limit_price: string | null;
  trailing_pct: number | null; tp_price: string | null; sl_price: string | null;
  leverage: number; reduce_only: boolean; status: string; created_at: string;
}
export interface OrderSubmit {
  owner: string;
  market_id: number;
  side: string;
  price: string;
  size: string;
  tif?: string;
  builder_code?: string;
  leverage?: number;
  order_type?: string;
  tp_price?: string;
  sl_price?: string;
  trigger_price?: string;
  trailing_pct?: string;
  reduce_only?: boolean;
}
/** Signed limit/market orders go through the on-chain settlement contract. */
export interface SignedOrderSubmit {
  order: {
    trader: string;
    marketId: number;
    isBuy: boolean;
    price: string;     // raw uint128 string (USD * 1e8)
    size: string;      // raw uint256 string (base * 1e18)
    expiry: number;
    nonce: number;
    salt: string;
  };
  signature: string;
  // Metadata, not signed:
  tif?: string;
  leverage?: number;
  order_type?: string;
  tp_price?: string;
  sl_price?: string;
  reduce_only?: boolean;
}
/**
 * `pnlSince`: the time the period's result is measured from (ISO; null for all time or while
 * nothing is recorded). `pnlHistoryShort`: the result history is still shorter than the period.
 */
export interface LeaderboardResponse { traders: LeaderboardEntry[]; total: number; period: string; pnlSince?: string | null; pnlHistoryShort?: boolean; }
/**
 * `pnl` is the wallet's exchange result over the period in MRSN (equity on the order book plus
 * withdrawals minus deposits), `pnlPct` that result as a percentage of its deposits.
 * `winRate` is always "-" now: the API keeps the field for pages that still print it.
 */
export interface LeaderboardEntry { rank: number; address: string; pnl: number; pnlPct: number; volume: number; trades: number; winRate: string; }
/** Ranges of the result charts; also the `range` values of GET /account/:address/history. */
export type ResultRange = '24h' | '7d' | '30d' | 'all';
/** One hourly snapshot of a wallet's exchange result. */
export interface ResultPoint { time: string; result: number; }
/** GET /account/:address/history. Empty for a wallet that is not on the leaderboard. */
export interface AccountHistory {
  address: string;
  points: ResultPoint[];
  /** Deposits (positive) and withdrawals (negative) between hourly snapshots, MRSN. */
  flows?: { time: string; amount: number }[];
  latest: { time: string; result: number; equity: number; deposited: number; withdrawn: number } | null;
  updateMinutes: number;
  /** Only when a range or `since` was asked for: the start of the window (ISO). */
  since?: string;
}
/** Raw leaderboard row per period — pg returns NUMERIC columns as strings. */
export interface TraderStatRow {
  period?: string;
  pnl?: number | string;
  pnl_pct?: number | string;
  volume?: number | string;
  trade_count?: number | string;
  win_count?: number | string;
  loss_count?: number | string;
  best_trade?: number | string;
  worst_trade?: number | string;
  max_drawdown?: number | string;
}
export interface TraderProfile { address: string; stats: Record<string, TraderStatRow>; recentTrades: Trade[]; }
/** Fills and USD notional of one slice (a day, a market, an hour) of a wallet's trading. */
export interface AnalyticsBucket { fills: number; takerFills: number; makerFills: number; volume: number; takerVolume: number; makerVolume: number; buyVolume: number; sellVolume: number; }
/**
 * GET /account/:address/analytics: the wallet's own fills in the range, each
 * counted once (as the taker, or as the maker of somebody else's order).
 * Shares are percentages of volume; a figure that does not exist is null.
 */
export interface AccountAnalytics {
  address: string;
  range: ResultRange;
  since: string | null;
  until: string;
  totals: AnalyticsBucket & { takerShare: number | null; makerShare: number | null; averageFill: number | null; largestFill: number | null; firstFill: string | null; lastFill: string | null; activeDays: number };
  /** Every UTC day of the range, oldest first (from the first fill for all time). */
  byDay: (AnalyticsBucket & { day: string })[];
  /** Largest volume first. */
  byMarket: (AnalyticsBucket & { marketId: number; symbol: string; share: number | null })[];
  /** The 24 UTC hours of the day. */
  byHour: (AnalyticsBucket & { hour: number })[];
  mostTraded: { marketId: number; symbol: string; volume: number; fills: number; share: number | null } | null;
  busiestHour: { hour: number; fills: number; volume: number } | null;
  /** `paid` is 0 where the order book charges no fee and null where it charges one (no fee is recorded per fill). */
  fees: { charged: boolean; paid: number | null };
}
export interface AdoptionStats {
  generatedAt: string; note: string;
  wallets: { fundedByFaucet: number | null; sendersTotal: number | null; activeSenders24h: number | null; activeSenders7d: number | null; activeSenders30d: number | null; humanTradersTotal: number | null; humanTraders24h: number | null; humanTraders7d: number | null; humanTraders30d: number | null; botWallets: number | null; vaultDepositors: number | null; pointsHolders: number | null; referrals: number | null; fundedPerDay: { day: string; wallets: number }[] };
  trading: { trades24h: number | null; humanTrades24h: number | null; volume24h: number | null; humanVolume24h: number | null; trades7d: number | null; humanTrades7d: number | null; volume7d: number | null; humanVolume7d: number | null; tradesTotal: number | null; humanTradesTotal: number | null; volumeTotal: number | null; humanVolumeTotal: number | null; markets: number | null };
  tvl: { orderBookCollateralMrsn: number | null; orderBookAccounts: number | null; makerVaultNavMrsn: number | null; stakedMrsn: number | null; totalMrsn: number | null };
  network: { height: number | null; blockTimeSec: number | null; tx24h: number | null; txTotal: number | null; contractsDeployed: number | null; validators: { registered: number; active: number | null; genesis?: number; community: number; jailed: number; benched?: number; statuses?: Record<string, number>; unregisteredNodesOnline?: number | null; networkStakeMrsn: number; delegatedMrsn: number; epoch: number | null; height: number | null } | null; verifiedNodes: number | null; verifiedNodesOnline: number | null; nodeOperators: number | null; uptime: { monitors: number; avg24h: number | null; avg30d: number | null } | null };
  community: { telegramMembers: number | null; github: { repos: number; stars: number; forks: number } | null };
  daily: { day: string; humanTrades: number; humanVolume: number; humanTraders: number; botTrades: number; botVolume: number; newTraders: number; faucetTxs: number | null; blocks: number | null; verifiedNodes: number | null; validators: number | null }[];
}
export interface NetworkFeeAction { key: 'transfer' | 'order' | 'delegate'; label: string; gas: number; mrsn: number; usd: number | null; }
export interface NetworkFees { baseFeeGwei: number; minBaseFeeGwei: number; split: { treasuryPct: number; proposerPct: number; burnPct: number }; mrsnUsd: number | null; mrsnUsdSource: string; actions: NetworkFeeAction[]; updatedAt: string; }
export interface AccountProductDetail {
  equity?: number; unrealized?: number; deposited?: number; withdrawn?: number; value?: number;
  delegated?: number; unclaimed?: number; claims?: number;
  sinceBlock?: number | null; nodePoints?: number; validators?: { identity: string; status: string; blocksProposed: number }[];
  referees?: number; referralPoints?: number;
}
export interface AccountProduct { key: 'exchange' | 'vault' | 'staking' | 'node' | 'referrals'; label: string; href: string; mrsn: number | null; usd: number | null; detail: AccountProductDetail | null; error: string | null; }
export interface AccountSummary { address: string; mrsnUsd: number | null; mrsnUsdSource: string; products: AccountProduct[]; total: { mrsn: number; usd: number | null }; complete: boolean; updatedAt: string; }
export type RevenuePayer = 'users' | 'flagged' | 'ours';
export interface RevenueWindow {
  byPayer: Record<RevenuePayer, { feesMrsn: number; treasuryMrsn: number; txs: number; takerVolumeUsd: number }>;
  feesMrsn: number; treasuryMrsn: number; proposersMrsn: number; burnedMrsn: number; txs: number;
  takerVolumeUsd: number; treasuryUsd: number | null; plannedTradingFeesUsd: number;
}
export interface RevenueReport {
  generatedAt: string; mrsnUsd: number | null; baseFeeGwei: number; plannedTakerFee: number; treasury: string; since: string;
  split: { treasury: number; proposers: number; burned: number };
  reconcile: { treasuryBalanceMrsn: number | null; computedMrsn: number };
  insurance: { fundMrsn: number; badDebtMrsn: number } | null;
  delegatorShortfall: { owedMrsn: number; delegators: number; sinceEpoch: number | null } | null;
  windows: Record<'24h' | '7d' | '30d' | '1y' | 'all', RevenueWindow>;
  change: { week: RevenueWindow & { from: string | null; to: string | null }; weekBefore: RevenueWindow & { from: string | null; to: string | null }; drivers: { payer: RevenuePayer; treasuryMrsn: number; treasuryMrsnBefore: number; deltaMrsn: number }[] };
  topPayers: { address: string; payer: RevenuePayer; feesMrsn: number; feesMrsnBefore: number }[];
  daily: { day: string; closed: boolean; feesMrsn: Record<RevenuePayer, number>; takerVolumeUsd: Record<RevenuePayer, number> }[];
  events: { at: string; label: string; kind: string }[];
}
export interface PointsResponse { address: string; totalPoints: number; tradingPoints: number; lpPoints: number; referralPoints: number; nodePoints?: number; bonusPoints?: number; tier: string; rank: number; history: { point_type: string; amount: number; reason: string; created_at: string }[]; }
export interface PointsEntry { rank: number; address: string; totalPoints: number; tier: string; tradingPoints?: number; nodePoints?: number; lpPoints?: number; referralPoints?: number; bonusPoints?: number; }
/** `seasonEnded` is set once the chain is past the Season 1 freeze block: the week shown is not awarded. */
export interface SprintStatus { seasonEnded?: { height: number } | null; weekStart: string; awardAt: string; prizes: number[]; standings: { rank: number; address: string; volume: number; trades: number }[]; lastWinners: { week_start: string; address: string; rank: number; volume: number; points: number }[]; }
export interface ReferralStatus { referredBy: { referrer: string; code: string; at: string } | null; referees: number; referralPoints: number; share: number; }
export interface NodeBuild { identity: string; host: string; version: string | null; build: string | null; outdated: boolean; height: number | null; seen_at: string; }
export interface VerifiedNode { identity: string; operator?: string; host: string; version: string; height: number; first_verified_at: string; last_seen_at: string; active: boolean; registration_proof?: string | null; build_sha?: string | null; outdated?: boolean; }
export interface ClobProtocol { height: number; settlementActive: boolean; agentDelegationActive: boolean; frameCallerActive: boolean; initialMarginBps: number; maintenanceMarginBps: number; settlementInitialMarginBps: number; settlementMaintenanceMarginBps: number; weiPerCollateralUnit: string; revertReasonsActive?: boolean; fees?: { active: boolean; minBaseFeeWei: string; treasuryBps: number; proposerBps: number; burnBps: number; treasury: string | null; baseFeeWei: string }; switches: { agentDelegationHeight: number; frameCallerHeight: number; priceScaleHeight: number; settlementHeight: number; revertReasonsHeight?: number; feeFloorHeight?: number }; }
export interface ProtocolSwitch { key: string; label: string; height: number; blocksLeft: number; etaSec: number; etaAt: string; }
export interface ProtocolSwitches { blockTimeSec: number; height: number | null; switches: ProtocolSwitch[]; }
export interface UpgradeEstimate { source: 'announced' | 'live'; recordedAt: string; etaAt: string; deltaSec: number | null; }
export interface CompletedUpgrade { key: string; label: string; detail: string; height: number; activatedAt: string | null; estimate: UpgradeEstimate | null; dayBeforeEstimate: UpgradeEstimate | null; finalEstimate: UpgradeEstimate | null; }
export interface UpcomingUpgrade extends ProtocolSwitch { detail: string; announcedAt: string | null; }
export interface ProtocolUpgrades { blockTimeSec: number; height: number | null; upcoming: UpcomingUpgrade[]; completed: CompletedUpgrade[]; }
export interface VaultInfo { address: string; activeFromBlock: number | null; active: boolean; height: number | null; symbol: string; asset: string; minDepositMrsn: number; reserveBps: number; lpPointsPerMrsnDay: number; }
/**
 * `return7d` / `return30d`: share-price change over the window, in percent, not annualised.
 * `apy7d` / `apy30d`: null until the vault has 90 days of history, then the return scaled to a year (not compounded).
 */
export interface VaultState { totalShares: number; totalTvl: number; totalPnl: number; apy7d: number | null; apy30d: number | null; return7d?: number; return30d?: number; depositors: number; }
export interface VaultUserState { address: string; shares: number; value: number; shareOfVault: string; lpPoints?: number; history: unknown[]; }
export interface StakingState { totalStaked: number; totalRewardsDistributed: number; rewardRate: number; stakersCount: number; }
export interface StakingUserState { address: string; staked: number; rewardsPending: number; unbonding: number; unbondAvailableAt: string | null; }
/** GET /competitions/sprint: the weekly sprint in full. */
export interface SprintOverview {
  /** Set once the chain is past the Season 1 freeze block: the running week is not awarded. */
  seasonEnded?: { height: number } | null;
  id: string;
  name: string;
  weekStart: string;
  awardAt: string;
  /** Bonus points for places 1, 2 and 3 by volume. */
  prizes: number[];
  prizeUnit: string;
  /** Wallets with volume this week (the board lists the first 100). */
  participants: number;
  standings: { rank: number; address: string; volume: number; trades: number }[];
  /** The same week ranked by result: for display, `prize` is always null. */
  resultBoard: {
    prize: null;
    /** USD of volume this week a wallet needs to be listed. */
    minVolume: number;
    eligible: number;
    /** Wallets with enough volume but no result snapshot yet. */
    unmeasured: number;
    /** The result history starts after the week did: figures are measured from `historySince`. */
    historyShort: boolean;
    historySince: string | null;
    updatedAt: string | null;
    standings: { rank: number; address: string; result: number; volume: number; since: string | null; partial: boolean }[];
  };
  viewer: {
    volume: { address: string; rank: number | null; volume: number; trades: number; prize: number | null; behindPrize: number | null; aheadOfNext: number | null } | null;
    result: { address: string; rank: number | null; result: number | null; partial: boolean; volume: number; volumeNeeded: number; measured: boolean | null } | null;
  } | null;
  winners: { weekStart: string; winners: { rank: number; address: string; volume: number; points: number }[] }[];
  generatedAt: string;
}
export interface BuilderCode { code: string; owner: string; label: string; fee_share_bps: number; total_volume: number; total_fees_earned: number; total_orders: number; }
export interface ChainHealth { ok: boolean; head: number; headAgeSec: number; avgBlockMs: number; window: number; timestamp: number; }
export interface ProtocolStats { volume24h: number; volume7d: number; totalTrades: number; uniqueTraders: number; markets: number; blockHeight: number; vaultTvl: number; totalStaked: number; insuranceFund: number; feeTiers?: FeeTier[]; feesCharged?: boolean; }
export interface FundingRate { timestamp: string; rate: number; marketId: number; }
export interface FeeTier { name: string; minVolume: number; makerFee: number; takerFee: number; }
export interface GovernanceProposal { id: number; title: string; description: string; for_votes: number; against_votes: number; status: string; end_time: string; created_at: string; }
export interface GovernanceVote { voter: string; direction: string; voting_power: number; created_at: string; }
export interface TwapOrder { id: number; owner: string; market_id: number; side: string; total_size: number; executed_size: number; price_limit: number; slices: number; interval_ms: number; order_type: string; status: string; created_at: string; }
export interface SpotMarket { id: number; pair: string; base: string; quote: string; status: string; }
export interface SpotOrder { id: number; owner: string; pair: string; side: string; price: number; size: number; filled: number; status: string; created_at: string; }
export interface SpotTrade { id: number; pair: string; buyer: string; seller: string; price: number; size: number; created_at: string; }
export interface SpotBalance { asset: string; available: number; locked: number; }
export interface OptionChain { underlying: string; expiry: string; contracts: number; min_strike: number; max_strike: number; }
export interface OptionContract { id: number; underlying: string; strike: number; expiry: string; option_type: 'call' | 'put'; mark_price: number; iv: number; }
export interface OptionPosition { id: number; contract_id: number; underlying: string; strike: number; expiry: string; option_type: string; size: number; entry_price: number; mark_price: number; pnl: number; }
export interface OptionGreeks { contractId?: number; delta: number; gamma: number; theta: number; vega: number; rho?: number; iv: number; }
export interface PrelaunchMarket { id: number; symbol: string; token_name: string; launch_date: string; status: string; last_price: number; volume: number; }
export interface PrelaunchPosition { id: number; market_id: number; symbol: string; side: string; size: number; entry_price: number; mark_price: number; pnl: number; }
/**
 * One large fill by a person. `trader` is the person on the fill (the taker
 * when the taker is a person, otherwise the maker), `side` the side that
 * person took, `counterparty` the maker when both sides are people.
 */
export interface LargeTrade { id: string; time: string; block: number; marketId: number; symbol: string; trader: string; role: 'taker' | 'maker'; side: 'buy' | 'sell'; counterparty: string | null; price: number; size: number; notional: number; }
/** GET /whales/activity. `thresholds` is the default minimum (USD notional) of every listed market. */
export interface LargeTradesFeed { trades: LargeTrade[]; thresholds: { marketId: number; symbol: string; minUsd: number }[]; filter: { market: number | null; minUsd: number | null; hours: number; limit: number }; generatedAt: string; }
/** GET /whales/today: the last 24 hours. A fill counts for its taker and for its maker. */
export interface LargeTradesToday { since: string; hours: number; largest: LargeTrade[]; traders: { rank: number; address: string; fills: number; volume: number; largestFill: number; lastFill: string | null }[]; generatedAt: string; }
export interface TradingAgent { id: number; owner: string; name: string; strategy: string; markets: number[]; params: Record<string, number>; risk_limits: Record<string, number>; status: string; pnl: number; trades: number; created_at: string; }
export interface AgentPerformance { totalTrades: number; totalPnl: number; winRate: number; avgTrade: number; maxDrawdown: number; sharpe: number; trades: { time: string; pnl: number; market_id: number; side: string }[]; }
export interface RfqRequest { id: number; requester: string; market_id: number; side: string; size: number; status: string; created_at: string; }
export interface OtcQuote { id: number; address: string; quoter: string; market: string; side: string; size: number; quote_price: number; reference_price: number; status: string; expires_at: string; created_at: string; }
export interface OtcTrade { id: number; quote_id: number; address: string; quoter: string; market: string; side: string; size: number; price: number; status: string; created_at: string; }
export interface BridgeChain { name: string; chain_id: number | null; deposit_address: string; confirmations: number; status: string; }
export interface BridgeDeposit { id: number; address: string; chain: string; amount: number; tx_hash: string; status: string; created_at: string; confirmed_at: string | null; }
export interface MarketProposal { id: number; proposer: string; symbol: string; base: string; quote: string; max_leverage: number; stake_amount: number; votes_for: number; votes_against: number; status: string; created_at: string; }
export interface OraclePrice { symbol: string; price: number; confidence: number; sources: number; updated_at: string; }
export interface PaperPosition { id: number; market_id: number; side: string; size: number; entry_price: number; mark_price: number; pnl: number; leverage: number; }
export interface PaperTrade { id: number; market_id: number; side: string; price: number; size: number; pnl: number; created_at: string; }
export interface FundingComparison { symbol: string; mersennetTrade: number; hyperliquid: number; dydx: number; binance: number; }
export interface FundingOpportunity { symbol: string; long_exchange: string; short_exchange: string; spread: number; annualized: number; }
export interface PortfolioMarginData { totalCollateral: number; totalMarginUsed: number; marginRatio: number; availableMargin: number; healthFactor: number; positions: Position[]; spotBalances: SpotBalance[]; }
