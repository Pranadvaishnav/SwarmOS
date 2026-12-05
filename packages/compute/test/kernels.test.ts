import { describe, expect, it } from 'vitest';
import { IMAGE_OPS } from '@swarmos/shared';
import type { ImageFilterSpec, MatmulSpec, MonteCarloPiSpec, WorkUnit } from '@swarmos/shared';
import {
  aggregatePi, assembleImage, assembleMatrix, batchSeed, countHits, filterPixel, filterRect, getKernel, kernelOf, mulberry32,
  parseSpec, registeredWorkloads, renderTile, seededMatrices, toUnit,
} from '../src/index';

const rgba = (w: number, h: number, seed = 7) => { const r = mulberry32(seed); const d = new Uint8Array(w * h * 4); for (let i = 0; i < d.length; i++) d[i] = Math.floor(r() * 256); return d; };
const imgSpec = (o: Partial<ImageFilterSpec>): ImageFilterSpec => ({ workload: 'image-filter-v1', uploadId: 'a'.repeat(16), width: 37, height: 29, op: 'grayscale', blurRadius: 2, brightness: 0, contrast: 0, tileSize: 32, ...o } as ImageFilterSpec);
const cat = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);

describe('registry', () => {
  it('registers all four audited kernels and nothing else', () => {
    expect(registeredWorkloads().sort()).toEqual(['image-filter-v1', 'mandelbrot-v1', 'matmul-v1', 'montecarlo-pi-v1']);
  });
  it('unknown workloads are rejected, never mapped to mandelbrot', () => {
    expect(getKernel('python-v1')).toBeNull();
    expect(getKernel(undefined)).toBeNull();
    expect(() => kernelOf({ workload: 'eval-v1' })).toThrow(/unsupported/);
    expect(parseSpec({ workload: 'mine-bitcoin' })).toMatchObject({ ok: false });
    expect(parseSpec({ width: 64, height: 64 })).toMatchObject({ ok: false });
  });
});

describe('mandelbrot through the registry', () => {
  const spec = { workload: 'mandelbrot-v1', width: 128, height: 96, centerRe: -0.5, centerIm: 0, span: 3, maxIter: 200, palette: 'ember', tileSize: 64 } as const;
  it('is byte-identical to renderTile and verifies; corruption is caught', () => {
    const k = kernelOf(spec); const units = k.partition(spec);
    expect(units.length).toBe(4);
    for (const u of units) {
      const out = k.execute(spec, u, null);
      const r = u as Extract<WorkUnit, { kind: 'rect' }>;
      expect(Buffer.from(out).equals(Buffer.from(renderTile(spec, r).buffer))).toBe(true);
      expect(out.byteLength).toBe(k.resultBytes(spec, u));
      expect(k.verify(spec, u, null, out, 24, 5).ok).toBe(true);
      const bad = new Uint16Array(out.slice(0)); bad.fill(3);
      expect(k.verify(spec, u, null, bad.buffer, 24, 5).ok).toBe(false);
    }
    expect(toUnit({ x: 0, y: 0, w: 4, h: 4 })).toMatchObject({ kind: 'rect' });
  });
});

