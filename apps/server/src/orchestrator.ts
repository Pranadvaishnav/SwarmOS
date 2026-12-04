/** Binds scheduler + planner + rooms to Socket.IO emits. */
import type { Server } from 'socket.io';
import { EV, LIMITS, MandelbrotSpecSchema, workerProofMessage } from '@swarmos/shared';
import type { JobPlan, PaymentEvent, TaskAssigned, TileResult, WorkerPublic } from '@swarmos/shared';
import { partition } from '@swarmos/compute';
import { failedIdentity } from '@swarmos/ens';
import type { IdentityService } from './identity';
import type { SettlementService } from './settlement';
import { costOf, formatUnits, parsePrice, toBaseUnits, worstCaseCost } from './pricing';
import { Scheduler, type Assignment, type Revoked, type CompleteResult } from './scheduler';
import type { Room, RoomManager, WorkerRec, JobRun } from './rooms';
import type { Planner } from './planner';
import { verifyKeyProof } from '@swarmos/tachi';
import { JobLimiter, IssueLimiter, type JobLimitOpts } from './jobLimits';
import { safeErr } from './errors';

export interface OrchestratorOpts { replanDebounceMs?: number; maxReplans?: number; now?: () => number; limits?: JobLimitOpts; issueLimits?: { perRoomMax?: number; globalMax?: number }; maxBudget?: number; issueResolveRetryMs?: number }
const REPLAN_MIN_REMAINING = 0.2;

export class Orchestrator {
  constructor(
    private io: Server, private rooms: RoomManager, private planner: Planner,
    private identity?: IdentityService, private settlement?: SettlementService, private opts: OrchestratorOpts = {},
  ) { this.limiter = new JobLimiter(opts.limits); this.issuer = new IssueLimiter(opts.issueLimits); }
  /** True while the room must not be garbage-collected (job active, creating, or settlement in flight). */
  isBusy(room: Room) {
    const st = room.job?.pub.state;
    return this.creating.has(room.id) || this.settling.has(room.id) || st === 'planning' || st === 'running' || st === 'settling';
  }
  forgetRoom(room: Room) { this.issuer.forget(room.id); if (room.job?.replanTimer) clearTimeout(room.job.replanTimer); }
  private limiter: JobLimiter;
  private issuer: IssueLimiter;
  private settling = new Set<string>();
  /** Rooms with a job:create in flight (set synchronously, before any await). */
  private creating = new Set<string>();
  private now() { return (this.opts.now ?? Date.now)(); }

  /** Max per-job budget for the public demo (whole tSWARM). Deterministic; the LLM cannot raise it. */
  private get maxBudget() {
    const pub = process.env.NODE_ENV === 'production' || !!process.env.RAILWAY_ENVIRONMENT; // public deploy default: 5
    return Math.min(this.opts.maxBudget ?? Number(process.env.DEMO_MAX_BUDGET ?? (pub ? 5 : LIMITS.maxBudgetUnits)), LIMITS.maxBudgetUnits);
  }

