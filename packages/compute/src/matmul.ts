/**
 * matmul-v1: exact integer C = A·B, row-block units. A,B are Int16 (|v| ≤ 1000), results Int32 (|C| ≤ 256·1000² < 2^31).
 * Dataset layout (server `data`, upload body): Int16 LE A (m·k) then B (k·n), row-major.
 */
import { MatmulSpecSchema, WORKLOAD_LIMITS } from '@swarmos/shared';
import type { MatmulSpec, WorkUnit } from '@swarmos/shared';
import type { WorkloadKernel } from './kernel';
import { mulberry32 } from './mandelbrot';

const rowsOf = (spec: MatmulSpec, u: WorkUnit) => {
  if (u.kind !== 'rows') throw new Error('matmul-v1 needs a rows unit');
  if (!(u.r0 >= 0 && u.r1 > u.r0 && u.r1 <= spec.m)) throw new Error('rows outside matrix');
  if (u.r1 - u.r0 > spec.rowsPerTask) throw new Error('too many rows in unit');
  return u;
};
const i16 = (b: Uint8Array) => new Int16Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));

/** Deterministic seeded A,B with entries in [-100, 100]. */
export function seededMatrices(spec: Pick<MatmulSpec, 'm' | 'k' | 'n' | 'seed'>): Uint8Array {
  const rnd = mulberry32(spec.seed); const d = new Int16Array(spec.m * spec.k + spec.k * spec.n);
  for (let i = 0; i < d.length; i++) d[i] = Math.floor(rnd() * 201) - 100;
  return new Uint8Array(d.buffer);
}

/** Pure reference: rows [r0,r1) of A·B from an Int16 A rows block (r1-r0)·k and B k·n. */
export function multiplyRows(A: Int16Array, B: Int16Array, rows: number, k: number, n: number, onProgress?: (f: number) => void): Int32Array {
  const C = new Int32Array(rows * n);
  for (let i = 0; i < rows; i++) {
    for (let t = 0; t < k; t++) {
      const a = A[i * k + t]; if (a === 0) continue;
      const bo = t * n, co = i * n;
      for (let j = 0; j < n; j++) C[co + j] += a * B[bo + j];
    }
    if (onProgress && (i + 1) % 8 === 0) onProgress((i + 1) / rows);
  }
  onProgress?.(1);
  return C;
}

/** Owner-side assembly: stack accepted row blocks into the m×n Int32 matrix. */
export function assembleMatrix(spec: Pick<MatmulSpec, 'm' | 'n'>, blocks: { unit: { r0: number; r1: number }; result: ArrayBuffer | Int32Array }[]): Int32Array {
  const C = new Int32Array(spec.m * spec.n);
  for (const b of blocks) C.set(b.result instanceof Int32Array ? b.result : new Int32Array(b.result), b.unit.r0 * spec.n);
  return C;
}

export const matmulKernel: WorkloadKernel<MatmulSpec> = {
  id: 'matmul-v1', capability: 'matmul-v1', upload: { kind: 'matrix-pair', required: false },
  parseSpec: (x) => MatmulSpecSchema.parse(x),
  partition(spec) {
    const out: WorkUnit[] = [];
    for (let r = 0; r < spec.m; r += spec.rowsPerTask) out.push({ kind: 'rows', r0: r, r1: Math.min(spec.m, r + spec.rowsPerTask) });
    return out;
  },
  loadData(spec, upload) {
    if (spec.source === 'seeded') return seededMatrices(spec);
    if (!upload) throw new Error('matmul-v1 upload source needs an uploaded matrix pair');
    if (upload.byteLength !== (spec.m * spec.k + spec.k * spec.n) * 2) throw new Error('upload size does not match m×k and k×n');
    const d = i16(upload);
    for (let i = 0; i < d.length; i++) if (d[i] > WORKLOAD_LIMITS.maxMatrixAbs || d[i] < -WORKLOAD_LIMITS.maxMatrixAbs) throw new Error('matrix entry out of range');
    return new Uint8Array(d.buffer);
  },
  prepareInput(spec, unit, data) {
    const u = rowsOf(spec, unit);
    if (!data) throw new Error('missing matrix data');
    const rows = u.r1 - u.r0; const A = data.subarray(u.r0 * spec.k * 2, u.r1 * spec.k * 2); const B = data.subarray(spec.m * spec.k * 2);
    const input = new Uint8Array(A.byteLength + B.byteLength); input.set(A, 0); input.set(B, rows * spec.k * 2);
    return { input };
  },
  inputBytes: (spec, unit) => { const u = rowsOf(spec, unit); return ((u.r1 - u.r0) * spec.k + spec.k * spec.n) * 2; },
  resultBytes: (spec, unit) => { const u = rowsOf(spec, unit); return (u.r1 - u.r0) * spec.n * 4; },
  checkUnit: (spec, u) => { try { rowsOf(spec, u); return null; } catch (e) { return (e as Error).message; } },
  execute(spec, unit, input, onProgress) {
    const u = rowsOf(spec, unit); const rows = u.r1 - u.r0;
    if (!input || input.byteLength !== (rows * spec.k + spec.k * spec.n) * 2) throw new Error('bad input length');
    const all = i16(input);
    const A = all.subarray(0, rows * spec.k), B = all.subarray(rows * spec.k);
    for (let i = 0; i < all.length; i++) if (all[i] > WORKLOAD_LIMITS.maxMatrixAbs || all[i] < -WORKLOAD_LIMITS.maxMatrixAbs) throw new Error('matrix entry out of range');
    return multiplyRows(A, B, rows, spec.k, spec.n, onProgress).buffer as ArrayBuffer;
  },
  verify(spec, unit, data, result, samples, seed) {
    const u = rowsOf(spec, unit); const rows = u.r1 - u.r0;
    if (!data) return { ok: false, checked: 0, mismatches: 1, detail: 'no reference data' };
    if (result.byteLength !== rows * spec.n * 4) return { ok: false, checked: 0, mismatches: 1, detail: 'bad length' };
    const all = i16(data); const A = all.subarray(0, spec.m * spec.k), B = all.subarray(spec.m * spec.k);
    const C = new Int32Array(result); const rnd = mulberry32(seed);
    const n = Math.min(samples, rows * spec.n); let mismatches = 0;
    for (let s = 0; s < n; s++) {
      const i = Math.floor(rnd() * rows), j = Math.floor(rnd() * spec.n);
      let e = 0; for (let t = 0; t < spec.k; t++) e += A[(u.r0 + i) * spec.k + t] * B[t * spec.n + j];
      if (e !== C[i * spec.n + j]) mismatches++;
    }
    return { ok: mismatches === 0, checked: n, mismatches, detail: mismatches ? `${mismatches}/${n} sampled entries mismatched` : undefined };
  },
  ops: (spec, unit) => { const u = rowsOf(spec, unit); return (u.r1 - u.r0) * spec.k * spec.n; },
  describe: (s) => `${s.m}×${s.k} · ${s.k}×${s.n} integer matrix product (${s.source})`,
};
