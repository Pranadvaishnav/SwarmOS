import { describe, expect, it, beforeEach } from 'vitest';
import type { MandelbrotSpec } from '@swarmos/shared';
import { partition, renderTile } from '@swarmos/compute';
import { Scheduler, MAX_PREFETCH } from '../src/scheduler';
import { WorkerPool } from '../../web/src/worker/pool';

const spec: MandelbrotSpec = { workload: 'mandelbrot-v1', width: 256, height: 256, centerRe: -0.5, centerIm: 0, span: 3, maxIter: 60, palette: 'ember', tileSize: 32 }; // 64 tiles
const W = (id: string, over = {}) => ({ workerId: id, sharing: true, maxConcurrent: 2, bench: 100, ...over });
const mk = () => { const clock = { t: 1000 }; return { clock, s: new Scheduler(spec, partition(spec), () => clock.t, 5000, 24) }; };
const good = (r: any) => renderTile(spec, r).buffer as ArrayBuffer;

describe('server prefetch', () => {
  it('no prefetch unless the client declared it', () => {
    const { s } = mk(); s.upsertWorker(W('a'));
    expect(s.pump()).toHaveLength(2);
  });
  it('never exceeds maxConcurrent + min(declared, MAX_PREFETCH), even when declared higher', () => {
    const { s } = mk(); s.upsertWorker(W('a', { prefetch: 99 }));
    expect(s.pump()).toHaveLength(2 + MAX_PREFETCH);
    expect(s.pump()).toHaveLength(0);
    expect(s.activeFor('a')).toBe(4);
  });
  it('free compute slots are used before any prefetch (spread across workers first)', () => {
    const { s } = mk(); s.upsertWorker(W('a', { prefetch: 2 })); s.upsertWorker(W('b', { prefetch: 2, bench: 1 }));
    s.pump(); expect(s.activeFor('a')).toBeGreaterThanOrEqual(2); expect(s.activeFor('b')).toBeGreaterThanOrEqual(2);
  });
  it('tail: no prefetch while pending <= number of workers', () => {
    const { s } = mk();
    s.upsertWorker(W('a', { prefetch: 2, maxConcurrent: 1 }));
    s.upsertWorker(W('b', { prefetch: 2, maxConcurrent: 1 }));
    // leave exactly 2 pending: accept 62 units
    for (const t of s.tasks.values()) { if (s.count('pending') <= 2) break; t.state = 'accepted'; }
    const out = s.pump();
    expect(out).toHaveLength(2); expect(new Set(out.map((x) => x.workerId)).size).toBe(2);
  });
  it('a queued (prefetched) unit gets a longer deadline than a running one: no false timeout for queue wait', () => {
    const { s, clock } = mk(); s.upsertWorker(W('a', { prefetch: 2 }));
    const a = s.pump();
    expect(a[0].deadline).toBe(1000 + 5000); expect(a[1].deadline).toBe(1000 + 5000);
    expect(a[2].deadline).toBe(1000 + 10000); expect(a[3].deadline).toBe(1000 + 10000);
    clock.t += 6000; // running ones expire, queued ones have not
    expect(s.tick().map((r) => r.taskId).sort()).toEqual([a[0].taskId, a[1].taskId].sort());
  });
  it('revoked queued unit: stale completion rejected, nothing accepted; unit goes back to pending', () => {
    const { s } = mk(); s.upsertWorker(W('a', { prefetch: 2 }));
    const a = s.pump(); const queued = a[3];
    const rev = s.removeWorker('a');
    expect(rev.map((r) => r.assignmentId)).toContain(queued.assignmentId);
    const res = s.complete(queued.assignmentId, 'a', good(queued.rect));
    expect(res).toMatchObject({ ok: false, reason: 'stale' });
    expect(s.tasks.get(queued.taskId)!.state).toBe('pending');
  });
});

/** Fake Web Worker: records messages; the test decides when a unit "finishes". */
class FakeWorker {
  static all: FakeWorker[] = []; static created = 0;
  onmessage: ((e: { data: any }) => void) | null = null; onerror: ((e: { message: string }) => void) | null = null;
  runs: any[] = []; terminated = false;
  constructor() { FakeWorker.created++; FakeWorker.all.push(this); }
  postMessage(m: any) { this.runs.push(m); }
  terminate() { this.terminated = true; }
  finish(i = this.runs.length - 1) { this.onmessage?.({ data: { type: 'done', buffer: new ArrayBuffer(1), computeMs: 1 } }); void i; }
}
describe('client pool (persistent workers + bounded queue)', () => {
  beforeEach(() => { FakeWorker.all = []; FakeWorker.created = 0; (globalThis as any).Worker = FakeWorker; });
  const job = (n: number) => ({ spec: spec as any, unit: { kind: 'rect', x: n, y: 0, w: 1, h: 1 } as any });
  it('reuses workers (no spawn per unit); queued units start without a server round trip', async () => {
    const p = new WorkerPool(); p.max = 1;
    const r1 = p.run(job(0), () => {}, 'a1'); const r2 = p.run(job(1), () => {}, 'a2'); const r3 = p.run(job(2), () => {}, 'a3');
    expect(p.active).toBe(1); expect(p.queued).toBe(2); expect(FakeWorker.created).toBe(1);
    FakeWorker.all[0].finish(); await r1;
    expect(p.active).toBe(1); expect(p.queued).toBe(1); // a2 started immediately
    FakeWorker.all[0].finish(); await r2; FakeWorker.all[0].finish(); await r3;
    expect(FakeWorker.created).toBe(1);
    expect(FakeWorker.all[0].runs.map((m) => m.unit.x)).toEqual([0, 1, 2]);
  });
  it('cancel(queued) never computes it; cancel(running) terminates that worker and starts the next', async () => {
    const p = new WorkerPool(); p.max = 1;
    const r1 = p.run(job(0), () => {}, 'a1'); const r2 = p.run(job(1), () => {}, 'a2'); const r3 = p.run(job(2), () => {}, 'a3');
    const e2 = r2.catch((e) => e.message); const e1 = r1.catch((e) => e.message);
    expect(p.cancel('a2')).toBe(true); expect(await e2).toBe('cancelled');
    expect(p.cancel('a1')).toBe(true); expect(await e1).toBe('cancelled');
    expect(FakeWorker.all[0].terminated).toBe(true);
    expect(FakeWorker.created).toBe(2); expect(FakeWorker.all[1].runs.map((m) => m.unit.x)).toEqual([2]); // a2 never ran
    FakeWorker.all[1].finish(); await r3;
    expect(p.cancel('nope')).toBe(false);
  });
  it('bounded: overflow is rejected loudly, never silently dropped', async () => {
    const p = new WorkerPool(); p.max = 1;
    const ok = [0, 1, 2, 3, 4].map((i) => p.run(job(i), () => {}, 'u' + i)); // 1 running + 4 queued
    await expect(p.run(job(9), () => {}, 'u9')).rejects.toThrow('queue full');
    p.terminateAll(); for (const x of ok) await expect(x).rejects.toThrow('terminated');
  });
});
