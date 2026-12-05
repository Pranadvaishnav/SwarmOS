import { MandelbrotSpecSchema } from '@swarmos/shared';
import type { MandelbrotSpec, WorkUnit } from '@swarmos/shared';
import type { WorkloadKernel } from './kernel';
import { asRect, rectUnit } from './kernel';
import { partition, renderTile, spotCheck, tileCost } from './mandelbrot';

const rectOf = (spec: MandelbrotSpec, u: WorkUnit) => {
  const r = asRect(u);
  if (!r) throw new Error('mandelbrot-v1 needs a rect unit');
  if (r.x + r.w > spec.width || r.y + r.h > spec.height) throw new Error('rect outside image');
  return r;
};

export const mandelbrotKernel: WorkloadKernel<MandelbrotSpec> = {
  id: 'mandelbrot-v1', capability: 'mandelbrot-v1', upload: null,
  parseSpec: (x) => MandelbrotSpecSchema.parse(x),
  partition: (spec) => partition(spec).map(rectUnit),
  loadData: () => null,
  prepareInput: () => ({ input: null }),
  inputBytes: () => 0,
  resultBytes: (spec, u) => { const r = rectOf(spec, u); return r.w * r.h * 2; },
  checkUnit: (spec, u) => { try { rectOf(spec, u); return null; } catch (e) { return (e as Error).message; } },
  execute: (spec, u, _in, onProgress) => renderTile(spec, rectOf(spec, u), onProgress).buffer as ArrayBuffer,
  verify: (spec, u, _data, result, samples, seed) => {
    const r = rectOf(spec, u);
    if (result.byteLength !== r.w * r.h * 2) return { ok: false, checked: 0, mismatches: 1, detail: 'bad length' };
    const sc = spotCheck(spec, r, new Uint16Array(result), samples, seed);
    return { ok: sc.ok, checked: sc.checked, mismatches: sc.mismatches, detail: sc.ok ? undefined : `${sc.mismatches}/${sc.checked} sampled pixels mismatched` };
  },
  ops: (spec, u) => tileCost(spec, rectOf(spec, u)),
  describe: (s) => `${s.width}×${s.height} Mandelbrot, ${s.palette} palette`,
};