describe('image-filter-v1: tiles + halo are byte-identical to a full pass', () => {
  const cases: Partial<ImageFilterSpec>[] = [
    { op: 'grayscale' }, { op: 'edge' }, { op: 'sharpen' }, { op: 'adjust', brightness: 30, contrast: -20 }, { op: 'adjust', brightness: -80, contrast: 100 },
    { op: 'blur', blurRadius: 1 }, { op: 'blur', blurRadius: 2 }, { op: 'blur', blurRadius: 3 }, { op: 'blur', blurRadius: 4 },
  ];
  for (const sz of [[37, 29], [64, 64], [33, 100], [1, 1], [5, 70]]) for (const c of cases) {
    it(`${c.op}${c.op === 'blur' ? c.blurRadius : ''} ${sz[0]}x${sz[1]}`, () => {
      const spec = imgSpec({ ...c, width: sz[0], height: sz[1] });
      const k = kernelOf(spec); const full = rgba(spec.width, spec.height, sz[0] * 31 + sz[1]);
      const data = k.loadData(spec, full)!;
      const whole = { x: 0, y: 0, w: spec.width, h: spec.height };
      const ref = filterRect(spec, whole, whole, full);
      const tiles = k.partition(spec).map((u: WorkUnit) => {
        const { input, inputRect } = k.prepareInput(spec, u, data);
        expect(input!.byteLength).toBe(k.inputBytes(spec, u));
        expect(inputRect).toBeTruthy();
        const result = k.execute(spec, u, input);
        expect(result.byteLength).toBe(k.resultBytes(spec, u));
        expect(k.verify(spec, u, data, result, 50, 3).ok).toBe(true);
        return { rect: u as any, result };
      });
      expect(cat(new Uint8Array(assembleImage(spec, tiles).buffer), ref)).toBe(true);
      // independent per-pixel reference agrees too (alpha passthrough included)
      for (let y = 0; y < spec.height; y += 3) for (let x = 0; x < spec.width; x += 2) {
        const e = filterPixel(spec, full, x, y); const o = (y * spec.width + x) * 4;
        expect([ref[o], ref[o + 1], ref[o + 2], ref[o + 3]]).toEqual(e);
        expect(ref[o + 3]).toBe(full[o + 3]);
      }
    });
  }
  it('known values: grayscale, sharpen on flat area, edge on flat area', () => {
    const flat = new Uint8Array(8 * 8 * 4).fill(100);
    const w = { x: 0, y: 0, w: 8, h: 8 };
    expect(filterRect(imgSpec({ op: 'sharpen', width: 8, height: 8 }), w, w, flat)[4 * 9]).toBe(100);
    expect(filterRect(imgSpec({ op: 'edge', width: 8, height: 8 }), w, w, flat)[4 * 9]).toBe(0);
    expect(filterRect(imgSpec({ op: 'blur', blurRadius: 3, width: 8, height: 8 }), w, w, flat)[4 * 9]).toBe(100);
    const px = new Uint8Array([255, 0, 0, 77, 0, 255, 0, 1, 0, 0, 255, 2, 255, 255, 255, 3]);
    const g = filterRect(imgSpec({ op: 'grayscale', width: 4, height: 1 }), { x: 0, y: 0, w: 4, h: 1 }, { x: 0, y: 0, w: 4, h: 1 }, px);
    expect([g[0], g[4], g[8], g[12]]).toEqual([77, 149, 29, 255]);
    expect([g[3], g[7], g[11], g[15]]).toEqual([77, 1, 2, 3]);
  });
  it('verify catches a corrupted tile, a short result and a wrong-size input', () => {
    const spec = imgSpec({ op: 'blur', width: 64, height: 64, tileSize: 64 }); const k = kernelOf(spec);
    const data = rgba(64, 64); const u = k.partition(spec)[0];
    const ok = k.execute(spec, u, k.prepareInput(spec, u, data).input);
    const bad = new Uint8Array(ok.slice(0)); for (let i = 0; i < bad.length; i += 4) bad[i] = (bad[i] + 9) & 255;
    expect(k.verify(spec, u, data, bad.buffer, 24, 1).ok).toBe(false);
    expect(k.verify(spec, u, data, ok.slice(0, 10), 24, 1).ok).toBe(false);
    expect(() => k.execute(spec, u, new Uint8Array(10))).toThrow();
    expect(() => k.loadData(spec, new Uint8Array(10))).toThrow();
    expect(k.checkUnit(spec, { kind: 'rect', x: 60, y: 0, w: 10, h: 10 })).toMatch(/outside/);
    expect(k.checkUnit(spec, { kind: 'rows', r0: 0, r1: 1 })).toMatch(/rect/);
  });
});

