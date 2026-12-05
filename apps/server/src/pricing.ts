/**
 * Deterministic pricing + budget arithmetic. The LLM never computes money.
 * Unit of work: 1 GI = 1e9 ops, where each kernel's `ops(spec, unit)` defines an op
 * (mandelbrot: pixels × maxIter upper bound; image: output pixels × filter taps; matmul: multiply-adds; Monte Carlo: samples).
 * Worker price (from ENS) is tSWARM base units (18 decimals) per GI.
 */
import type { TileRect, WorkloadSpec, WorkUnit } from '@swarmos/shared';
import { kernelOf, toUnit } from '@swarmos/compute';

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
  const whole = a / ONE; const all = (a % ONE).toString().padStart(18, '0');
  let frac = all.slice(0, dp).replace(/0+$/, '');
  // A small non-zero amount must never print as "0": extend to two significant digits.
  if (a > 0n && whole === 0n && !frac) { const nz = all.search(/[1-9]/); frac = all.slice(0, Math.min(18, nz + 2)).replace(/0+$/, ''); }
  return (neg ? '-' : '') + whole.toString() + (frac ? '.' + frac : '');
};

export function parsePrice(p: string | null | undefined): bigint | null {
  if (!p || !/^\d{1,30}$/.test(p)) return null;
  return BigInt(p);
}

/** Cost (base units) of a set of tiles at a price, rounded up. */
export function costOf(spec: WorkloadSpec, units: (WorkUnit | TileRect)[], pricePerGI: bigint): bigint {
  return (opsOf(spec, units) * pricePerGI + GI - 1n) / GI;
}
/** Total workload-defined operations of a set of units. */
export function opsOf(spec: WorkloadSpec, units: (WorkUnit | TileRect)[]): bigint {
  const k = kernelOf(spec);
  let n = 0n;
  for (const u of units) n += BigInt(Math.ceil(k.ops(spec, toUnit(u))));
  return n;
}

/** Worst-case job cost if every tile were done by the most expensive eligible worker. */
export function worstCaseCost(spec: WorkloadSpec, rects: (WorkUnit | TileRect)[], prices: bigint[]): bigint {
  const max = prices.reduce((m, p) => (p > m ? p : m), 0n);
  return costOf(spec, rects, max);
}
