import type { Palette } from '@swarmos/shared';

type Stop = [number, number, number];
const STOPS: Record<Palette, Stop[]> = {
  ember: [[8, 0, 0], [120, 10, 0], [230, 90, 10], [255, 200, 60], [255, 250, 220]],
  ice: [[0, 4, 20], [10, 50, 120], [40, 140, 210], [170, 230, 250], [255, 255, 255]],
  aurora: [[2, 8, 20], [10, 90, 80], [40, 200, 120], [140, 90, 220], [240, 220, 255]],
  mono: [[0, 0, 0], [90, 90, 90], [180, 180, 180], [255, 255, 255]],
};

const LUT_SIZE = 1024;
const luts = new Map<Palette, Uint8Array>();

function lut(palette: Palette): Uint8Array {
  let l = luts.get(palette);
  if (l) return l;
  const stops = STOPS[palette];
  l = new Uint8Array(LUT_SIZE * 3);
  for (let i = 0; i < LUT_SIZE; i++) {
    const t = (i / (LUT_SIZE - 1)) * (stops.length - 1);
    const k = Math.min(Math.floor(t), stops.length - 2);
    const f = t - k;
    for (let c = 0; c < 3; c++) l[i * 3 + c] = Math.round(stops[k][c] * (1 - f) + stops[k + 1][c] * f);
  }
  luts.set(palette, l);
  return l;
}

/** Map iteration counts to RGBA. Pixels that never escaped (count >= maxIter) are black. */
export function colorize(counts: Uint16Array, maxIter: number, palette: Palette): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(counts.length * 4);
  const l = lut(palette);
  const denom = Math.log(1 + maxIter);
  for (let p = 0; p < counts.length; p++) {
    const n = counts[p];
    const o = p * 4;
    out[o + 3] = 255;
    if (n >= maxIter) continue;
    const idx = Math.min(LUT_SIZE - 1, Math.floor((Math.log(1 + n) / denom) * (LUT_SIZE - 1)));
    out[o] = l[idx * 3];
    out[o + 1] = l[idx * 3 + 1];
    out[o + 2] = l[idx * 3 + 2];
  }
  return out;
}
