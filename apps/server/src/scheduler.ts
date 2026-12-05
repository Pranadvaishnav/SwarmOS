/**
 * Pure task scheduler (no I/O, injectable clock). Server is authoritative:
 * pending -> assigned -> accepted. Assignment ids are single-use.
 */
import { randomBytes, randomInt } from 'node:crypto';
import type { TileRect, TaskState, WorkloadSpec, WorkUnit } from '@swarmos/shared';
import { LIMITS } from '@swarmos/shared';
import { asRect, kernelOf, toUnit } from '@swarmos/compute';

export const SPOT_CHECK_SAMPLES = 24;

/** recruited (default true) + maxShare (default unlimited): plan-derived gating; tiles assigned or accepted count toward the share. */
/** Server-side ceiling on units queued beyond maxConcurrent for one worker (the client must also declare it). */
export const MAX_PREFETCH = 2;
export interface SchedWorker { workerId: string; sharing: boolean; maxConcurrent: number; /** extra units queued client-side (already clamped by the caller) */ prefetch?: number; bench: number; recruited?: boolean; maxShare?: number }
export interface Task {
  taskId: string; unit: WorkUnit; /** convenience copy of unit when it is a rect (V2 field) */ rect?: TileRect; state: TaskState;
  assignmentId?: string; workerId?: string; deadline?: number;
  rejections: number; failedWorkers: Set<string>;
}
export interface Assignment { taskId: string; assignmentId: string; workerId: string; unit: WorkUnit; rect?: TileRect; deadline: number }
export interface Revoked { taskId: string; assignmentId: string; workerId: string; reason: 'timeout' | 'worker_left' | 'stopped_sharing' }

export type RejectReason = 'unknown_assignment' | 'duplicate' | 'stale' | 'wrong_worker' | 'bad_length' | 'spot_check_failed';
export type CompleteResult =
  | { ok: true; task: Task; result: ArrayBuffer; workerId: string }
  | { ok: false; reason: RejectReason; detail?: string; taskId?: string; workerId?: string };

interface AssignRec { taskId: string; workerId: string; status: 'active' | 'used' | 'revoked' }

export class Scheduler {
  readonly tasks = new Map<string, Task>();
  private workers = new Map<string, SchedWorker>();
  private assignments = new Map<string, AssignRec>();
  constructor(
    private spec: WorkloadSpec,
    units: (WorkUnit | TileRect)[],
    private now: () => number = Date.now,
    private timeoutMs: number = LIMITS.assignmentTimeoutMs,
    private samples: number = SPOT_CHECK_SAMPLES,
    /** Reference dataset the verifier recomputes from (image RGBA / matrix pair); null for seeded kernels. */
    private data: Uint8Array | null = null,
  ) {
    this.kernel = kernelOf(spec); // unknown workload throws: never mapped to another kernel
    units.map(toUnit).forEach((unit, i) => {
      const taskId = `t${i}`;
      const rect = asRect(unit) ?? undefined;
      this.tasks.set(taskId, { taskId, unit, rect, state: 'pending', rejections: 0, failedWorkers: new Set() });
    });
  }
  private kernel;

  get total() { return this.tasks.size; }
  count(state: TaskState) { let n = 0; for (const t of this.tasks.values()) if (t.state === state) n++; return n; }
  get done() { return this.count('accepted') === this.tasks.size; }
  activeFor(workerId: string) {
    let n = 0; for (const t of this.tasks.values()) if (t.state === 'assigned' && t.workerId === workerId) n++; return n;
  }

  /** Register or update a worker. Does not assign; call pump(). */
  upsertWorker(w: SchedWorker): Revoked[] {
    const prev = this.workers.get(w.workerId);
    this.workers.set(w.workerId, { ...w, maxConcurrent: Math.min(w.maxConcurrent, LIMITS.maxConcurrentTilesPerWorker), prefetch: Math.max(0, Math.min(w.prefetch ?? 0, MAX_PREFETCH)) });
    return prev?.sharing && !w.sharing ? this.revokeWorker(w.workerId, 'stopped_sharing') : [];
  }
  removeWorker(workerId: string): Revoked[] {
    this.workers.delete(workerId);
    return this.revokeWorker(workerId, 'worker_left');
  }

  private revokeWorker(workerId: string, reason: Revoked['reason']): Revoked[] {
    const out: Revoked[] = [];
    for (const t of this.tasks.values()) {
      if (t.state === 'assigned' && t.workerId === workerId) out.push(this.revoke(t, reason));
    }
    return out;
  }
  private revoke(t: Task, reason: Revoked['reason']): Revoked {
    const r: Revoked = { taskId: t.taskId, assignmentId: t.assignmentId!, workerId: t.workerId!, reason };
    this.assignments.get(r.assignmentId)!.status = 'revoked';
    t.state = 'pending'; t.assignmentId = undefined; t.workerId = undefined; t.deadline = undefined;
    return r;
  }

