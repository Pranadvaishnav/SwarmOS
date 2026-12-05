/**
 * image-filter-v1: integer-only RGBA8 filters, clamp-to-edge borders, alpha passthrough.
 * Every output pixel depends only on input pixels within `halo` of it, so tiles + halo are byte-identical to a full pass.
 */
import { ImageFilterSpecSchema } from '@swarmos/shared';
import type { ImageFilterSpec, TileRect, WorkUnit } from '@swarmos/shared';
import type { WorkloadKernel } from './kernel';
import { asRect, rectUnit } from './kernel';
import { mulberry32 } from './mandelbrot';

export const haloOf = (s: Pick<ImageFilterSpec, 'op' | 'blurRadius'>) => (s.op === 'blur' ? s.blurRadius : s.op === 'edge' || s.op === 'sharpen' ? 1 : 0);
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const lum = (r: number, g: number, b: number) => (77 * r + 150 * g + 29 * b + 128) >> 8;

/** Binomial row of order 2r: C(2r, i); sum = 4^r. */
export function binomialKernel(r: number): number[] {
  const n = 2 * r; const k = [1];
  for (let i = 1; i <= n; i++) k.push((k[i - 1] * (n - i + 1)) / i);
  return k;
}

/** Brightness/contrast LUT. contrast scales around 128 (percent), brightness adds round(b*255/100). */
export function adjustLut(brightness: number, contrast: number): Uint8Array {
  const add = Math.trunc((brightness * 255 + (brightness >= 0 ? 50 : -50)) / 100);
  const lut = new Uint8Array(256);
  for (let v = 0; v < 256; v++) lut[v] = clamp(Math.floor(((v - 128) * (100 + contrast) + 50) / 100) + 128 + add, 0, 255);
  return lut;
}

/** Window access: pixel (x,y) in full-image coordinates from a buffer holding the rect `ir` of the image. */
function reader(img: Uint8Array, ir: TileRect, W: number, H: number) {
  return (x: number, y: number, c: number) => img[((clamp(y, 0, H - 1) - ir.y) * ir.w + (clamp(x, 0, W - 1) - ir.x)) * 4 + c];
}

/**
 * Filter output rect `out` of a W×H image. `img` holds RGBA of the rect `ir` (must cover out + halo, clipped to the image).
 * The full-image reference is filterRect(spec, {0,0,W,H}, {0,0,W,H}, wholeImage).
 */
export function filterRect(spec: ImageFilterSpec, out: TileRect, ir: TileRect, img: Uint8Array, onProgress?: (f: number) => void): Uint8Array {
  const { width: W, height: H, op } = spec;
  const res = new Uint8Array(out.w * out.h * 4);
  const px = reader(img, ir, W, H);
  const lut = op === 'adjust' ? adjustLut(spec.brightness, spec.contrast) : null;
  let tmp: Int32Array | null = null; let k: number[] = []; let r = 0;
  if (op === 'blur') {
    r = spec.blurRadius; k = binomialKernel(r);
    // horizontal pass over every source row the vertical pass can touch (clamped), un-normalised
    const y0 = clamp(out.y - r, 0, H - 1), y1 = clamp(out.y + out.h - 1 + r, 0, H - 1);
    tmp = new Int32Array((y1 - y0 + 1) * out.w * 3);
    for (let y = y0; y <= y1; y++) for (let i = 0; i < out.w; i++) for (let c = 0; c < 3; c++) {
      let s = 0; for (let d = -r; d <= r; d++) s += k[d + r] * px(out.x + i + d, y, c);
      tmp[((y - y0) * out.w + i) * 3 + c] = s;
    }
    const shift = 4 * r, rnd = 1 << (shift - 1);
    for (let j = 0; j < out.h; j++) {
      for (let i = 0; i < out.w; i++) for (let c = 0; c < 3; c++) {
        let s = 0; for (let d = -r; d <= r; d++) s += k[d + r] * tmp[((clamp(out.y + j + d, 0, H - 1) - y0) * out.w + i) * 3 + c];
        res[(j * out.w + i) * 4 + c] = (s + rnd) >> shift;
      }
      for (let i = 0; i < out.w; i++) res[(j * out.w + i) * 4 + 3] = px(out.x + i, out.y + j, 3);
      if (onProgress && (j + 1) % 16 === 0) onProgress((j + 1) / out.h);
    }
    onProgress?.(1);
    return res;
  }
  for (let j = 0; j < out.h; j++) {
    const y = out.y + j;
    for (let i = 0; i < out.w; i++) {
      const x = out.x + i; const o = (j * out.w + i) * 4;
      res[o + 3] = px(x, y, 3);
      if (op === 'grayscale') { const g = lum(px(x, y, 0), px(x, y, 1), px(x, y, 2)); res[o] = res[o + 1] = res[o + 2] = g; }
      else if (op === 'adjust') { for (let c = 0; c < 3; c++) res[o + c] = lut![px(x, y, c)]; }
      else if (op === 'sharpen') {
        for (let c = 0; c < 3; c++) res[o + c] = clamp(5 * px(x, y, c) - px(x - 1, y, c) - px(x + 1, y, c) - px(x, y - 1, c) - px(x, y + 1, c), 0, 255);
      } else { // edge: Sobel on luminance, L1 magnitude clamped to 255
        const g = (dx: number, dy: number) => lum(px(x + dx, y + dy, 0), px(x + dx, y + dy, 1), px(x + dx, y + dy, 2));
        const gx = -g(-1, -1) + g(1, -1) - 2 * g(-1, 0) + 2 * g(1, 0) - g(-1, 1) + g(1, 1);
        const gy = -g(-1, -1) - 2 * g(0, -1) - g(1, -1) + g(-1, 1) + 2 * g(0, 1) + g(1, 1);
        const m = Math.min(255, Math.abs(gx) + Math.abs(gy));
        res[o] = res[o + 1] = res[o + 2] = m;
      }
    }
    if (onProgress && (j + 1) % 16 === 0) onProgress((j + 1) / out.h);
  }
  onProgress?.(1);
  return res;
}