  /** ENS-gated eligibility. Without ENS configured (local dev) every sharing worker is eligible but cannot be paid. */
  eligible(w: WorkerPublic, maxPrice?: bigint): boolean {
    if (!this.identity?.enabled) return true;
    if (!w.identity?.eligible) return false;
    if (maxPrice !== undefined) {
      const p = parsePrice(w.identity.price);
      if (p === null || p > maxPrice) return false;
    }
    return true;
  }
  private schedView(room: Room, w: WorkerRec) {
    const maxPrice = (room.job as (JobRun & { maxPrice?: bigint }) | null)?.maxPrice;
    const job = room.job;
    const id = w.pub.workerId;
    const sharing = w.pub.sharing && this.eligible(w.pub, maxPrice);
    let maxShare: number | undefined;
    const wt = job?.weights.get(id);
    if (job && wt !== undefined && job.pub.totalTiles > 0) {
      // Weights are renormalised over recruited workers that are present now, so survivors can absorb a leaver's share.
      let sum = 0;
      for (const [wid, x] of job.weights) { const o = room.workers.get(wid); if (o && job.recruited.has(wid) && o.pub.sharing && this.eligible(o.pub, maxPrice)) sum += x; }
      const share = sum > 0 ? wt / sum : 1;
      maxShare = Math.ceil(share * job.pub.totalTiles * 1.5) + w.pub.capabilities.maxConcurrent;
    }
    return {
      workerId: id, sharing, recruited: job ? job.recruited.has(id) : true, maxShare,
      maxConcurrent: w.pub.capabilities.maxConcurrent, bench: w.pub.capabilities.benchItersPerMs,
    };
  }
  private maxPriceOf(room: Room) { return (room.job as (JobRun & { maxPrice?: bigint }) | null)?.maxPrice; }
  private eligibleNow(room: Room) {
    const mp = this.maxPriceOf(room);
    return [...room.workers.values()].filter((w) => w.pub.sharing && this.eligible(w.pub, mp));
  }
  private refreshSched(room: Room) {
    const sched = room.job?.sched;
    if (!sched) return;
    for (const w of room.workers.values()) this.announceRevoked(room, sched.upsertWorker(this.schedView(room, w)));
  }
  /** Safety net: if no recruited worker is present and eligible, recruit every eligible worker (deterministic). */
  private ensureRecruited(room: Room) {
    const job = room.job;
    if (!job || job.pub.state !== 'running') return;
    const el = this.eligibleNow(room);
    if (el.length === 0 || el.some((w) => job.recruited.has(w.pub.workerId))) return;
    const total = el.reduce((s, w) => s + Math.max(w.pub.capabilities.benchItersPerMs, 1), 0);
    for (const w of el) { job.recruited.add(w.pub.workerId); job.weights.set(w.pub.workerId, Math.max(w.pub.capabilities.benchItersPerMs, 1) / total); job.known.add(w.pub.workerId); }
    this.log(room, 'plan', `[deterministic safety net] no recruited worker available; recruited all ${el.length} eligible worker(s): ${el.map((w) => w.pub.identity?.ensName ?? w.pub.label).join(', ')}`);
  }
  private applyAllocations(room: Room, job: JobRun, plan: JobPlan) {
    const el = new Map(this.eligibleNow(room).map((w) => [w.pub.workerId, w]));
    job.recruited = new Set(); job.weights = new Map();
    for (const a of plan.allocations) if (el.has(a.workerId) && Number.isFinite(a.weight) && a.weight > 0) { job.recruited.add(a.workerId); job.weights.set(a.workerId, a.weight); }
    job.known = new Set(el.keys());
  }
  private logAllocations(room: Room, plan: JobPlan) {
    const tag = plan.planner === 'llm' ? `llm${plan.model ? ' ' + plan.model : ''}` : 'deterministic rule';
    this.log(room, 'plan', `strategy ${plan.strategy} [${tag}]`);
    for (const a of plan.allocations) {
      const w = room.workers.get(a.workerId);
      const price = w?.pub.identity?.price ? formatUnits(parsePrice(w.pub.identity.price) ?? 0n) : 'n/a';
      const bench = w ? Math.round(w.pub.capabilities.benchItersPerMs) : 0;
      this.log(room, 'plan', `recruited ${a.ensName} (${bench} iters/ms, ${price} tSWARM/GI, ${(a.weight * 100).toFixed(0)}%) [${plan.planner}]: ${a.rationale.slice(0, 120)}`);
    }
  }

