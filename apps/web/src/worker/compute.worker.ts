/// <reference lib="webworker" />
import { WorkUnitSchema } from '@swarmos/shared';
import { getKernel, parseSpec, renderTile } from '@swarmos/compute';
import { MandelbrotSpecSchema } from '@swarmos/shared';
import { z } from 'zod';

/**
 * Runs ONLY audited kernels from the @swarmos/compute registry. Every message is validated:
 * spec (kernel zod schema, which enforces LIMITS), unit shape + bounds, and the exact input byte length.
 * Unknown workloads are rejected, never mapped to another kernel. No code is ever received or evaluated.
 */
const RunMsg = z.object({ type: z.literal('run'), spec: z.unknown(), unit: WorkUnitSchema, input: z.instanceof(ArrayBuffer).optional() });
const BenchMsg = z.object({ type: z.literal('bench'), minMs: z.number().min(50).max(3000) });

const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = (e: MessageEvent) => {
  const bench = BenchMsg.safeParse(e.data);
  if (bench.success) return void runBench(bench.data.minMs);
  const m = RunMsg.safeParse(e.data);
  if (!m.success) return ctx.postMessage({ type: 'error', error: 'invalid message' });
  const parsed = parseSpec(m.data.spec);
  if (!parsed.ok) return ctx.postMessage({ type: 'error', error: parsed.error });
  const spec = parsed.spec;
  const kernel = getKernel(spec.workload)!;
  const bad = kernel.checkUnit(spec, m.data.unit);
  if (bad) return ctx.postMessage({ type: 'error', error: bad });
  const want = kernel.inputBytes(spec, m.data.unit);
  const have = m.data.input?.byteLength ?? 0;
  if (have !== want) return ctx.postMessage({ type: 'error', error: `bad input length: got ${have}, expected ${want}` });
  const t0 = performance.now();
  let last = 0;
  try {
    const out = kernel.execute(spec, m.data.unit, m.data.input ? new Uint8Array(m.data.input) : null, (f) => {
      const now = performance.now();
      if (now - last > 100 || f === 1) { last = now; ctx.postMessage({ type: 'progress', fraction: f }); }
    });
    ctx.postMessage({ type: 'done', computeMs: performance.now() - t0, buffer: out }, [out]);
  } catch (err) { ctx.postMessage({ type: 'error', error: (err as Error).message.slice(0, 120) }); }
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
