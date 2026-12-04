/** Binds scheduler + planner + rooms to Socket.IO emits. */
import type { Server } from 'socket.io';
import { EV, LIMITS } from '@swarmos/shared';
import type { JobPlan, TaskAssigned, TileResult } from '@swarmos/shared';
import { partition } from '@swarmos/compute';
import { Scheduler, type Assignment, type Revoked, type CompleteResult } from './scheduler';
import type { Room, RoomManager, WorkerRec, JobRun } from './rooms';
import type { Planner } from './planner';
import { onTilesAccepted } from './hooks';

export class Orchestrator {
  constructor(private io: Server, private rooms: RoomManager, private planner: Planner) {}

  private toOwner(room: Room, ev: string, ...args: unknown[]) { this.io.to(room.id + ':owner').emit(ev, ...args); }
  private toAll(room: Room, ev: string, ...args: unknown[]) { this.io.to(room.id).emit(ev, ...args); }
  log(room: Room, kind: Parameters<RoomManager['log']>[1], text: string) {
    this.toAll(room, EV.agentLog, this.rooms.log(room, kind, text));
  }
  private pushWorker(room: Room, w: WorkerRec) {
    if (room.job?.sched) w.pub.activeTasks = room.job.sched.activeFor(w.pub.workerId);
    this.toAll(room, EV.workerUpdated, w.pub);
  }
  private pushJob(room: Room) { if (room.job) this.toAll(room, EV.jobUpdated, room.job.pub); }

  /** Sync a worker's scheduler entry from its public record, then dispatch any work. */
  syncWorker(room: Room, w: WorkerRec) {
    const sched = room.job?.sched;
    if (sched) {
      const revoked = sched.upsertWorker({
        workerId: w.pub.workerId, sharing: w.pub.sharing,
        maxConcurrent: w.pub.capabilities.maxConcurrent, bench: w.pub.capabilities.benchItersPerMs,
      });
      this.announceRevoked(room, revoked);
    }
    this.pushWorker(room, w);
    this.pump(room);
  }

  workerLeft(room: Room, w: WorkerRec) {
    const sched = room.job?.sched;
    const revoked = sched ? sched.removeWorker(w.pub.workerId) : [];
    this.rooms.dropWorker(room, w.pub.workerId);
    this.toAll(room, EV.workerLeft, { workerId: w.pub.workerId });
    this.log(room, 'warn', `worker ${w.pub.label} disconnected`);
    this.announceRevoked(room, revoked);
    this.pump(room);
  }

  private announceRevoked(room: Room, revoked: Revoked[]) {
    for (const r of revoked) {
      const w = room.workers.get(r.workerId);
      this.log(room, 'warn', `tile ${r.taskId} returned to queue (${r.reason}) from ${w?.pub.label ?? r.workerId}`);
      if (w?.socketId) this.io.to(w.socketId).emit(EV.taskReassigned, { jobId: room.job!.pub.jobId, taskId: r.taskId, assignmentId: r.assignmentId, reason: r.reason });
      this.toOwner(room, EV.taskReassigned, { jobId: room.job!.pub.jobId, taskId: r.taskId, fromWorkerId: r.workerId, reason: r.reason });
      if (w) this.pushWorker(room, w);
    }
  }

  tick(room: Room) {
    const sched = room.job?.sched;
    if (!sched || room.job!.pub.state !== 'running') return;
    const revoked = sched.tick();
    if (revoked.length) { this.announceRevoked(room, revoked); this.pump(room); }
  }

  pump(room: Room) {
    const job = room.job;
    if (!job?.sched || job.pub.state !== 'running') return;
    const assigns = job.sched.pump();
    const byWorker = new Map<string, Assignment[]>();
    for (const a of assigns) {
      const w = room.workers.get(a.workerId);
      if (!w?.socketId) continue;
      const msg: TaskAssigned = {
        jobId: job.pub.jobId, taskId: a.taskId, assignmentId: a.assignmentId, spec: job.pub.plan!.spec,
        rect: a.rect, deadline: a.deadline, ownerAgent: this.rooms.state(room).orchestrator,
      };
      this.io.to(w.socketId).emit(EV.taskAssigned, msg);
      byWorker.set(a.workerId, [...(byWorker.get(a.workerId) ?? []), a]);
    }
    for (const [wid, list] of byWorker) {
      const w = room.workers.get(wid)!;
      this.log(room, 'assign', `assigned ${list.length} tile(s) to ${w.pub.label} (${list.map((a) => a.taskId).join(', ')})`);
      this.pushWorker(room, w);
    }
    const pending = job.sched.count('pending');
    if (pending > 0 && ![...room.workers.values()].some((w) => w.pub.sharing)) {
      if (!(job as JobRun & { warnedIdle?: boolean }).warnedIdle) {
        (job as JobRun & { warnedIdle?: boolean }).warnedIdle = true;
        this.log(room, 'think', `${pending} tile(s) waiting: no worker is sharing compute yet`);
      }
    }
  }