/** Independent single-pixel reference (direct 2D formulation) on the FULL image; used by the verifier. */
export function filterPixel(spec: ImageFilterSpec, full: Uint8Array, x: number, y: number): [number, number, number, number] {
  const { width: W, height: H, op } = spec;
  const at = (xx: number, yy: number, c: number) => full[(clamp(yy, 0, H - 1) * W + clamp(xx, 0, W - 1)) * 4 + c];
  const a = at(x, y, 3);
  if (op === 'grayscale') { const g = lum(at(x, y, 0), at(x, y, 1), at(x, y, 2)); return [g, g, g, a]; }
  if (op === 'adjust') { const l = adjustLut(spec.brightness, spec.contrast); return [l[at(x, y, 0)], l[at(x, y, 1)], l[at(x, y, 2)], a]; }
  if (op === 'sharpen') {
    const f = (c: number) => clamp(5 * at(x, y, c) - at(x - 1, y, c) - at(x + 1, y, c) - at(x, y - 1, c) - at(x, y + 1, c), 0, 255);
    return [f(0), f(1), f(2), a];
  }
  if (op === 'edge') {
    const g = (dx: number, dy: number) => lum(at(x + dx, y + dy, 0), at(x + dx, y + dy, 1), at(x + dx, y + dy, 2));
    const sx = [[-1, 0, 1], [-2, 0, 2], [-1, 0, 1]], sy = [[-1, -2, -1], [0, 0, 0], [1, 2, 1]];
    let gx = 0, gy = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const v = g(dx, dy); gx += sx[dy + 1][dx + 1] * v; gy += sy[dy + 1][dx + 1] * v; }
    const m = Math.min(255, Math.abs(gx) + Math.abs(gy));
    return [m, m, m, a];
  }
  const r = spec.blurRadius, k = binomialKernel(r), sh = 4 * r; // 2D weights sum to 16^r = 2^(4r)
  const f = (c: number) => { let s = 0; for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) s += k[dy + r] * k[dx + r] * at(x + dx, y + dy, c); return (s + (1 << (sh - 1))) >> sh; };
  return [f(0), f(1), f(2), a];
}

