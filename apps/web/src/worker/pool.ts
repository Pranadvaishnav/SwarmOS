import type { WorkloadSpec, WorkUnit } from '@swarmos/shared';

/** One unit for a kernel: spec + unit + the exact binary input the server sent (if any). The worker re-validates everything. */
export interface TileJob { spec: WorkloadSpec; unit: WorkUnit; input?: ArrayBuffer }
export interface TileDone { buffer: ArrayBuffer; computeMs: number }

const spawn = () => new Worker(new URL('./compute.worker.ts', import.meta.url), { type: 'module' });

export async function runBenchmark(minMs = 400): Promise<number> {
  const w = spawn();
  try {
    return await new Promise<number>((resolve, reject) => {
      w.onmessage = (e) => (e.data.type === 'bench' ? resolve(e.data.itersPerMs) : undefined);
      w.onerror = (e) => reject(new Error(e.message));
      w.postMessage({ type: 'bench', minMs });
    });
  } finally { w.terminate(); }
}

/** Runs at most `max` tiles concurrently, each in its own Web Worker. terminateAll() kills them immediately. */
export class WorkerPool {
  private live = new Set<Worker>();
  private cancelled = new Set<() => void>();
  max = 1;
  get active() { return this.live.size; }

  run(job: TileJob, onProgress: (f: number) => void): Promise<TileDone> {
    if (this.live.size >= this.max) return Promise.reject(new Error('pool full'));
    const w = spawn();
    this.live.add(w);
    return new Promise((resolve, reject) => {
      const cleanup = () => { this.live.delete(w); this.cancelled.delete(abort); w.terminate(); };
      const abort = () => { cleanup(); reject(new Error('terminated')); };
      this.cancelled.add(abort);
      w.onmessage = (e) => {
        const d = e.data;
        if (d.type === 'progress') onProgress(d.fraction);
        else if (d.type === 'done') { cleanup(); resolve({ buffer: d.buffer, computeMs: d.computeMs }); }
        else if (d.type === 'error') { cleanup(); reject(new Error(d.error)); }
      };
      w.onerror = (e) => { cleanup(); reject(new Error(e.message)); };
      w.postMessage({ type: 'run', spec: job.spec, unit: job.unit, input: job.input }, job.input ? [job.input] : []);
    });
  }

  terminateAll() { for (const a of [...this.cancelled]) a(); }
}
