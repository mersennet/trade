/**
 * Announcement bar content. Add an entry here to broadcast it. The bar shows
 * the three newest entries that apply, one at a time, about 12 seconds each
 * (see AnnouncementBar); dismissing the bar hides every entry that applies
 * (persisted by id), so it stays away until a new entry is added.
 */
import type { ClobProtocol } from '@/lib/api';

export interface Announcement {
  id: string;
  /** Optional bold, upper-case lead-in before the text ("Next protocol upgrade:") so a time-critical line pops. */
  lead?: string;
  text: string;
  /** The same message in about 40 characters, for a phone-wide bar (the whole line is the link there). Without it the text is cut with an ellipsis. */
  short?: string;
  link?: { href: string; label: string };
  /**
   * Optional gate on live protocol state so an entry appears / disappears at
   * a consensus switch by itself (no deploy at the weekend). `p` is null
   * until the first /protocol answer; return false to hide until known.
   * `armed` holds the heights of the switches the network's nodes have
   * configured (from /protocol/switches), so an entry can wait until a
   * release that arms its switch is actually running.
   */
  showWhen?: (p: ClobProtocol | null, armed: Set<number>) => boolean;
}

// Newest first. The first three that apply take turns; a visitor who asked
// for reduced motion sees only the first. Entries gated on a protocol switch
// (showWhen) sit above the standing ones so they lead while they apply.
export const ANNOUNCEMENTS: Announcement[] = [
  {
    // For traders: the weekly sprint (indexer award every Monday 00:00 UTC; amounts as on /points and /competitions).
    id: 'weekly-sprint-2026-12',
    text: 'Top 3 traders by volume this week earn 3,000, 2,000 and 1,000 points.',
    short: 'Top 3 by volume this week earn points',
    link: { href: '/competitions', label: 'See the standings' },
  },
  {
    // For newcomers: where the first MRSN comes from.
    id: 'faucet-first-order-2026-12',
    text: 'New here? Claim free testnet MRSN and place a first order.',
    short: 'New here? Claim free testnet MRSN',
    link: { href: '/faucet', label: 'Open the faucet' },
  },
  {
    // The day after test USDC stops counting as margin (block 2,670,700).
    id: 'usdc-margin-off-live-2026-10-16',
    text: 'Test USDC no longer counts as margin on the order book (since block 2,670,700). USDC you deposited can be withdrawn any time from the Withdraw panel.',
    showWhen: (p) => !!p && p.height >= 2670700 && p.height < 2670700 + 43_200,
  },
  {
    // Until the switch.
    id: 'usdc-margin-off-2026-10-16',
    lead: 'Test USDC:',
    text: 'from block 2,670,700 (about 11:10 UTC on Fri 16 Oct) it no longer counts as margin and new USDC deposits are refused. If your positions rely on USDC, deposit MRSN or reduce them before then; USDC you deposited can be withdrawn any time.',
    link: { href: 'https://faucet.mersennet.com', label: 'Get MRSN' },
    showWhen: (p) => !!p && p.height < 2670700,
  },
  {
    // The day after the MRSN/USD repair (block 2,324,700).
    id: 'mrsn-repaired-2026-10-08',
    text: 'MRSN/USD is repaired: orders at the broken prices were cancelled and positions opened at them were reset to $115. Trading is back to normal.',
    showWhen: (p) => !!p && p.height >= 2324700 && p.height < 2324700 + 43_200,
  },
  {
    // From the 6 Oct sweep until the repair.
    id: 'mrsn-repair-2026-10-08',
    lead: 'MRSN/USD:',
    text: 'the market has been stuck around $16,500 since one order swept its book on 6 Oct, so accounts holding MRSN/USD can\'t place orders or withdraw. The network repairs it on {eta:2324700}: orders at the broken prices are cancelled and positions opened at them are reset to $115. No positions were liquidated; Maker Vault deposits are paused until then.',
    showWhen: (p) => !!p && p.height < 2324700,
  },
  {
    // After the 3 Oct switch.
    id: 'validators-50-live-2026-10-03',
    text: 'Validator set limit: 50 slots | register a node with 1,000 MRSN self-stake and it produces blocks from the next hourly epoch. Node operators earn 500 points a day.',
    short: 'Run a validator: 50 slots, 500 points a day',
    link: { href: 'https://docs.mersennet.com/validators/run-a-node/', label: 'Become a validator' },
    showWhen: (p) => !!p && p.height >= 2127600,
  },
  {
    // Appears once the fleet runs the 30 Sep release (which arms block 2,127,600), until the switch.
    id: 'switch-2026-10-03',
    lead: 'Next protocol upgrade:',
    text: '{eta:2127600}: the validator set grows from 12 to 50 slots, so every registered validator with the minimum self-stake produces blocks. Validators: upgrade to the 30 Sep release before that block.',
    link: { href: 'https://explorer.mersennet.com/upgrades', label: 'Upgrade schedule' },
    showWhen: (p, armed) => !!p && armed.has(2127600) && p.height < 2127600,
  },
  {
    // After the 29 Sep switch: the two changes, past tense. Hides itself until then.
    id: 'fees-reasons-live-2026-09-29',
    text: 'Live since block 1,969,200: a refused order now tells you why (on chain and in eth_call) and costs 20k gas instead of the whole limit; the base fee has a 1 gwei floor. A trade costs about 0.00007 MRSN, half of every block\'s fees fund the protocol treasury, a quarter pays the block proposer, a quarter is burned.',
    link: { href: 'https://docs.mersennet.com/architecture/tokenomics/#transaction-fees', label: 'How fees work' },
    showWhen: (p) => !!p?.revertReasonsActive && !!p?.fees?.active,
  },
  {
    // Until the 29 Sep switch.
    id: 'switch-2026-09-29',
    lead: 'Next protocol upgrade:',
    text: '{eta:1969200}: refused orders return their reason and charge 20k gas instead of the whole limit, and the base fee gets a 1 gwei floor (about 0.00007 MRSN per trade; 50% treasury / 25% proposer / 25% burned). Validators: upgrade to release 9be4f83 before that block.',
    link: { href: 'https://explorer.mersennet.com/upgrades', label: 'Upgrade schedule' },
    showWhen: (p) => !!p && !!p.switches?.feeFloorHeight && !(p.fees?.active),
  },
  {
    // Appears by itself once the settlement switch has passed.
    id: 'settlement-live-2026-09-20',
    text: 'Settlement is live: collateral is real MRSN, realized PnL settles into your balance at every fill, 10% initial / 5% maintenance margin, and the Maker Vault is open for deposits.',
    link: { href: '/vault', label: 'Open the vault' },
    showWhen: (p) => !!p?.settlementActive,
  },
  {
    // Between the two switches (Sat evening → Sun afternoon).
    id: 'ticks-live-2026-09-19',
    text: 'One-click trading now runs on agent keys and MRSN, SOL and ARB trade on $0.01 ticks. Next upgrade {eta:1605600}: collateral becomes real MRSN with 10% initial / 5% maintenance margin. Positions larger than 20× your collateral at that block are closed by the keeper.',
    link: { href: '/staking', label: 'See the schedule' },
    showWhen: (p) => !!p?.agentDelegationActive && !p?.settlementActive,
  },
  {
    id: 'switch-weekend-2026-09-18',
    text: 'Two protocol switches this weekend. Sat 19 Sep ~19:00 UTC (block 1,569,600): agent keys for one-click trading and $0.01 ticks on MRSN, SOL, ARB. Sun 20 Sep ~16:00 UTC (block 1,605,600): collateral becomes real MRSN, realized PnL settles at every fill, 10% initial / 5% maintenance margin with liquidations. Deposits you make now carry over; a position larger than 20× your collateral at that block is closed by the keeper. Live countdown on the staking page.',
    link: { href: '/staking', label: 'See the schedule' },
    showWhen: (p) => !!p && !p.agentDelegationActive,
  },
  {
    id: 'vault-oneclick-2026-09-17',
    text: 'The Maker Vault opens at the next upgrade, {eta:1605600}: pool MRSN behind the market maker, shares track its PnL, deposits earn LP points.',
    link: { href: '/vault', label: 'See the vault' },
    showWhen: (p) => !!p && !p.settlementActive,
  },
  {
    id: 'validators-open-2026-09',
    text: 'The validator set is open: run a node in one command, bond 1,000 MRSN and produce blocks from the next epoch. Node operators earn 500 points a day.',
    link: { href: 'https://docs.mersennet.com/validators/run-a-node/', label: 'Become a validator' },
  },
  {
    id: 'staking-live-2026-08',
    text: 'Delegated staking is live: delegate MRSN to a validator and earn block rewards.',
    link: { href: '/staking', label: 'Stake now' },
  },
  {
    id: 'walletconnect-2026-08',
    text: 'WalletConnect is live: trade from any mobile wallet by scanning a QR code.',
    link: { href: '/trade', label: 'Try it' },
  },
];