/** Rect + halo clipped to the image. */
export function inputRectOf(spec: ImageFilterSpec, r: TileRect): TileRect {
  const h = haloOf(spec);
  const x0 = Math.max(0, r.x - h), y0 = Math.max(0, r.y - h);
  const x1 = Math.min(spec.width, r.x + r.w + h), y1 = Math.min(spec.height, r.y + r.h + h);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function cropRgba(full: Uint8Array, W: number, r: TileRect): Uint8Array {
  const out = new Uint8Array(r.w * r.h * 4);
  for (let j = 0; j < r.h; j++) out.set(full.subarray(((r.y + j) * W + r.x) * 4, ((r.y + j) * W + r.x + r.w) * 4), j * r.w * 4);
  return out;
}

/** Owner-side assembly: paste accepted tiles into one RGBA image. */
export function assembleImage(spec: Pick<ImageFilterSpec, 'width' | 'height'>, tiles: { rect: TileRect; result: ArrayBuffer | Uint8Array }[]): Uint8ClampedArray {
  const out = new Uint8ClampedArray(spec.width * spec.height * 4);
  for (const t of tiles) {
    const src = t.result instanceof Uint8Array ? t.result : new Uint8Array(t.result);
    for (let j = 0; j < t.rect.h; j++) out.set(src.subarray(j * t.rect.w * 4, (j + 1) * t.rect.w * 4), ((t.rect.y + j) * spec.width + t.rect.x) * 4);
  }
  return out;
}

const rectOf = (spec: ImageFilterSpec, u: WorkUnit): TileRect => {
  const r = asRect(u);
  if (!r) throw new Error('image-filter-v1 needs a rect unit');
  if (r.x + r.w > spec.width || r.y + r.h > spec.height) throw new Error('rect outside image');
  if (r.w > spec.tileSize || r.h > spec.tileSize) throw new Error('rect larger than tileSize');
  return r;
};
/** Per-output-pixel operation count (taps), the pricing basis. */
export const opsPerPixel = (s: ImageFilterSpec) => (s.op === 'blur' ? 2 * (2 * s.blurRadius + 1) : s.op === 'edge' ? 24 : s.op === 'sharpen' ? 8 : 4);

export const imageFilterKernel: WorkloadKernel<ImageFilterSpec> = {
  id: 'image-filter-v1', capability: 'image-filter-v1', upload: { kind: 'image-rgba', required: true },
  parseSpec: (x) => ImageFilterSpecSchema.parse(x),
  partition(spec) {
    const out: WorkUnit[] = [];
    for (let y = 0; y < spec.height; y += spec.tileSize) for (let x = 0; x < spec.width; x += spec.tileSize) {
      out.push(rectUnit({ x, y, w: Math.min(spec.tileSize, spec.width - x), h: Math.min(spec.tileSize, spec.height - y) }));
    }
    return out;
  },
  loadData(spec, upload) {
    if (!upload) throw new Error('image-filter-v1 needs an uploaded image');
    if (upload.byteLength !== spec.width * spec.height * 4) throw new Error('upload size does not match the image dimensions');
    return upload;
  },
  prepareInput(spec, unit, data) {
    if (!data) throw new Error('missing image data');
    const ir = inputRectOf(spec, rectOf(spec, unit));
    return { input: cropRgba(data, spec.width, ir), inputRect: ir };
  },
  inputBytes: (spec, u) => { const r = inputRectOf(spec, rectOf(spec, u)); return r.w * r.h * 4; },
  resultBytes: (spec, u) => { const r = rectOf(spec, u); return r.w * r.h * 4; },
  checkUnit: (spec, u) => { try { rectOf(spec, u); return null; } catch (e) { return (e as Error).message; } },
  execute(spec, u, input, onProgress) {
    const out = rectOf(spec, u); const ir = inputRectOf(spec, out);
    if (!input || input.byteLength !== ir.w * ir.h * 4) throw new Error('bad input length');
    return filterRect(spec, out, ir, input, onProgress).buffer as ArrayBuffer;
  },
  verify(spec, u, data, result, samples, seed) {
    const r = rectOf(spec, u);
    if (!data) return { ok: false, checked: 0, mismatches: 1, detail: 'no reference data' };
    if (result.byteLength !== r.w * r.h * 4) return { ok: false, checked: 0, mismatches: 1, detail: 'bad length' };
    const got = new Uint8Array(result); const rnd = mulberry32(seed);
    const n = Math.min(samples, r.w * r.h); let mismatches = 0;
    for (let s = 0; s < n; s++) {
      const i = Math.floor(rnd() * r.w), j = Math.floor(rnd() * r.h);
      const e = filterPixel(spec, data, r.x + i, r.y + j); const o = (j * r.w + i) * 4;
      if (e[0] !== got[o] || e[1] !== got[o + 1] || e[2] !== got[o + 2] || e[3] !== got[o + 3]) mismatches++;
    }
    return { ok: mismatches === 0, checked: n, mismatches, detail: mismatches ? `${mismatches}/${n} sampled pixels mismatched` : undefined };
  },
  ops: (spec, u) => { const r = rectOf(spec, u); return r.w * r.h * opsPerPixel(spec); },
  describe: (s) => `${s.width}×${s.height} image, ${s.op}${s.op === 'blur' ? ' r' + s.blurRadius : ''}`,
};