  /** Expire assignments past their deadline. */
  tick(): Revoked[] {
    const now = this.now();
    const out: Revoked[] = [];
    for (const t of this.tasks.values()) if (t.state === 'assigned' && t.deadline! <= now) out.push(this.revoke(t, 'timeout'));
    return out;
  }

  /** Assign pending tiles to sharing workers with free slots, favouring faster/less-loaded workers. */
  pump(): Assignment[] {
    const load = new Map<string, number>();
    for (const w of this.workers.values()) load.set(w.workerId, this.activeFor(w.workerId));
    const taken = new Map<string, number>();
    for (const t of this.tasks.values()) if (t.workerId && (t.state === 'assigned' || t.state === 'accepted')) taken.set(t.workerId, (taken.get(t.workerId) ?? 0) + 1);
    const out: Assignment[] = [];
    let pendingLeft = this.count('pending');
    const nSharing = [...this.workers.values()].filter((w) => w.sharing && w.recruited !== false).length;
    for (const t of this.tasks.values()) {
      if (t.state !== 'pending') continue;
      // Pass 1: a worker with a free compute slot. Pass 2 (prefetch): queue one behind a busy worker, only while more units
      // are pending than there are workers, so a slow worker cannot hoard the tail while others sit idle.
      const pick = (extra: boolean) => {
        let best: SchedWorker | null = null; let bestScore = -1;
        for (const w of this.workers.values()) {
          const l = load.get(w.workerId)!;
          const cap = w.maxConcurrent + (extra ? w.prefetch ?? 0 : 0);
          if (!w.sharing || l >= cap || t.failedWorkers.has(w.workerId)) continue;
          if (w.recruited === false || (taken.get(w.workerId) ?? 0) >= (w.maxShare ?? Infinity)) continue;
          const score = Math.max(w.bench, 1) / (l + 1);
          if (score > bestScore) { best = w; bestScore = score; }
        }
        return best;
      };
      const best = pick(false) ?? (pendingLeft > nSharing ? pick(true) : null);
      if (!best) continue;
      pendingLeft--;
      const assignmentId = randomBytes(16).toString('hex');
      // A prefetched unit waits behind running ones: its deadline grows by one timeout per full round of queue ahead of it.
      const slot = load.get(best.workerId)!;
      const rounds = slot >= best.maxConcurrent ? Math.floor(slot / best.maxConcurrent) : 0;
      t.state = 'assigned'; t.assignmentId = assignmentId; t.workerId = best.workerId; t.deadline = this.now() + this.timeoutMs * (1 + rounds);
      this.assignments.set(assignmentId, { taskId: t.taskId, workerId: best.workerId, status: 'active' });
      load.set(best.workerId, slot + 1);
      taken.set(best.workerId, (taken.get(best.workerId) ?? 0) + 1);
      out.push({ taskId: t.taskId, assignmentId, workerId: best.workerId, unit: t.unit, rect: t.rect, deadline: t.deadline });
    }
    return out;
  }

  /** Validate a completion. The assignment id is consumed once it passes identity checks. */
  complete(assignmentId: string, workerId: string, buf: ArrayBuffer): CompleteResult {
    const rec = this.assignments.get(assignmentId);
    if (!rec) return { ok: false, reason: 'unknown_assignment' };
    if (rec.workerId !== workerId) return { ok: false, reason: 'wrong_worker' };
    if (rec.status === 'used') return { ok: false, reason: 'duplicate', taskId: rec.taskId, workerId };
    if (rec.status === 'revoked') return { ok: false, reason: 'stale', taskId: rec.taskId, workerId };
    const task = this.tasks.get(rec.taskId)!;
    if (task.deadline! < this.now()) { this.revoke(task, 'timeout'); return { ok: false, reason: 'stale', taskId: task.taskId, workerId, detail: 'deadline passed' }; }
    rec.status = 'used';
    const fail = (reason: RejectReason, detail: string): CompleteResult => {
      task.rejections++; task.failedWorkers.add(workerId);
      task.state = 'pending'; task.assignmentId = undefined; task.workerId = undefined; task.deadline = undefined;
      return { ok: false, reason, detail, taskId: task.taskId, workerId };
    };
    const expected = this.kernel.resultBytes(this.spec, task.unit);
    if (buf.byteLength !== expected) return fail('bad_length', `got ${buf.byteLength} bytes, expected ${expected}`);
    let sc;
    try { sc = this.kernel.verify(this.spec, task.unit, this.data, buf, this.samples, randomInt(1, 2 ** 31)); }
    catch (e) { return fail('spot_check_failed', `verification error: ${(e as Error).message.slice(0, 80)}`); }
    if (!sc.ok) return fail('spot_check_failed', sc.detail ?? `${sc.mismatches}/${sc.checked} samples mismatched`);
    task.state = 'accepted';
    return { ok: true, task, result: buf, workerId };
  }

  cancel(): Revoked[] {
    const out: Revoked[] = [];
    for (const t of this.tasks.values()) if (t.state === 'assigned') out.push(this.revoke(t, 'worker_left'));
    this.workers.clear();
    return out;
  }
}
