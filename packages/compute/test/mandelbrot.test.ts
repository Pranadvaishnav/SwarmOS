import { describe, it, expect } from 'vitest';
import { iteratePixel, renderTile, partition, spotCheck, pixelToComplex } from '../src/mandelbrot';
import type { MandelbrotSpec } from '@swarmos/shared';

const spec: MandelbrotSpec = {
  workload: 'mandelbrot-v1', width: 200, height: 120, centerRe: -0.5, centerIm: 0,
  span: 3, maxIter: 256, palette: 'ember', tileSize: 64,
};

describe('mandelbrot-v1 kernel', () => {
  it('maps centre pixel to centre coordinate', () => {
    expect(pixelToComplex(spec, 100, 60)).toEqual([-0.5, 0]);
  });
  it('origin is inside, far point escapes immediately', () => {
    const s = { ...spec, centerRe: 0, centerIm: 0 };
    expect(iteratePixel(s, 100, 60)).toBe(256);
    const far = { ...spec, centerRe: 2.9, centerIm: 2.9, span: 0.01 };
    expect(iteratePixel(far, 100, 60)).toBe(1);
  });
  it('known fixture checksum is stable', () => {
    const full = renderTile(spec, { x: 0, y: 0, w: 200, h: 120 });
    let sum = 0; for (const v of full) sum = (sum * 31 + v) >>> 0;
    expect(sum).toMatchInlineSnapshot(`242504543`);
  });
  it('partition covers every pixel exactly once and tiles assemble to full render', () => {
    const tiles = partition(spec);
    expect(tiles.length).toBe(4 * 2);
    const full = renderTile(spec, { x: 0, y: 0, w: 200, h: 120 });
    const assembled = new Uint16Array(200 * 120); const seen = new Uint8Array(200 * 120);
    for (const t of tiles) {
      const r = renderTile(spec, t);
      for (let j = 0; j < t.h; j++) for (let i = 0; i < t.w; i++) {
        const idx = (t.y + j) * 200 + t.x + i; assembled[idx] = r[j * t.w + i]; seen[idx]++;
      }
    }
    expect(seen.every((v) => v === 1)).toBe(true);
    expect(assembled).toEqual(full);
  });
  it('spot check accepts honest and rejects forged tiles', () => {
    const t = partition(spec)[1];
    const honest = renderTile(spec, t);
    expect(spotCheck(spec, t, honest, 64, 42).ok).toBe(true);
    const forged = honest.map(() => 7);
    expect(spotCheck(spec, t, forged, 64, 42).ok).toBe(false);
    expect(spotCheck(spec, t, honest.slice(1), 64, 42).ok).toBe(false);
  });
});
