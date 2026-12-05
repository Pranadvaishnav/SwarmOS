/** Worker-side assignment validation (apps/web/src/worker/task.ts): registered kernels only, device consent, exact input length. */
import { describe, expect, it } from 'vitest';
import { kernelOf } from '@swarmos/compute';
import { parseMatrixCsv, packMatrixPair } from '../../web/src/worker/matrixCsv';
import { OutputAccumulator, fitWithin } from '../../web/src/worker/output';
import { checkAssignment } from '../../web/src/worker/task';

const img = { workload: 'image-filter-v1', uploadId: 'a'.repeat(16), width: 40, height: 40, op: 'blur', blurRadius: 2, brightness: 0, contrast: 0, tileSize: 32 };
const mk = (spec: any, unit: any, input?: ArrayBuffer): any => ({ jobId: 'j', taskId: 't0', assignmentId: 'x', spec, unit, input, deadline: 0, ownerAgent: 'o' });
const ALL = ['mandelbrot-v1', 'image-filter-v1', 'matmul-v1', 'montecarlo-pi-v1'] as const;

describe('worker checkAssignment', () => {
  const unit = { kind: 'rect', x: 0, y: 0, w: 32, h: 32 };
  const good = () => kernelOf(img).prepareInput(img as any, unit as any, new Uint8Array(40 * 40 * 4)).input!;
  it('accepts a well-formed assignment with the exact input length', () => {
    const inp = good(); const r = checkAssignment(mk(img, unit, inp.buffer as ArrayBuffer), ALL);
    expect(r.ok).toBe(true);
  });
  it('refuses unknown workloads (no fallback to mandelbrot), bad specs, bad units, wrong input lengths', () => {
    expect(checkAssignment(mk({ workload: 'python-v1', code: 'x' }, unit), ALL)).toMatchObject({ ok: false, reason: expect.stringContaining('unsupported') });
    expect(checkAssignment(mk({ ...img, op: 'rm -rf' }, unit, good().buffer as ArrayBuffer), ALL).ok).toBe(false);
    expect(checkAssignment(mk({ ...img, width: 99999 }, unit), ALL).ok).toBe(false);
    expect(checkAssignment(mk(img, { kind: 'rect', x: 30, y: 0, w: 32, h: 32 }, good().buffer as ArrayBuffer), ALL).ok).toBe(false);   // outside image
    expect(checkAssignment(mk(img, { kind: 'rect', x: 0, y: 0, w: 5000, h: 5 }), ALL).ok).toBe(false);
    expect(checkAssignment(mk(img, unit, new ArrayBuffer(10)), ALL)).toMatchObject({ ok: false, reason: 'bad input length' });
    expect(checkAssignment(mk(img, unit), ALL)).toMatchObject({ ok: false });                                                            // missing input
    expect(checkAssignment(mk({ workload: 'montecarlo-pi-v1', samples: 20000, batchSamples: 10000, seed: 1 }, { kind: 'batch', index: 0, samples: 10000 }, new ArrayBuffer(8)), ALL)).toMatchObject({ ok: false });  // unexpected input
  });
  it('enforces the device owner\'s own consent: a device that did not tick the workload runs nothing', () => {
    expect(checkAssignment(mk(img, unit, good().buffer as ArrayBuffer), ['mandelbrot-v1'])).toMatchObject({ ok: false, reason: expect.stringContaining('not consented') });
    const mc = { workload: 'montecarlo-pi-v1', samples: 20000, batchSamples: 10000, seed: 1 };
    expect(checkAssignment(mk(mc, { kind: 'batch', index: 0, samples: 10000 }), ['montecarlo-pi-v1']).ok).toBe(true);
  });
});

describe('owner-side helpers', () => {
  it('matrix CSV parsing enforces integers, rectangular shape, ±1000 and dims', () => {
    expect(parseMatrixCsv('1,2,3\n4,5,6\n')).toMatchObject({ rows: 2, cols: 3 });
    expect(() => parseMatrixCsv('1,2\n3')).toThrow(/row 2/);
    expect(() => parseMatrixCsv('1,2.5')).toThrow(/integer/);
    expect(() => parseMatrixCsv('1,1001')).toThrow(/±1000/);
    expect(() => parseMatrixCsv('1,<script>')).toThrow();
    expect(() => parseMatrixCsv(Array(300).fill('1').join('\n'))).toThrow(/rows/);
    expect(() => packMatrixPair('1,2', '1,2')).toThrow(/columns must equal/);
    const p = packMatrixPair('1,2\n3,4', '5\n6'); expect([p.m, p.k, p.n, p.body.byteLength]).toEqual([2, 2, 1, (4 + 2) * 2]);
  });
  it('fitWithin keeps images within side and pixel limits', () => {
    for (const [w, h] of [[4000, 3000], [1024, 1024], [10, 5000], [1, 1]]) { const f = fitWithin(w, h); expect(f.w).toBeLessThanOrEqual(1024); expect(f.h).toBeLessThanOrEqual(1024); expect(f.w * f.h).toBeLessThanOrEqual(1024 * 1024); expect(f.w).toBeGreaterThanOrEqual(1); }
  });
  it('OutputAccumulator assembles idempotently and ignores wrong-shaped results', () => {
    const spec: any = { workload: 'montecarlo-pi-v1', samples: 20000, batchSamples: 10000, seed: 1 };
    const a = new OutputAccumulator(spec, 2); const t = (id: string, i: number, hits: number) => ({ taskId: id, unit: { kind: 'batch', index: i, samples: 10000 }, result: new Uint32Array([hits]).buffer } as any);
    a.add(t('t0', 0, 7800)); a.add(t('t0', 0, 7800)); a.add({ ...t('t1', 1, 1), result: new ArrayBuffer(3) });
    expect(a.snapshot()).toMatchObject({ done: 1, complete: false, pi: { samples: 10000, hits: 7800 } });
    a.add(t('t1', 1, 7850)); const s = a.snapshot(); expect(s.complete).toBe(true); expect(s.pi!.samples).toBe(20000); expect(s.pi!.estimate).toBeCloseTo(4 * 15650 / 20000, 9);
  });
});
