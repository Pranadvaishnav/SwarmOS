/**
 * montecarlo-pi-v1: seeded uniform points in the unit square, count hits with x²+y² ≤ 1.
 * Batch i uses a seed derived from (seed, i); results are bit-identical on every engine
 * (mulberry32 → exact doubles k/2^32; fixed operation order).
 */
import { MonteCarloPiSpecSchema, WORKLOAD_LIMITS } from '@swarmos/shared';
import type { MonteCarloPiSpec, WorkUnit } from '@swarmos/shared';
import type { WorkloadKernel } from './kernel';
import { mulberry32 } from './mandelbrot';

export const batchSeed = (seed: number, index: number) => ((Math.imul(seed ^ Math.imul(index + 1, 0x9e3779b1), 0x85ebca6b) >>> 0) ^ (index >>> 3)) >>> 0 || 1;

export function countHits(seed: number, index: number, samples: number, onProgress?: (f: number) => void): number {
  const rnd = mulberry32(batchSeed(seed, index)); let hits = 0;
  const step = Math.max(1, Math.floor(samples / 20));
  for (let i = 0; i < samples; i++) {
    const x = rnd(), y = rnd();
    if (x * x + y * y <= 1) hits++;
    if (onProgress && (i + 1) % step === 0) onProgress((i + 1) / samples);
  }
  onProgress?.(1);
  return hits;
}

const batchOf = (spec: MonteCarloPiSpec, u: WorkUnit) => {
  if (u.kind !== 'batch') throw new Error('montecarlo-pi-v1 needs a batch unit');
  const n = Math.ceil(spec.samples / spec.batchSamples);
  if (u.index >= n) throw new Error('batch index out of range');
  const expect = u.index === n - 1 ? spec.samples - (n - 1) * spec.batchSamples : spec.batchSamples;
  if (u.samples !== expect) throw new Error('batch size does not match the spec');
  return u;
};

/** Owner-side aggregation: π ≈ 4·hits/N with its standard error 4·sqrt(p(1-p)/N) and the real sample count. */
export function aggregatePi(batches: { hits: number; samples: number }[]) {
  let hits = 0, n = 0; for (const b of batches) { hits += b.hits; n += b.samples; }
  const p = n ? hits / n : 0;
  return { samples: n, hits, estimate: 4 * p, stdError: n ? 4 * Math.sqrt((p * (1 - p)) / n) : 0 };
}

/** Largest batch the verifier recomputes in full (≈ tens of ms); bigger batches are recomputed with probability 2M/samples. */
export const MC_FULL_RECHECK = 2_000_000;

export const monteCarloKernel: WorkloadKernel<MonteCarloPiSpec> = {
  id: 'montecarlo-pi-v1', capability: 'montecarlo-pi-v1', upload: null,
  parseSpec(x) {
    const s = MonteCarloPiSpecSchema.parse(x);
    if (Math.ceil(s.samples / s.batchSamples) > WORKLOAD_LIMITS.maxUnitsPerJob) throw new Error('too many batches');
    return s;
  },
  partition(spec) {
    const n = Math.ceil(spec.samples / spec.batchSamples); const out: WorkUnit[] = [];
    for (let i = 0; i < n; i++) out.push({ kind: 'batch', index: i, samples: i === n - 1 ? spec.samples - (n - 1) * spec.batchSamples : spec.batchSamples });
    return out;
  },
  loadData: () => null,
  prepareInput: () => ({ input: null }),
  inputBytes: () => 0,
  resultBytes: () => 4,
  checkUnit: (spec, u) => { try { batchOf(spec, u); return null; } catch (e) { return (e as Error).message; } },
  execute(spec, unit, _in, onProgress) {
    const u = batchOf(spec, unit);
    const out = new Uint32Array(1); out[0] = countHits(spec.seed, u.index, u.samples, onProgress);
    return out.buffer as ArrayBuffer;
  },
  verify(spec, unit, _data, result, _samples, seed) {
    const u = batchOf(spec, unit);
    if (result.byteLength !== 4) return { ok: false, checked: 0, mismatches: 1, detail: 'bad length' };
    const hits = new Uint32Array(result)[0];
    if (hits > u.samples) return { ok: false, checked: 0, mismatches: 1, detail: 'hits exceed samples' };
    // statistical sanity on EVERY batch: p must be within 8σ of π/4 (catches blatant forgeries, no recomputation)
    const sd = Math.sqrt((Math.PI / 4) * (1 - Math.PI / 4) / u.samples);
    if (Math.abs(hits / u.samples - Math.PI / 4) > 8 * sd) return { ok: false, checked: 0, mismatches: 1, detail: 'hit rate is not plausible for uniform points' };
    // exact recomputation of the batch in full: always for ≤ MC_FULL_RECHECK samples, else with probability MC_FULL_RECHECK/samples
    if (mulberry32(seed)() >= Math.min(1, MC_FULL_RECHECK / u.samples)) return { ok: true, checked: 0, mismatches: 0, detail: 'sanity check only (batch not sampled for recomputation)' };
    const exp = countHits(spec.seed, u.index, u.samples);
    return exp === hits ? { ok: true, checked: u.samples, mismatches: 0 } : { ok: false, checked: u.samples, mismatches: 1, detail: `recomputed ${exp} hits, got ${hits}` };
  },
  ops: (spec, unit) => batchOf(spec, unit).samples,
  describe: (s) => `${s.samples.toLocaleString('en-US')} Monte Carlo samples for π in batches of ${s.batchSamples.toLocaleString('en-US')}`,
};
