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

/** Units the client holds beyond `max` running ones (the server prefetches at most 2). Overflow is refused LOUDLY, never dropped silently. */
export const CLIENT_QUEUE_EXTRA = 4;
export const PREFETCH_DECLARED = 2;

interface Item { id: string; job: TileJob; onProgress: (f: number) => void; resolve: (d: TileDone) => void; reject: (e: Error) => void }

/**
 * Persistent pool: Web Workers are created once and reused (no spawn per unit). At most `max` units compute at once; further
 * assigned units wait in a bounded FIFO queue and start the moment a worker frees up, with no server round trip in between.
 * cancel(id) removes a queued unit (never computed) or terminates the running one (server revoked it).
 * terminateAll() rejects everything with 'terminated'.
 */
export class WorkerPool {
  private idle: Worker[] = [];
  private running = new Map<string, { w: Worker; item: Item }>();
  private queue: Item[] = [];
  max = 1;
  get active() { return this.running.size; }
  get queued() { return this.queue.length; }

  run(job: TileJob, onProgress: (f: number) => void, id = Math.random().toString(36)): Promise<TileDone> {
    if (this.running.size + this.queue.length >= this.max + CLIENT_QUEUE_EXTRA) return Promise.reject(new Error('queue full'));
    return new Promise((resolve, reject) => { this.queue.push({ id, job, onProgress, resolve, reject }); this.drain(); });
  }

  private drain() {
    while (this.queue.length && this.running.size < Math.max(1, this.max)) {
      const item = this.queue.shift()!;
      const w = this.idle.pop() ?? spawn();
      this.running.set(item.id, { w, item });
      const done = (ok: boolean, v: TileDone | Error) => {
        this.running.delete(item.id); w.onmessage = null; w.onerror = null;
        if (ok) { this.idle.push(w); item.resolve(v as TileDone); } else { w.terminate(); item.reject(v as Error); }
        this.drain();
      };
      w.onmessage = (e) => {
        const d = e.data;
        if (d.type === 'progress') item.onProgress(d.fraction);
        else if (d.type === 'done') done(true, { buffer: d.buffer, computeMs: d.computeMs });
        else if (d.type === 'error') done(false, new Error(d.error));
      };
      w.onerror = (e) => done(false, new Error(e.message));
      const { job } = item;
      w.postMessage({ type: 'run', spec: job.spec, unit: job.unit, input: job.input }, job.input ? [job.input] : []);
    }
  }

  /** The server revoked this assignment: drop it if queued, kill the worker if running. Returns whether it was known. */
  cancel(id: string): boolean {
    const qi = this.queue.findIndex((x) => x.id === id);
    if (qi >= 0) { const [it] = this.queue.splice(qi, 1); it.reject(new Error('cancelled')); return true; }
    const r = this.running.get(id);
    if (!r) return false;
    this.running.delete(id); r.w.onmessage = null; r.w.onerror = null; r.w.terminate(); r.item.reject(new Error('cancelled'));
    this.drain();
    return true;
  }

  terminateAll() {
    for (const it of this.queue.splice(0)) it.reject(new Error('terminated'));
    for (const [id, r] of [...this.running]) { this.running.delete(id); r.w.onmessage = null; r.w.onerror = null; r.w.terminate(); r.item.reject(new Error('terminated')); }
    for (const w of this.idle.splice(0)) w.terminate();
  }
}
