/**
 * One connection for the terminal's own chain reads, shared by every component.
 * Each read used to make its own provider, and each new provider first asked the
 * node for its chain id: on the trade page that doubled the requests.
 */
import type { JsonRpcProvider } from 'ethers';
import { getDefaultChain } from './chain';

let shared: Promise<JsonRpcProvider> | null = null;

export function readRpc(): Promise<JsonRpcProvider> {
  if (!shared) {
    shared = import('ethers')
      .then(({ ethers }) => new ethers.JsonRpcProvider(getDefaultChain().rpcUrls[0], getDefaultChain().chainId, { staticNetwork: true }))
      .catch((e) => { shared = null; throw e; });
  }
  return shared;
}