  /** Replan only on meaningful change; debounced and capped. Never changes spec, budget or recipients. */
  private maybeReplan(room: Room, reason: string) {
    const job = room.job;
    if (!job || job.pub.state !== 'running') return;
    if (job.replans >= (this.opts.maxReplans ?? 3)) return;
    const wait = job.lastReplanAt + (this.opts.replanDebounceMs ?? 8000) - this.now();
    if (wait > 0) {
      if (!job.replanTimer) {
        job.replanTimer = setTimeout(() => { job.replanTimer = undefined; this.maybeReplan(room, reason + ' (debounced)'); }, wait);
        job.replanTimer.unref?.();
      }
      return;
    }
    void this.doReplan(room, job, reason);
  }
  async doReplan(room: Room, job: JobRun, reason: string) {
    if (job.replanning || room.job !== job || job.pub.state !== 'running' || !job.pub.plan) return;
    job.replanning = true; job.replans++; job.lastReplanAt = this.now();
    try {
      const el = this.eligibleNow(room).map((w) => w.pub);
      const remaining = job.pub.totalTiles - job.pub.acceptedTiles;
      this.log(room, 'think', `replanning (${job.replans}/${this.opts.maxReplans ?? 3}): ${reason}; ${remaining}/${job.pub.totalTiles} tiles left`);
      const input = { prompt: job.pub.prompt, budget: Number(formatUnits(job.budget - job.spent, 6)), workers: el, remainingTiles: remaining, totalTiles: job.pub.totalTiles };
      const np = this.planner.replan ? await this.planner.replan(input, reason) : await this.planner.plan(input);
      if (room.job !== job || job.pub.state !== 'running') return;
      // Only recruitment (allocations/strategy/summary) may change; spec and budget are pinned.
      const plan: JobPlan = { ...job.pub.plan, allocations: np.allocations, strategy: np.strategy, summary: np.summary, planner: np.planner, model: np.model };
      job.pub.plan = plan;
      this.applyAllocations(room, job, plan);
      if (job.recruited.size === 0) this.ensureRecruited(room);
      this.logAllocations(room, plan);
    } catch (e) {
      this.log(room, 'warn', `replan failed: ${safeErr(e)}; keeping current recruitment`);
      this.ensureRecruited(room);
    } finally { job.replanning = false; }
    this.refreshSched(room);
    this.pushJob(room);
    this.pump(room);
  }

  /**
   * Entry point for worker:register (DECISIONS #12). The proof is checked against the nonce bound to this socket session
   * (not consumed: the client re-registers when concurrency changes). Identity is established ONCE per session;
   * later registers only update label/capabilities and never re-issue, re-resolve or downgrade identity.
   */
  async registerIdentity(room: Room, w: WorkerRec, data: { ensName?: string; payoutAddress?: string; proof?: { pubKey: string; sig: string } }) {
    if (!this.identity?.enabled || w.identityEstablished) return;
    const proofOk = !!(w.nonce && data.proof && data.payoutAddress &&
      verifyKeyProof(workerProofMessage(room.id, w.nonce, data.payoutAddress), data.proof, data.payoutAddress));
    if (proofOk) w.identityEstablished = true;
    await this.establishIdentity(room, w, { ensName: data.ensName, payoutAddress: data.payoutAddress as `0x${string}` | undefined, proofOk });
  }

