import { WORKLOAD_LIMITS } from '@swarmos/shared';
import type { ImageFilterSpec, MatmulSpec, MonteCarloPiSpec, TileResult, WorkloadSpec } from '@swarmos/shared';
import { aggregatePi } from '@swarmos/compute';

/** Owner-side assembled results for the non-Mandelbrot workloads (Mandelbrot keeps its CanvasStage path). */
export interface OutputState {
  workload: 'image-filter-v1' | 'matmul-v1' | 'montecarlo-pi-v1';
  spec: WorkloadSpec;
  /** accepted units / total units */
  done: number; total: number; complete: boolean;
  /** bumps on every change so views can redraw the (mutated in place) buffers */
  version: number;
  image?: { width: number; height: number; rgba: Uint8ClampedArray<ArrayBuffer> };
  matrix?: { m: number; n: number; data: Int32Array; rowsDone: number };
  pi?: { samples: number; hits: number; estimate: number; stdError: number; batches: number; targetSamples: number };
}

/** Mutable accumulator; `snapshot()` makes the immutable-looking state object React renders. */
export class OutputAccumulator {
  private seen = new Set<string>();
  private version = 0;
  private image?: OutputState['image']; private matrix?: OutputState['matrix'];
  private batches = new Map<string, { hits: number; samples: number }>();
  private rowsDone = 0;
  constructor(readonly spec: WorkloadSpec, readonly total: number) {
    if (spec.workload === 'image-filter-v1') this.image = { width: spec.width, height: spec.height, rgba: new Uint8ClampedArray(spec.width * spec.height * 4) };
    else if (spec.workload === 'matmul-v1') this.matrix = { m: spec.m, n: spec.n, data: new Int32Array(spec.m * spec.n), rowsDone: 0 };
  }
  static supports(spec: WorkloadSpec) { return spec.workload !== 'mandelbrot-v1'; }

  /** Idempotent: replays after a reconnect re-send accepted units. Wrong-shaped results are ignored (the server already verified them). */
  add(t: TileResult) {
    if (this.seen.has(t.taskId)) return;
    const buf = t.result instanceof ArrayBuffer ? t.result : ArrayBuffer.isView(t.result) ? (t.result as ArrayBufferView).buffer.slice((t.result as ArrayBufferView).byteOffset, (t.result as ArrayBufferView).byteOffset + (t.result as ArrayBufferView).byteLength) as ArrayBuffer : null;
    if (!buf) return;
    const u = t.unit;
    if (this.image && u.kind === 'rect') {
      if (buf.byteLength !== u.w * u.h * 4 || u.x + u.w > this.image.width || u.y + u.h > this.image.height) return;
      const src = new Uint8Array(buf);
      for (let j = 0; j < u.h; j++) this.image.rgba.set(src.subarray(j * u.w * 4, (j + 1) * u.w * 4), ((u.y + j) * this.image.width + u.x) * 4);
    } else if (this.matrix && u.kind === 'rows') {
      if (u.r1 > this.matrix.m || buf.byteLength !== (u.r1 - u.r0) * this.matrix.n * 4) return;
      this.matrix.data.set(new Int32Array(buf), u.r0 * this.matrix.n); this.rowsDone += u.r1 - u.r0; this.matrix.rowsDone = this.rowsDone;
    } else if (this.spec.workload === 'montecarlo-pi-v1' && u.kind === 'batch') {
      if (buf.byteLength !== 4) return;
      this.batches.set(t.taskId, { hits: new Uint32Array(buf)[0], samples: u.samples });
    } else return;
    this.seen.add(t.taskId); this.version++;
  }
  snapshot(): OutputState {
    const s = this.spec as ImageFilterSpec | MatmulSpec | MonteCarloPiSpec;
    const done = this.seen.size;
    const base = { workload: s.workload, spec: this.spec, done, total: this.total, complete: done >= this.total, version: this.version } as const;
    if (this.image) return { ...base, image: this.image };
    if (this.matrix) return { ...base, matrix: this.matrix };
    const a = aggregatePi([...this.batches.values()]);
    return { ...base, pi: { ...a, batches: this.batches.size, targetSamples: (this.spec as MonteCarloPiSpec).samples } };
  }
}

/** Largest side/pixel budget a decoded upload may have. */
export function fitWithin(w: number, h: number, maxSide = WORKLOAD_LIMITS.maxImageSide, maxPixels = WORKLOAD_LIMITS.maxImagePixels): { w: number; h: number } {
  let s = Math.min(1, maxSide / Math.max(w, h), Math.sqrt(maxPixels / (w * h)));
  let nw = Math.max(1, Math.floor(w * s)), nh = Math.max(1, Math.floor(h * s));
  while (nw * nh > maxPixels || nw > maxSide || nh > maxSide) { s *= 0.99; nw = Math.max(1, Math.floor(w * s)); nh = Math.max(1, Math.floor(h * s)); }
  return { w: nw, h: nh };
}

/** Blue → yellow heatmap RGBA for an integer matrix (symmetric about 0 so signs read correctly). */
export function heatmapRgba(data: Int32Array): Uint8ClampedArray<ArrayBuffer> {
  let max = 1; for (let i = 0; i < data.length; i++) { const a = Math.abs(data[i]); if (a > max) max = a; }
  const out = new Uint8ClampedArray(data.length * 4);
  for (let i = 0; i < data.length; i++) {
    const t = data[i] / max; // -1..1: blue (negative) through dark (0) to orange (positive)
    const k = Math.abs(t), to = t < 0 ? [70, 130, 230] : [240, 150, 50];
    const p = [30 + (to[0] - 30) * k, 30 + (to[1] - 30) * k, 40 + (to[2] - 40) * k];
    out[i * 4] = p[0]; out[i * 4 + 1] = p[1]; out[i * 4 + 2] = p[2]; out[i * 4 + 3] = 255;
  }
  return out;
}

export function rgbaToPngBlob(rgba: Uint8ClampedArray<ArrayBuffer>, w: number, h: number): Promise<Blob> {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  c.getContext('2d')!.putImageData(new ImageData(rgba, w, h), 0, 0);
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('PNG encode failed'))), 'image/png'));
}

/** Decode a user image in the browser, downscale within limits, return RGBA. Nothing leaves the browser here. */
export async function decodeImageToRgba(file: Blob): Promise<{ width: number; height: number; rgba: Uint8ClampedArray<ArrayBuffer> }> {
  const bmp = await createImageBitmap(file);
  const { w, h } = fitWithin(bmp.width, bmp.height);
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.imageSmoothingQuality = 'high'; g.drawImage(bmp, 0, 0, w, h); bmp.close?.();
  const d = g.getImageData(0, 0, w, h);
  return { width: w, height: h, rgba: d.data as Uint8ClampedArray<ArrayBuffer> };
}