  async createJob(room: Room, prompt: string, budget: number): Promise<{ ok: true } | { ok: false; error: string }> {
    const cur = room.job?.pub.state;
    if (cur === 'planning' || cur === 'running') return { ok: false, error: 'a job is already active' };
    const jobId = 'job-' + Date.now().toString(36);
    const run: JobRun = {
      pub: { jobId, state: 'planning', prompt, plan: null, totalTiles: 0, acceptedTiles: 0, spent: '0', createdAt: Date.now() },
      sched: null, tiles: new Map(), perWorker: {},
    };
    room.job = run;
    this.toAll(room, EV.jobUpdated, run.pub);
    this.log(room, 'think', `planning job: "${prompt}" (budget ${budget})`);
    let plan: JobPlan;
    try {
      plan = await this.planner.plan({ prompt, budget, workers: [...room.workers.values()].map((w) => w.pub) });
    } catch (e) {
      run.pub.state = 'failed'; this.pushJob(room);
      this.log(room, 'warn', `planning failed: ${(e as Error).message}`);
      return { ok: false, error: 'planning failed' };
    }
    const rects = partition(plan.spec);
    if (rects.length > LIMITS.maxTilesPerJob) {
      run.pub.state = 'failed'; this.pushJob(room);
      return { ok: false, error: 'too many tiles' };
    }
    run.sched = new Scheduler(plan.spec, rects);
    run.pub.plan = plan; run.pub.totalTiles = rects.length; run.pub.state = 'running'; run.pub.startedAt = Date.now();
    this.log(room, 'plan', `${plan.planner} planner: ${plan.summary} -> ${rects.length} tiles`);
    this.toAll(room, EV.jobPlanned, plan);
    this.pushJob(room);
    for (const w of room.workers.values()) {
      run.sched.upsertWorker({
        workerId: w.pub.workerId, sharing: w.pub.sharing,
        maxConcurrent: w.pub.capabilities.maxConcurrent, bench: w.pub.capabilities.benchItersPerMs,
      });
    }
    this.pump(room);
    return { ok: true };
  }

  cancelJob(room: Room) {
    const job = room.job;
    if (!job || (job.pub.state !== 'running' && job.pub.state !== 'planning')) return;
    job.sched?.cancel();
    job.pub.state = 'cancelled'; job.pub.finishedAt = Date.now();
    this.pushJob(room); this.log(room, 'warn', 'job cancelled by owner');
    for (const w of room.workers.values()) this.pushWorker(room, w);
  }

  handleCompletion(room: Room, w: WorkerRec, assignmentId: string, computeMs: number, buf: ArrayBuffer) {
    const job = room.job;
    if (!job?.sched) return this.rejectCompletion(room, w, assignmentId, { ok: false, reason: 'unknown_assignment' });
    const res = job.sched.complete(assignmentId, w.pub.workerId, buf);
    if (!res.ok) return this.rejectCompletion(room, w, assignmentId, res);
    const { task } = res;
    job.tiles.set(task.taskId, { taskId: task.taskId, rect: task.rect, workerId: w.pub.workerId, iterations: buf });
    job.pub.acceptedTiles = job.sched.count('accepted');
    w.pub.tilesCompleted++;
    const pw = (job.perWorker[w.pub.workerId] ??= { tiles: 0, computeMs: 0 });
    pw.tiles++; pw.computeMs += computeMs;
    this.log(room, 'verify', `verified tile ${task.taskId} from ${w.pub.label} (24-sample spot-check passed, ${computeMs.toFixed(0)} ms)`);
    const tile: TileResult = { jobId: job.pub.jobId, taskId: task.taskId, workerId: w.pub.workerId, rect: task.rect, iterations: buf };
    this.toOwner(room, EV.tileAccepted, tile);
    onTilesAccepted(job.pub, w.pub, [{ taskId: task.taskId, rect: task.rect }]);
    if (job.sched.done) {
      job.pub.state = 'completed'; job.pub.finishedAt = Date.now();
      job.pub.metrics = {
        wallMs: job.pub.finishedAt - (job.pub.startedAt ?? job.pub.createdAt),
        computeMsTotal: Object.values(job.perWorker).reduce((s, x) => s + x.computeMs, 0),
        perWorker: job.perWorker,
      };
      this.pushJob(room);
      this.toAll(room, EV.jobCompleted, job.pub);
      this.log(room, 'done', `job complete: ${job.pub.totalTiles} tiles in ${(job.pub.metrics.wallMs / 1000).toFixed(1)} s`);
    } else this.pushJob(room);
    this.pushWorker(room, w);
    this.pump(room);
  }

  private rejectCompletion(room: Room, w: WorkerRec, assignmentId: string, res: Extract<CompleteResult, { ok: false }>) {
    if (w.socketId) this.io.to(w.socketId).emit(EV.taskRejected, { assignmentId, taskId: res.taskId, reason: res.reason, detail: res.detail });
    this.log(room, 'warn', `rejected ${res.taskId ?? 'unknown'} from ${w.pub.label}: ${res.reason}${res.detail ? ' (' + res.detail + ')' : ''}`);
    this.pushWorker(room, w);
    this.pump(room);
  }

  /** Replay accepted tiles to a (re)joining owner socket. */
  replayTiles(room: Room, socketId: string) {
    const job = room.job;
    if (!job) return;
    if (job.pub.plan) this.io.to(socketId).emit(EV.jobPlanned, job.pub.plan);
    for (const t of job.tiles.values()) {
      const tr: TileResult = { jobId: job.pub.jobId, taskId: t.taskId, workerId: t.workerId, rect: t.rect, iterations: t.iterations };
      this.io.to(socketId).emit(EV.tileAccepted, tr);
    }
  }
}