describe('matmul-v1', () => {
  const spec: MatmulSpec = { workload: 'matmul-v1', m: 13, k: 9, n: 11, source: 'seeded', seed: 42, rowsPerTask: 4 };
  const ref = (d: Uint8Array, s: MatmulSpec) => { // trusted naive reference
    const x = new Int16Array(d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength)); const A = x.subarray(0, s.m * s.k), B = x.subarray(s.m * s.k);
    const C = new Int32Array(s.m * s.n); for (let i = 0; i < s.m; i++) for (let j = 0; j < s.n; j++) { let t = 0; for (let q = 0; q < s.k; q++) t += A[i * s.k + q] * B[q * s.n + j]; C[i * s.n + j] = t; } return C;
  };
  it('row blocks assemble to the reference product (seeded)', () => {
    const k = kernelOf(spec); const data = k.loadData(spec, null)!;
    expect(Buffer.from(data).equals(Buffer.from(seededMatrices(spec)))).toBe(true);
    const units = k.partition(spec); expect(units.length).toBe(4);
    const blocks = units.map((u: any) => {
      const { input } = k.prepareInput(spec, u, data); expect(input!.byteLength).toBe(k.inputBytes(spec, u));
      const result = k.execute(spec, u, input); expect(result.byteLength).toBe(k.resultBytes(spec, u));
      expect(k.verify(spec, u, data, result, 30, 9).ok).toBe(true);
      return { unit: u, result };
    });
    expect(Array.from(assembleMatrix(spec, blocks))).toEqual(Array.from(ref(data, spec)));
  });
  it('uploaded matrices: exact for max-magnitude entries, rejects out of range / wrong size', () => {
    const s: MatmulSpec = { ...spec, source: 'upload', uploadId: 'b'.repeat(16), m: 3, k: 256, n: 3, rowsPerTask: 3 }; const k = kernelOf(s);
    const d = new Int16Array(3 * 256 + 256 * 3).fill(1000);
    const data = k.loadData(s, new Uint8Array(d.buffer))!; const u = k.partition(s)[0];
    const out = new Int32Array(k.execute(s, u, k.prepareInput(s, u, data).input));
    expect(out[0]).toBe(256 * 1000 * 1000);
    d[5] = 1001; expect(() => k.loadData(s, new Uint8Array(d.buffer))).toThrow(/range/);
    expect(() => k.loadData(s, new Uint8Array(10))).toThrow();
  });
  it('verify catches a single corrupted entry among many (all entries sampled) and truncated results', () => {
    const k = kernelOf(spec); const data = k.loadData(spec, null)!; const u = k.partition(spec)[0];
    const good = k.execute(spec, u, k.prepareInput(spec, u, data).input);
    const bad = new Int32Array(good.slice(0)); bad[7] += 1;
    expect(k.verify(spec, u, data, bad.buffer, 100000, 1).ok).toBe(false);
    expect(k.verify(spec, u, data, good.slice(4), 24, 1).ok).toBe(false);
    expect(k.checkUnit(spec, { kind: 'rows', r0: 10, r1: 20 })).toMatch(/outside|too many/);
  });
});

describe('montecarlo-pi-v1', () => {
  const spec: MonteCarloPiSpec = { workload: 'montecarlo-pi-v1', samples: 250_000, batchSamples: 100_000, seed: 99 };
  it('deterministic seeded batches, aggregate gives a plausible π with real sample count', () => {
    const k = kernelOf(spec); const units = k.partition(spec) as Extract<WorkUnit, { kind: 'batch' }>[];
    expect(units.map((u) => u.samples)).toEqual([100_000, 100_000, 50_000]);
    const res = units.map((u) => ({ hits: new Uint32Array(k.execute(spec, u, null))[0], samples: u.samples }));
    expect(res.map((r) => r.hits)).toEqual(units.map((u) => countHits(spec.seed, u.index, u.samples)));
    expect(batchSeed(1, 0)).not.toBe(batchSeed(1, 1));
    const a = aggregatePi(res);
    expect(a.samples).toBe(250_000);
    expect(Math.abs(a.estimate - Math.PI)).toBeLessThan(6 * a.stdError);
    expect(a.stdError).toBeGreaterThan(0.001);
  });
  it('verify recomputes the batch and catches forged counts (plausible or not)', () => {
    const k = kernelOf(spec); const u = k.partition(spec)[0];
    const good = k.execute(spec, u, null); const h = new Uint32Array(good)[0];
    expect(k.verify(spec, u, null, good, 24, 1)).toMatchObject({ ok: true, checked: 100_000 });
    expect(k.verify(spec, u, null, new Uint32Array([h + 5]).buffer, 24, 1).ok).toBe(false);   // plausible but wrong
    expect(k.verify(spec, u, null, new Uint32Array([100_000]).buffer, 24, 1).ok).toBe(false); // implausible
    expect(k.verify(spec, u, null, new Uint32Array([1, 2]).buffer, 24, 1).ok).toBe(false);    // bad length
    expect(k.checkUnit(spec, { kind: 'batch', index: 9, samples: 100_000 })).toMatch(/range/);
    expect(k.checkUnit(spec, { kind: 'batch', index: 0, samples: 5 })).toMatch(/size/);
  });
  it('rejects specs that would need too many batches', () => {
    expect(() => kernelOf(spec).parseSpec({ ...spec, samples: 1_000_000_000, batchSamples: 10_000 })).toThrow();
  });
});
