import { isAddress, zeroAddress } from 'viem';
import type { ResolvedIdentity } from '@swarmos/shared';
import { KEYS } from './constants.js';

export interface RawAgentRecords {
  /** Tachi payout address bytes as returned by resolver (null if unset). */
  payout: string | null;
  texts: Record<string, string>;
}

export function parseWorkloads(v: string | undefined): string[] {
  if (!v) return [];
  return [...new Set(v.split(',').map((s) => s.trim()).filter(Boolean))];
}

/** Pure: build ResolvedIdentity + eligibility from raw ENS reads. */
export function evaluateIdentity(
  ensName: string,
  raw: RawAgentRecords,
  requiredWorkload: string,
  network: string,
  now: number,
): ResolvedIdentity {
  const payoutOk = !!raw.payout && isAddress(raw.payout) && raw.payout.toLowerCase() !== zeroAddress;
  const workloads = parseWorkloads(raw.texts[KEYS.workloads]);
  const price = raw.texts[KEYS.price] || null;
  let reason: string | undefined;
  if (!raw.payout && Object.keys(raw.texts).length === 0) reason = 'name does not resolve or has no ENS records';
  else if (!payoutOk) reason = 'missing or invalid Tachi payout address (ENSIP-11 coinType record)';
  else if (!workloads.includes(requiredWorkload)) reason = `workload "${requiredWorkload}" not advertised in ${KEYS.workloads}`;
  else if (!price || !/^\d+$/.test(price)) reason = `${KEYS.price} missing or not an integer`;
  return {
    ensName,
    payoutAddress: payoutOk ? raw.payout : null,
    workloads,
    price,
    endpoint: raw.texts[KEYS.agentEndpointWeb] || null,
    resolvedAt: now,
    network,
    eligible: reason === undefined,
    ...(reason ? { reason } : {}),
    records: raw.texts,
  };
}

/** Typed "could not evaluate" identity (never throws for ineligible cases). */
export function failedIdentity(ensName: string, reason: string, network: string, now: number): ResolvedIdentity {
  return { ensName, payoutAddress: null, workloads: [], price: null, endpoint: null, resolvedAt: now, network, eligible: false, reason, records: {} };
}
