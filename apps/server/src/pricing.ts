/**
 * Deterministic pricing + budget arithmetic. The LLM never computes money.
 * Unit of work: 1 GI = 1e9 (pixels × maxIter) — an upper bound on iterations.
 * Worker price (from ENS) is tSWARM base units (18 decimals) per GI.
 */
import type { MandelbrotSpec, TileRect } from '@swarmos/shared';
import { tileCost } from '@swarmos/compute';

export const TOKEN_DECIMALS = 18n;
export const ONE = 10n ** TOKEN_DECIMALS;
const GI = 1_000_000_000n;

export const toBaseUnits = (whole: number): bigint => {
  // Up to 6 decimal places of user input precision.
  const micro = BigInt(Math.round(whole * 1e6));
  return (micro * ONE) / 1_000_000n;
};
export const formatUnits = (v: bigint, dp = 4): string => {
  const neg = v < 0n; const a = neg ? -v : v;
  const whole = a / ONE; const frac = (a % ONE).toString().padStart(18, '0').slice(0, dp).replace(/0+$/, '');
  return (neg ? '-' : '') + whole.toString() + (frac ? '.' + frac : '');
};

export function parsePrice(p: string | null | undefined): bigint | null {
  if (!p || !/^\d{1,30}$/.test(p)) return null;
  return BigInt(p);
}

/** Cost (base units) of a set of tiles at a price, rounded up. */
export function costOf(spec: MandelbrotSpec, rects: TileRect[], pricePerGI: bigint): bigint {
  let units = 0n;
  for (const r of rects) units += BigInt(tileCost(spec, r));
  return (units * pricePerGI + GI - 1n) / GI;
}

/** Worst-case job cost if every tile were done by the most expensive eligible worker. */
export function worstCaseCost(spec: MandelbrotSpec, rects: TileRect[], prices: bigint[]): bigint {
  const max = prices.reduce((m, p) => (p > m ? p : m), 0n);
  return costOf(spec, rects, max);
}