  /** Resolve (or issue, then resolve) a worker's ENS identity. Never blocks the socket handler. */
  async establishIdentity(room: Room, w: WorkerRec, claim: { ensName?: string; payoutAddress?: `0x${string}`; proofOk?: boolean }) {
    const ids = this.identity;
    if (!ids?.enabled) return;
    if (w.pub.identityStatus === 'issuing' || w.pub.identityStatus === 'resolving') return;
    const deny = (ensName: string, reason: string) => {
      w.pub.identity = { ensName, payoutAddress: null, workloads: [], price: null, endpoint: null, resolvedAt: Date.now(), network: 'sepolia', eligible: false, reason, records: {} };
      w.pub.identityStatus = 'failed'; w.proofDenied = true;
      this.log(room, 'warn', `${w.pub.label}: ${reason} (not eligible for payment)`);
      if (room.workers.get(w.pub.workerId) === w) this.syncWorker(room, w);
    };
    // DECISIONS #12: no name is issued or accepted without proof of control of the payout key.
    if (!claim.proofOk || !claim.payoutAddress) return deny(claim.ensName ?? w.pub.label, 'payout key proof missing/invalid');
    w.provenAddress = claim.payoutAddress.toLowerCase(); w.proofDenied = false;
    const prior = w.pub.identity?.ensName; // placeholder identities carry the device label (no dot): not a name
    let name = claim.ensName ?? (prior?.includes('.') ? prior : undefined);
    const returning = !!name;
    try {
      if (!name && claim.payoutAddress && ids.canIssue) {
        if (!this.issuer.take(room.id)) {
          w.pub.identity = { ensName: w.pub.label, payoutAddress: null, workloads: [], price: null, endpoint: null, resolvedAt: Date.now(), network: 'sepolia', eligible: false, reason: 'identity unavailable — issuance limit reached', records: {} };
          w.pub.identityStatus = 'failed';
          this.log(room, 'warn', `ENS issuance limit reached: ${w.pub.label} registered without a fresh name (not eligible for payment)`);
          this.syncWorker(room, w);
          return;
        }
        w.pub.identityStatus = 'issuing'; this.pushWorker(room, w);
        this.log(room, 'identity', `minting ENS identity for ${w.pub.label} under ${ids.parent} (Sepolia)…`);
        const out = await ids.issue(w.pub.label, claim.payoutAddress);
        name = out.name;
        this.log(room, 'identity', `issued ${out.name}${out.txHash ? ` — tx ${out.txHash} https://sepolia.etherscan.io/tx/${out.txHash}` : ''}`);
      }
      if (!name) { w.pub.identityStatus = 'none'; this.pushWorker(room, w); return; }
      w.pub.identityStatus = 'resolving'; this.pushWorker(room, w);
      let id = await ids.resolve(name, true);
      // Read-after-write: right after issuance a load-balanced RPC node may not yet serve the new records.
      // Retry briefly (fresh names only); the records are authoritative once visible.
      for (let i = 0; i < 6 && !returning && !id.eligible; i++) {
        await new Promise((r) => setTimeout(r, this.opts.issueResolveRetryMs ?? 2500));
        id = await ids.resolve(name, true);
      }
      if (id.eligible && id.payoutAddress?.toLowerCase() !== claim.payoutAddress.toLowerCase()) {
        // The proven key is not the one this name pays: refuse (no mint, no impersonation of someone else's name).
        w.pub.identity = { ...id, eligible: false, reason: 'ENS ownership proof failed' };
        w.pub.identityStatus = 'failed'; w.proofDenied = true;
        this.log(room, 'warn', `${name}: ENS ownership proof failed — resolved payout address differs from the key this worker proved`);
        this.syncWorker(room, w);
        return;
      }
      if (returning && id.eligible) this.log(room, 'identity', `re-verified returning worker ${name} (key proof ok)`);
      w.pub.identity = id;
      w.pub.identityStatus = id.eligible ? 'resolved' : 'failed';
      this.log(room, 'identity', id.eligible
        ? `resolved ${name} via ENS: workloads=${id.workloads.join(',')}, price=${formatUnits(parsePrice(id.price) ?? 0n)} tSWARM/GI, payout ${id.payoutAddress?.slice(0, 10)}…`
        : `${name} is NOT eligible: ${id.reason}`);
    } catch (e) {
      w.pub.identityStatus = 'failed';
      this.log(room, 'warn', `identity for ${w.pub.label} failed: ${safeErr(e)}`);
    }
    if (room.workers.get(w.pub.workerId) === w) this.syncWorker(room, w);
  }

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
    const job = room.job;
    if (job?.sched) {
      if (job.pub.state === 'running') {
        const id = w.pub.workerId;
        const nowEl = w.pub.sharing && this.eligible(w.pub, this.maxPriceOf(room));
        if (nowEl && !job.known.has(id)) {
          job.known.add(id);
          this.ensureRecruited(room);
          this.maybeReplan(room, `${w.pub.identity?.ensName ?? w.pub.label} joined/started sharing`);
        } else if (!nowEl && job.known.delete(id) && job.recruited.has(id)) {
          if ((job.pub.totalTiles - job.pub.acceptedTiles) / Math.max(job.pub.totalTiles, 1) >= REPLAN_MIN_REMAINING) this.maybeReplan(room, `${w.pub.label} stopped sharing`);
        }
      }
      this.refreshSched(room);
    }
    this.pushWorker(room, w);
    this.pump(room);
  }

