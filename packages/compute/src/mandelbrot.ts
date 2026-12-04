/**
 * Deterministic Mandelbrot kernel (workload: mandelbrot-v1).
 * Pure float64 arithmetic with a fixed operation order → identical iteration
 * counts on every conforming JS engine. Used by browser Web Workers (compute)
 * and by the coordinator (sampled spot-check verification).
 */
import type { MandelbrotSpec, TileRect } from '@swarmos/shared';

/** Complex-plane coordinate of pixel column/row centre. */
export function pixelToComplex(spec: MandelbrotSpec, px: number, py: number): [number, number] {
  const step = spec.span / spec.width;
  const re = spec.centerRe + (px - spec.width / 2) * step;
  const im = spec.centerIm - (py - spec.height / 2) * step;
  return [re, im];
}

/** Escape-time iteration count for a single pixel (maxIter = inside). */
export function iteratePixel(spec: MandelbrotSpec, px: number, py: number): number {
  const [cr, ci] = pixelToComplex(spec, px, py);
  // cardioid / period-2 bulb shortcut — exact, keeps phones fast on interior pixels
  const q = (cr - 0.25) * (cr - 0.25) + ci * ci;
  if (q * (q + (cr - 0.25)) <= 0.25 * ci * ci) return spec.maxIter;
  if ((cr + 1) * (cr + 1) + ci * ci <= 0.0625) return spec.maxIter;
  let zr = 0;
  let zi = 0;
  let zr2 = 0;
  let zi2 = 0;
  let n = 0;
  while (n < spec.maxIter && zr2 + zi2 <= 4) {
    zi = 2 * zr * zi + ci;
    zr = zr2 - zi2 + cr;
    zr2 = zr * zr;
    zi2 = zi * zi;
    n++;
  }
  return n;
}

/**
 * Render a tile into a Uint16Array of iteration counts (row-major, w*h).
 * onProgress is called with a fraction roughly every `progressRows` rows.
 */
export function renderTile(
  spec: MandelbrotSpec,
  rect: TileRect,
  onProgress?: (fraction: number) => void,
  progressRows = 16,
): Uint16Array {
  const out = new Uint16Array(rect.w * rect.h);
  for (let j = 0; j < rect.h; j++) {
    const py = rect.y + j;
    const row = j * rect.w;
    for (let i = 0; i < rect.w; i++) out[row + i] = iteratePixel(spec, rect.x + i, py);
    if (onProgress && (j + 1) % progressRows === 0) onProgress((j + 1) / rect.h);
  }
  onProgress?.(1);
  return out;
}

/** Split an image into tiles (row-major order, edge tiles clipped). */
export function partition(spec: MandelbrotSpec): TileRect[] {
  const tiles: TileRect[] = [];
  for (let y = 0; y < spec.height; y += spec.tileSize) {
    for (let x = 0; x < spec.width; x += spec.tileSize) {
      tiles.push({ x, y, w: Math.min(spec.tileSize, spec.width - x), h: Math.min(spec.tileSize, spec.height - y) });
    }
  }
  return tiles;
}

/** Cheap deterministic PRNG (mulberry32) for choosing spot-check samples. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface SpotCheckResult {
  ok: boolean;
  checked: number;
  mismatches: number;
  firstMismatch?: { i: number; j: number; expected: number; got: number };
}

/**
 * Sampled verification: recompute `samples` random pixels of a returned tile.
 * NOT a proof of computation — a worker could pass by luck or partial honesty.
 * Probability a tile with fraction f of wrong pixels passes = (1-f)^samples.
 */
export function spotCheck(
  spec: MandelbrotSpec,
  rect: TileRect,
  counts: Uint16Array,
  samples: number,
  seed: number,
): SpotCheckResult {
  if (counts.length !== rect.w * rect.h) return { ok: false, checked: 0, mismatches: 1 };
  const rnd = mulberry32(seed);
  let mismatches = 0;
  let firstMismatch: SpotCheckResult['firstMismatch'];
  const n = Math.min(samples, counts.length);
  for (let k = 0; k < n; k++) {
    const i = Math.floor(rnd() * rect.w);
    const j = Math.floor(rnd() * rect.h);
    const expected = iteratePixel(spec, rect.x + i, rect.y + j);
    const got = counts[j * rect.w + i];
    if (expected !== got) {
      mismatches++;
      firstMismatch ??= { i, j, expected, got };
    }
  }
  return { ok: mismatches === 0, checked: n, mismatches, firstMismatch };
}

/** Estimated work units of a tile (pixels × maxIter upper bound), used for pricing. */
export function tileCost(spec: MandelbrotSpec, rect: TileRect): number {
  return rect.w * rect.h * spec.maxIter;
}
