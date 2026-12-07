/**
 * ENS constants. Sepolia addresses are from the official ENS deployments page
 * (https://docs.ens.domains/learn/deployments, "Sepolia (ENSv2)") and match
 * @ensdomains/ensjs@5.4.0 clients/chain.js. Sepolia currently runs ENSv2.
 */
import type { Address } from 'viem';

export const SEPOLIA = {
  chainId: 11155111,
  ethRegistrar: '0xf633e7FC17e2bbE0D0965D18ec1821dcB754a3d3',
  verifiableFactory: '0xDa70306C98E97eCe36F997a21368e53298572991',
  permissionedResolverImpl: '0x115eb53F0c60696633855F90b138178Fb40b2b2C',
  /**
   * ENS redeployed the Sepolia v2 contracts on 2026-12-07 (ensjs 5.4.1: "Point the Sepolia v2 contracts at the 2026-12-07
   * redeploy ... its proxy now fronts the new UniversalResolverV2"). swarmos.eth and every SwarmOS subname were registered in
   * the previous deployment, so lookups through the shared proxy (0xeEeE…EeEe) no longer find them. We pin the previous
   * UniversalResolverV2 implementation (listed on docs.ens.domains/learn/deployments before the redeploy), which still
   * resolves the existing names and records on-chain.
   */
  universalResolver: '0x24e1d8e068620b647ca097f961a61055f4f42d72',
  /** Mintable test USDC (public mint, no access control) used for registration fees. */
  mockUsdc: '0x240b0316Df57887DBBE58b586508b19e633a14aa',
} as const satisfies Record<string, number | Address>;

/** Tachi (EVM on Bitcoin Signet) chainId from CLAUDE.md / task brief. */
export const TACHI_CHAIN_ID = 0x54434849;

/**
 * ENSIP-11 (final): coinType = 0x80000000 | chainId for EVM chains
 * (https://docs.ens.domains/ensip/11). Only valid while chainId < 0x80000000.
 */
export function evmCoinType(chainId: number): bigint {
  if (!Number.isInteger(chainId) || chainId <= 0 || chainId >= 0x80000000) {
    throw new RangeError(`chainId ${chainId} cannot be encoded as an ENSIP-11 coinType`);
  }
  return BigInt((0x80000000 | chainId) >>> 0);
}
export const TACHI_COIN_TYPE = evmCoinType(TACHI_CHAIN_ID); // 0xD4434849

/**
 * Record keys.
 *  - agent-context / agent-endpoint[web]: ENSIP-26 (draft) https://docs.ens.domains/ensip/26
 *  - swarmos.*: namespaced custom keys; no ENS standard exists for workload/price.
 */
export const KEYS = {
  agentContext: 'agent-context',
  agentEndpointWeb: 'agent-endpoint[web]',
  workloads: 'swarmos.workloads', // comma-separated workload ids
  price: 'swarmos.price', // integer string, test-token base units per MPx-kiter
  role: 'swarmos.role', // 'worker' | 'orchestrator'
} as const;