  workerLeft(room: Room, w: WorkerRec) {
    const sched = room.job?.sched;
    const revoked = sched ? sched.removeWorker(w.pub.workerId) : [];
    const job = room.job;
    const wasRecruited = !!job && job.recruited.has(w.pub.workerId);
    job?.known.delete(w.pub.workerId);
    this.rooms.dropWorker(room, w.pub.workerId);
    this.toAll(room, EV.workerLeft, { workerId: w.pub.workerId });
    this.log(room, 'warn', `worker ${w.pub.label} disconnected`);
    this.announceRevoked(room, revoked);
    if (job && job.pub.state === 'running' && wasRecruited) {
      this.ensureRecruited(room);
      this.refreshSched(room);
      if ((job.pub.totalTiles - job.pub.acceptedTiles) / Math.max(job.pub.totalTiles, 1) >= REPLAN_MIN_REMAINING) this.maybeReplan(room, `recruited worker ${w.pub.label} left`);
    }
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
    if (cur === 'planning' || cur === 'running' || this.creating.has(room.id)) return { ok: false, error: 'a job is already active' };
    if (!(budget > 0) || !Number.isFinite(budget) || budget > this.maxBudget) return { ok: false, error: `budget must be between 0 and ${this.maxBudget} tSWARM (public demo cap)` };
    const budgetUnits = toBaseUnits(budget);
    if (budgetUnits <= 0n) return { ok: false, error: 'budget too small' };
    const limited = this.limiter.check(room.id);
    if (limited) { this.log(room, 'warn', limited); return { ok: false, error: limited }; }
    // Synchronously claim the room and a limiter slot BEFORE any await: concurrent creates must not share capacity.
    this.creating.add(room.id);
    const slot = this.limiter.record(room.id);
    try { return await this.createJobInner(room, prompt, budget, budgetUnits, slot); } finally { this.creating.delete(room.id); }
  }

