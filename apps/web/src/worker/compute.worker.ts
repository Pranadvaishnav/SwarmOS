/// <reference lib="webworker" />
import { LIMITS, MandelbrotSpecSchema } from '@swarmos/shared';
import { renderTile } from '@swarmos/compute';
import { z } from 'zod';

const RectSchema = z.object({
  x: z.number().int().min(0), y: z.number().int().min(0),
  w: z.number().int().min(1).max(LIMITS.maxTile), h: z.number().int().min(1).max(LIMITS.maxTile),
});
const RenderMsg = z.object({ type: z.literal('render'), spec: MandelbrotSpecSchema, rect: RectSchema });
const BenchMsg = z.object({ type: z.literal('bench'), minMs: z.number().min(50).max(3000) });

const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = (e: MessageEvent) => {
  const bench = BenchMsg.safeParse(e.data);
  if (bench.success) return void runBench(bench.data.minMs);
  const m = RenderMsg.safeParse(e.data);
  if (!m.success) return ctx.postMessage({ type: 'error', error: 'invalid message' });
  const { spec, rect } = m.data;
  if (rect.x + rect.w > spec.width || rect.y + rect.h > spec.height) return ctx.postMessage({ type: 'error', error: 'rect outside image' });
  const t0 = performance.now();
  let last = 0;
  const counts = renderTile(spec, rect, (f) => {
    const now = performance.now();
    if (now - last > 100 || f === 1) { last = now; ctx.postMessage({ type: 'progress', fraction: f }); }
  });
  ctx.postMessage({ type: 'done', computeMs: performance.now() - t0, buffer: counts.buffer }, [counts.buffer]);
};

/** Real benchmark: render a fixed tile repeatedly, sum actual iterations performed. */
function runBench(minMs: number) {
  const spec = MandelbrotSpecSchema.parse({
    workload: 'mandelbrot-v1', width: 256, height: 256, centerRe: -0.743643887, centerIm: 0.131825904,
    span: 0.01, maxIter: 400, palette: 'ember', tileSize: 64,
  });
  const rect = { x: 0, y: 0, w: 64, h: 64 };
  let iters = 0; const t0 = performance.now(); let elapsed = 0;
  do {
    const c = renderTile(spec, rect);
    for (let i = 0; i < c.length; i++) iters += c[i];
    elapsed = performance.now() - t0;
  } while (elapsed < minMs);
  ctx.postMessage({ type: 'bench', itersPerMs: iters / elapsed });
}
