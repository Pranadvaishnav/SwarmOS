import { describe, it, expect } from 'vitest';
import { costOf, formatUnits, parsePrice, toBaseUnits, worstCaseCost, ONE } from '../src/pricing';
import { partition } from '@swarmos/compute';
import type { MandelbrotSpec } from '@swarmos/shared';

const spec: MandelbrotSpec = { workload: 'mandelbrot-v1', width: 1000, height: 1000, centerRe: -0.5, centerIm: 0, span: 3, maxIter: 1000, palette: 'ember', tileSize: 250 };

describe('pricing (deterministic money math)', () => {
  it('converts whole tokens to base units exactly', () => {
    expect(toBaseUnits(5)).toBe(5n * ONE);
    expect(toBaseUnits(0.25)).toBe(ONE / 4n);
    expect(formatUnits(toBaseUnits(12.5))).toBe('12.5');
  });
  it('rejects malformed prices from ENS records', () => {
    expect(parsePrice('200000000000000000')).toBe(2n * 10n ** 17n);
    for (const bad of ['', '-1', '1e18', '0x10', '1.5', 'abc', null, undefined, '9'.repeat(31)]) expect(parsePrice(bad as string)).toBeNull();
  });
  it('full image cost = pixels*maxIter/1e9 * price, and tiles sum to the whole', () => {
    const price = 2n * 10n ** 17n; // 0.2 tSWARM per GI
    const rects = partition(spec);
    const whole = costOf(spec, [{ x: 0, y: 0, w: 1000, h: 1000 }], price); // 1e6 px * 1000 = 1 GI
    expect(whole).toBe(price);
    const sum = rects.reduce((s, r) => s + costOf(spec, [r], price), 0n);
    expect(sum).toBe(whole); // 250x250 tiles divide evenly → no rounding drift
  });
  it('worst case uses the most expensive admissible price', () => {
    const rects = partition(spec);
    expect(worstCaseCost(spec, rects, [1n * ONE, 3n * ONE, 2n * ONE])).toBe(3n * ONE);
  });
  it('rounds up so a worker is never underpaid by truncation', () => {
    expect(costOf(spec, [{ x: 0, y: 0, w: 1, h: 1 }], 1n)).toBe(1n);
  });
});