  private async createJobInner(room: Room, prompt: string, budget: number, budgetUnits: bigint, slot: number): Promise<{ ok: true } | { ok: false; error: string }> {
    const escrowing = !!(this.settlement?.enabled && this.identity?.enabled);
    if (escrowing) {
      const why = await this.settlement!.reserveEscrow(budgetUnits);
      if (why) { this.limiter.forget(room.id, slot); this.log(room, 'warn', why); return { ok: false, error: why }; }
    }
    const release = () => { if (escrowing) this.settlement!.releaseEscrow(budgetUnits); };
    const jobId = 'job-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
    const run: JobRun = {
      pub: { jobId, state: 'planning', prompt, plan: null, totalTiles: 0, acceptedTiles: 0, spent: '0', createdAt: Date.now() },
      sched: null, tiles: new Map(), perWorker: {}, budget: budgetUnits, spent: 0n, payees: new Map(),
      recruited: new Set(), weights: new Map(), known: new Set(), replans: 0, lastReplanAt: 0,
    };
    room.job = run;
    this.toAll(room, EV.jobUpdated, run.pub);
    this.log(room, 'think', `planning job: "${prompt}" (budget ${budget})`);
    // Live ENS re-verification at recruitment time (records may have changed since join).
    if (this.identity?.enabled) {
      const named = [...room.workers.values()].filter((w) => w.pub.sharing && w.pub.identity?.ensName && !w.proofDenied);
      await Promise.all(named.map(async (w) => {
        const before = w.pub.identity!.eligible;
        const nm = w.pub.identity!.ensName;
        // resolve() must not throw, but a failure here would strand the job in 'planning' with escrow reserved.
        const id = await this.identity!.resolve(nm, true).catch((e) => failedIdentity(nm, 'resolution error: ' + safeErr(e), 'sepolia', Date.now()));
        if (id.eligible && w.provenAddress && id.payoutAddress?.toLowerCase() !== w.provenAddress) { id.eligible = false; id.reason = 'ENS ownership proof failed'; }
        w.pub.identity = id; w.pub.identityStatus = id.eligible ? 'resolved' : 'failed';
        if (before !== id.eligible) this.log(room, 'identity', `${id.ensName} eligibility changed via ENS: ${id.eligible ? 'eligible' : 'excluded — ' + id.reason}`);
        this.pushWorker(room, w);
      }));
      this.log(room, 'identity', `re-verified ${named.length} worker identit${named.length === 1 ? 'y' : 'ies'} against live ENS records`);
    }
    const eligibleWorkers = [...room.workers.values()].filter((w) => w.pub.sharing && this.eligible(w.pub)).map((w) => w.pub);
    let plan: JobPlan;
    try {
      plan = await this.planner.plan({ prompt, budget, workers: eligibleWorkers });
    } catch (e) {
      release(); run.pub.state = 'failed'; this.pushJob(room);
      this.log(room, 'warn', `planning failed: ${safeErr(e)}`);
      return { ok: false, error: 'planning failed' };
    }
    plan = { ...plan, budget: budgetUnits.toString() }; // protocol: base units; LLM never sets money
    // Deterministic validation of the proposal against schema + LIMITS (a Planner implementation is not trusted).
    if (!MandelbrotSpecSchema.safeParse(plan.spec).success || plan.spec.width * plan.spec.height > LIMITS.maxPixels) {
      release(); run.pub.state = 'failed'; this.pushJob(room);
      this.log(room, 'warn', 'planner proposed a spec outside LIMITS; job rejected');
      return { ok: false, error: 'planning failed' };
    }
    let rects = partition(plan.spec);
    if (rects.length > LIMITS.maxTilesPerJob) {
      release(); run.pub.state = 'failed'; this.pushJob(room);
      return { ok: false, error: 'too many tiles' };
    }
    // Deterministic budget check: worst case = every tile priced at the most expensive admissible worker.
    if (this.identity?.enabled) {
      const prices = eligibleWorkers.map((w) => parsePrice(w.identity?.price)).filter((p): p is bigint => p !== null);
      const fallback = parsePrice(this.identity.defaultPrice) ?? 0n;
      const maxPrice = prices.length ? prices.reduce((m, p) => (p > m ? p : m), fallback) : fallback;
      let worst = worstCaseCost(plan.spec, rects, [maxPrice]);
      if (worst > budgetUnits && plan.planner === 'llm' && this.planner.reduceSpec) {
        this.log(room, 'think', `budget insufficient (worst-case ${formatUnits(worst)} > ${formatUnits(budgetUnits)} tSWARM): asking the LLM planner for a cheaper spec (1 call)`);
        const red = await this.planner.reduceSpec({ prompt, budget, workers: eligibleWorkers }, plan.spec, formatUnits(worst));
        const redOk = !!red && MandelbrotSpecSchema.safeParse(red).success && red.width * red.height <= LIMITS.maxPixels;
        const r2 = redOk ? partition(red!) : null;
        if (red && r2 && r2.length <= LIMITS.maxTilesPerJob) {
          const w2 = worstCaseCost(red, r2, [maxPrice]); // same deterministic check
          if (w2 <= budgetUnits) {
            this.log(room, 'think', `reduced spec accepted: ${red.width}x${red.height}, ${red.maxIter} iters, worst-case ${formatUnits(w2)} tSWARM`);
            plan = { ...plan, spec: red, summary: `${plan.summary} [reduced to fit budget: ${red.width}x${red.height}, ${red.maxIter} iters]`.slice(0, 260) };
            rects = r2; worst = w2;
          } else this.log(room, 'warn', `reduced spec still too expensive (${formatUnits(w2)} tSWARM)`);
        } else this.log(room, 'warn', 'planner proposed no usable reduced spec');
      }
      if (worst > budgetUnits) {
        release(); run.pub.state = 'failed'; this.pushJob(room);
        this.log(room, 'warn', `insufficient budget: worst-case cost ${formatUnits(worst)} tSWARM > budget ${formatUnits(budgetUnits)} tSWARM`);
        return { ok: false, error: `insufficient budget: needs up to ${formatUnits(worst)} tSWARM` };
      }
      (run as JobRun & { maxPrice?: bigint }).maxPrice = maxPrice;
      this.log(room, 'think', `budget check passed: worst-case ${formatUnits(worst)} of ${formatUnits(budgetUnits)} tSWARM`);
    }
    if (this.settlement?.enabled && this.identity?.enabled) {
      this.log(room, 'pay', `escrowing ${formatUnits(budgetUnits)} tSWARM for this job on Tachi Signet…`);
      this.settlement.openJob(jobId, budgetUnits).then(
        (r) => { release(); this.log(room, 'pay', `escrow confirmed on Tachi (${r.txHash.slice(0, 10)}…)`); },
        (e) => { release(); this.log(room, 'warn', `escrow failed: ${safeErr(e)}`); },
      );
    }
    run.sched = new Scheduler(plan.spec, rects);
    run.pub.plan = plan; run.pub.totalTiles = rects.length; run.pub.state = 'running'; run.pub.startedAt = Date.now();
    this.log(room, 'plan', `${plan.planner} planner: ${plan.summary} -> ${rects.length} tiles`);
    this.toAll(room, EV.jobPlanned, plan);
    this.pushJob(room);
    this.applyAllocations(room, run, plan);
    this.ensureRecruited(room);
    this.logAllocations(room, plan);
    for (const w of room.workers.values()) run.sched.upsertWorker(this.schedView(room, w));
    this.pump(room);
    return { ok: true };
  }

