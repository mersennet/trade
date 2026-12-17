// The matching engine on this testnet charges no maker/taker fee (only the
// insurance-fund contribution on liquidations): /stats returns no tiers and the
// terminal shows 0% while FEES_CHARGED is false. The table below is the volume
// schedule planned for mainnet (14-day volume), used only when FEES_CHARGED=1.
const FEE_TIERS = [
  { name: 'Base',  minVolume: 0,             makerFee: 0.0003,  takerFee: 0.0006 },
  { name: 'Tier 1', minVolume: 5_000_000,     makerFee: 0.0002,  takerFee: 0.0005 },
  { name: 'Tier 2', minVolume: 25_000_000,    makerFee: 0.0001,  takerFee: 0.0004 },
  { name: 'Tier 3', minVolume: 100_000_000,   makerFee: 0.00005, takerFee: 0.0003 },
  { name: 'Tier 4', minVolume: 500_000_000,   makerFee: 0,       takerFee: 0.0002 },
  { name: 'Tier 5', minVolume: 2_000_000_000, makerFee: 0,       takerFee: 0.00015 },
  { name: 'Max',   minVolume: 7_000_000_000, makerFee: 0,       takerFee: 0.0001 },
];
const FEES_CHARGED = process.env.FEES_CHARGED === '1';

function getTierForVolume(volume) {
  let matched = FEE_TIERS[0];
  for (const tier of FEE_TIERS) {
    if (volume >= tier.minVolume) matched = tier;
  }
  return matched;
}

module.exports = { FEE_TIERS, FEES_CHARGED, getTierForVolume };
