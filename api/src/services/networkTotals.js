// Network totals for /stats and /staking/state, in MRSN: pure, so it is tested without a chain.

const WEI = 10n ** 18n;
function weiToMrsn(hex) {
  let v; try { v = BigInt(hex ?? 0); } catch { return 0; }
  return Number(v / WEI) + Number(v % WEI) / 1e18;
}

/**
 * vault: the vault_state row ({ total_tvl }) or null; vset: mersennet_validatorSet or null;
 * protocol: mersennet_orders_getProtocol or null; unitsToMrsn: collateral units -> MRSN.
 * A source that is missing gives null for its field, never a made-up 0.
 */
function networkTotalsFrom(vault, vset, protocol, unitsToMrsn) {
  const vs = vset && Array.isArray(vset.validators) ? vset.validators : null;
  return {
    vaultTvl: vault && vault.total_tvl != null ? Number(vault.total_tvl) : null,
    totalStaked: vs ? vs.reduce((s, v) => s + weiToMrsn(v.selfStake) + weiToMrsn(v.delegated), 0) : null,
    validators: vs ? vs.length : null,
    activeValidators: vs ? vs.filter((v) => v.status === 'active').length : null,
    delegated: vs ? vs.reduce((s, v) => s + weiToMrsn(v.delegated), 0) : null,
    insuranceFund: protocol && protocol.insuranceFund != null ? unitsToMrsn(protocol.insuranceFund) : null,
  };
}

module.exports = { networkTotalsFrom, weiToMrsn };