  cancelJob(room: Room) {
    const job = room.job;
    if (!job || (job.pub.state !== 'running' && job.pub.state !== 'planning')) return;
    job.sched?.cancel();
    if (job.replanTimer) { clearTimeout(job.replanTimer); job.replanTimer = undefined; }
    job.pub.state = 'cancelled'; job.pub.finishedAt = Date.now();
    this.pushJob(room); this.log(room, 'warn', 'job cancelled by owner');
    for (const w of room.workers.values()) this.pushWorker(room, w);
    // Escrow was opened at job start: settle verified work and refund the rest, otherwise the budget stays locked on-chain.
    if (job.sched && this.settlement?.enabled && this.identity?.enabled) void this.settle(room, job);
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
    this.accrue(room, job, w, task.rect);
    this.log(room, 'verify', `verified tile ${task.taskId} from ${w.pub.label} (24-sample spot-check passed, ${computeMs.toFixed(0)} ms)`);
    const tile: TileResult = { jobId: job.pub.jobId, taskId: task.taskId, workerId: w.pub.workerId, rect: task.rect, iterations: buf };
    this.toOwner(room, EV.tileAccepted, tile);
    if (job.sched.done) {
      job.pub.state = 'completed'; job.pub.finishedAt = Date.now();
      job.pub.metrics = {
        wallMs: job.pub.finishedAt - (job.pub.startedAt ?? job.pub.createdAt),
        computeMsTotal: Object.values(job.perWorker).reduce((s, x) => s + x.computeMs, 0),
        perWorker: job.perWorker,
      };
      const settle = !!(this.settlement?.enabled && this.identity?.enabled); // even with no payees: finalize refunds the escrow
      if (settle) job.pub.state = 'settling';
      this.pushJob(room);
      this.toAll(room, EV.jobCompleted, job.pub);
      this.log(room, 'done', `render complete: ${job.pub.totalTiles} tiles in ${(job.pub.metrics.wallMs / 1000).toFixed(1)} s`);
      if (settle) void this.settle(room, job);
      else if (job.payees.size === 0) this.log(room, 'warn', 'no payouts: no worker had a verified ENS payout identity');
      else this.log(room, 'warn', `payouts not sent: settlement offline (${this.settlement?.publicInfo().reason ?? 'not configured'})`);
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

  /** Price accepted work using the recipient + price snapshot taken at the worker's first accepted tile. */
  private accrue(room: Room, job: JobRun, w: WorkerRec, rect: { x: number; y: number; w: number; h: number }) {
    const id = w.pub.identity;
    if (!this.identity?.enabled || !id?.eligible || !id.payoutAddress) return;
    let payee = job.payees.get(w.pub.workerId);
    if (!payee) {
      const price = parsePrice(id.price);
      if (price === null) return;
      payee = { workerId: w.pub.workerId, ensName: id.ensName, recipient: id.payoutAddress as `0x${string}`, pricePerGI: price, amount: 0n };
      job.payees.set(w.pub.workerId, payee);
    }
    const add = costOf(job.pub.plan!.spec, [rect], payee.pricePerGI);
    const room_ = job.budget - job.spent;
    const amt = add > room_ ? room_ : add; // never exceed the job ceiling (contract enforces too)
    payee.amount += amt; job.spent += amt;
    job.pub.spent = job.spent.toString();
  }

  private emitPayment(room: Room, p: PaymentEvent) {
    const i = room.payments.findIndex((x) => x.paymentId === p.paymentId);
    const was = i >= 0 ? room.payments[i].state : null;
    if (i >= 0) room.payments[i] = p; else room.payments.push(p);
    if (room.payments.length > 200) room.payments.shift();
    if (p.state === 'confirmed' && was !== 'confirmed') {
      const w = room.workers.get(p.workerId);
      if (w) { w.pub.earned = (BigInt(w.pub.earned || '0') + BigInt(p.amount)).toString(); this.pushWorker(room, w); }
    }
    const ev = p.state === 'pending' ? EV.paymentPending : p.state === 'confirmed' ? EV.paymentConfirmed : EV.paymentFailed;
    this.toAll(room, ev, p);
  }
  /** A journal reconciliation resolved a previously pending (unknown) payout: update its UI state. */
  resolvePayment(e: { jobId: string; workerId: string; state: string; txHash?: string; note?: string }) {
    if (e.state !== 'confirmed' && e.state !== 'failed') return;
    for (const room of this.rooms.all()) {
      const p = room.payments.find((x) => x.jobId === e.jobId && x.workerId === e.workerId && x.state === 'pending');
      if (!p) continue;
      this.emitPayment(room, { ...p, state: e.state, txHash: e.txHash ?? p.txHash, error: e.state === 'failed' ? (e.note ?? 'payout not made') : undefined });
      this.log(room, e.state === 'confirmed' ? 'pay' : 'warn', `payout to ${p.ensName} ${e.state} after reconciliation against the on-chain receipt`);
    }
  }

  private async settle(room: Room, job: JobRun) {
    this.settling.add(room.id);
    const emit = (p: PaymentEvent) => this.emitPayment(room, p);
    const payees = [...job.payees.values()].filter((p) => p.amount > 0n);
    try {
      await this.settlement!.settleJob(job.pub.jobId, job.budget, payees, emit, (k, t) => this.log(room, k, t));
    } finally {
      if (room.job === job && job.pub.state === 'settling') { job.pub.state = 'completed'; this.pushJob(room); }
      this.log(room, 'done', `settlement finished for ${job.pub.jobId}`);
      this.settling.delete(room.id);
    }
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
