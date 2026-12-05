/** Binds scheduler + planner + rooms to Socket.IO emits. */
import type { Server } from 'socket.io';
import { EV, LIMITS, ProviderSetSchema, WORKLOAD_LIMITS, WORKLOAD_MANDELBROT_V1, WORKLOAD_IMAGE_FILTER_V1, WORKLOAD_MATMUL_V1, providerProofScope, workerProofMessage } from '@swarmos/shared';
import type { InvitationPublic, JobPlan, PaymentEvent, RecruitmentSummary, TaskAssigned, TileResult, UploadInfo, WorkerPublic, WorkloadId, WorkUnit } from '@swarmos/shared';
import type { z } from 'zod';
import { getKernel, kernelOf, parseSpec as parseWorkloadSpec } from '@swarmos/compute';
import { failedIdentity } from '@swarmos/ens';
import type { IdentityService } from './identity';
import type { SettlementService } from './settlement';
import { costOf, formatUnits, opsOf, parsePrice, toBaseUnits, worstCaseCost } from './pricing';
import { Scheduler, MAX_PREFETCH, SPOT_CHECK_SAMPLES, type Assignment, type Revoked, type CompleteResult } from './scheduler';
import type { Room, RoomManager, WorkerRec, JobRun } from './rooms';
import { UnsupportedWorkloadError, allowedWorkloads, supports, type PlanUpload, type Planner } from './planner';
import { UploadStore } from './uploads';
import { verifyKeyProof } from '@swarmos/tachi';
import { JobLimiter, IssueLimiter, type JobLimitOpts } from './jobLimits';
import { safeErr } from './errors';
import { ProviderRegistry, Recruiter, type Provider, type RecruitOpts } from './recruitment';
import { JobTelemetry } from './telemetry';

/** Where identity progress is reported: a room (workers) or a provider socket (no room). */
export interface IdCtx { key: string; log: (kind: Parameters<RoomManager['log']>[1], text: string) => void; push: () => void; sync: () => void }
export interface OrchestratorOpts { replanDebounceMs?: number; maxReplans?: number; now?: () => number; limits?: JobLimitOpts; issueLimits?: { perRoomMax?: number; globalMax?: number }; maxBudget?: number; issueResolveRetryMs?: number; recruit?: RecruitOpts; registry?: ProviderRegistry; recruitReadyHoldMs?: number; uploads?: UploadStore; /** wait for an eligible provider when a recruit job finds none (production 60 s; default 0) */ recruitWaitMs?: number }
const REPLAN_MIN_REMAINING = 0.2;

/** Exact ArrayBuffer of a view (Socket.IO sends it as one binary attachment). */
const abOf = (u: Uint8Array): ArrayBuffer => (u.byteOffset === 0 && u.byteLength === u.buffer.byteLength ? u.buffer : u.slice().buffer) as ArrayBuffer;

export class Orchestrator {
  constructor(
    private io: Server, private rooms: RoomManager, private planner: Planner,
    private identity?: IdentityService, private settlement?: SettlementService, private opts: OrchestratorOpts = {},
  ) {
    this.limiter = new JobLimiter(opts.limits); this.issuer = new IssueLimiter(opts.issueLimits);
    this.registry = opts.registry ?? new ProviderRegistry();
    this.uploads = opts.uploads ?? new UploadStore();
    this.registry.requireIdentity = !!identity?.enabled;
    this.recruiter = new Recruiter(this.registry, (sid, ev, payload) => this.io.to(sid).emit(ev, payload), opts.recruit, (jobId) => this.recruitChanged(jobId));
  }
  readonly registry: ProviderRegistry;
  readonly uploads: UploadStore;
  readonly recruiter: Recruiter;
  /** jobId -> room, for invitation status fan-out */
  private recruitRooms = new Map<string, Room>();
  /** True while the room must not be garbage-collected (job active, creating, or settlement in flight). */
  isBusy(room: Room) {
    const st = room.job?.pub.state;
    return this.creating.has(room.id) || this.settling.has(room.id) || st === 'planning' || st === 'recruiting' || st === 'running' || st === 'settling';
  }
  forgetRoom(room: Room) { this.uploads.dropRoom(room.id); this.issuer.forget(room.id); if (room.job?.replanTimer) clearTimeout(room.job.replanTimer); }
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
  eligible(w: WorkerPublic, maxPrice?: bigint, workload: WorkloadId = WORKLOAD_MANDELBROT_V1): boolean {
    if (!(w.consent ?? [WORKLOAD_MANDELBROT_V1]).includes(workload)) return false; // the device never consented to this workload
    if (!this.identity?.enabled) return true;
    if (!w.identity?.eligible) return false;
    if (!w.identity.workloads.includes(workload)) return false; // ENS is authoritative for what the device advertises
    if (maxPrice !== undefined) {
      const p = parsePrice(w.identity.price);
      if (p === null || p > maxPrice) return false;
    }
    return true;
  }
  /** Workload of the room's job (mandelbrot before a plan exists: V2 behaviour). */
  private wl(room: Room): WorkloadId { return room.job?.workload ?? WORKLOAD_MANDELBROT_V1; }
  private schedView(room: Room, w: WorkerRec) {
    const maxPrice = (room.job as (JobRun & { maxPrice?: bigint }) | null)?.maxPrice;
    const job = room.job;
    const id = w.pub.workerId;
    const held = w.holdUntil !== undefined && Date.now() < w.holdUntil; // recruit's UI not yet listening for task:assigned
    const sharing = w.pub.sharing && !held && this.eligible(w.pub, maxPrice, this.wl(room));
    let maxShare: number | undefined;
    const wt = job?.weights.get(id);
    if (job && wt !== undefined && job.pub.totalTiles > 0) {
      // Weights are renormalised over recruited workers that are present now, so survivors can absorb a leaver's share.
      let sum = 0;
      for (const [wid, x] of job.weights) { const o = room.workers.get(wid); if (o && job.recruited.has(wid) && o.pub.sharing && this.eligible(o.pub, maxPrice, this.wl(room))) sum += x; }
      const share = sum > 0 ? wt / sum : 1;
      maxShare = Math.ceil(share * job.pub.totalTiles * 1.5) + w.pub.capabilities.maxConcurrent;
    }
    return {
      workerId: id, sharing, recruited: job ? job.recruited.has(id) : true, maxShare,
      maxConcurrent: w.pub.capabilities.maxConcurrent, prefetch: Math.min(w.pub.capabilities.prefetch ?? 0, MAX_PREFETCH), bench: w.pub.capabilities.benchItersPerMs,
    };
  }
  private maxPriceOf(room: Room) { return (room.job as (JobRun & { maxPrice?: bigint }) | null)?.maxPrice; }
  private eligibleNow(room: Room) {
    const mp = this.maxPriceOf(room);
    return [...room.workers.values()].filter((w) => w.pub.sharing && this.eligible(w.pub, mp, this.wl(room)));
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
      const input = { prompt: job.pub.prompt, budget: Number(formatUnits(job.budget - job.spent, 6)), workers: el, remainingTiles: remaining, totalTiles: job.pub.totalTiles, lockWorkload: job.workload, upload: job.upload };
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
  async registerIdentity(room: Room, w: WorkerRec, data: { ensName?: string; payoutAddress?: string; proof?: { pubKey: string; sig: string }; workloads?: WorkloadId[] }) {
    await this.registerIdentityIn(this.roomCtx(room, w), room.id, w, data);
  }
  /** Shared by room workers (scope = roomId) and providers (scope = providerProofScope(providerId)). */
  async registerIdentityIn(ctx: IdCtx, scope: string, w: WorkerRec, data: { ensName?: string; payoutAddress?: string; proof?: { pubKey: string; sig: string }; workloads?: WorkloadId[] }) {
    if (data.workloads) w.pub.consent = [...new Set(data.workloads)]; // device consent (this session); legacy clients leave it unset = mandelbrot-v1 only
    if (!this.identity?.enabled) return;
    if (w.identityEstablished) return void (await this.syncConsent(ctx, w)); // later registers: only a changed consent touches ENS (workloads record only)
    const proofOk = !!(w.nonce && data.proof && data.payoutAddress &&
      verifyKeyProof(workerProofMessage(scope, w.nonce, data.payoutAddress), data.proof, data.payoutAddress));
    if (proofOk) w.identityEstablished = true;
    await this.establishCore(ctx, w, { ensName: data.ensName, payoutAddress: data.payoutAddress as `0x${string}` | undefined, proofOk, workloads: w.pub.consent });
    if (proofOk) await this.syncConsent(ctx, w);
  }
  /**
   * An existing ENS name whose `swarmos.workloads` differs from the device's declared consent: update ONLY that text record.
   * Requires this session's key proof (identityEstablished + provenAddress == resolved payout), spends an IssueLimiter slot,
   * and never changes the name or payout address. Failures are logged; ENS stays authoritative.
   */
  private async syncConsent(ctx: IdCtx, w: WorkerRec) {
    const ids = this.identity; const id = w.pub.identity; const want = w.pub.consent;
    if (!ids?.enabled || !ids.canIssue || !want?.length || !id?.eligible || !id.ensName.includes('.') || !w.identityEstablished || !w.provenAddress) return;
    if (id.payoutAddress?.toLowerCase() !== w.provenAddress) return;
    const have = [...id.workloads].sort().join(','); const next = [...want].sort().join(',');
    if (have === next || w.pub.identityStatus === 'issuing') return;
    if (!this.issuer.take(ctx.key)) { ctx.log('warn', `${id.ensName}: consent change not published to ENS (update limit reached); ENS still advertises ${have}`); return; }
    try {
      ctx.log('identity', `updating ${id.ensName} swarmos.workloads to ${next} (consent change; name and payout address untouched)`);
      const out = await ids.updateWorkloads(id.ensName, want);
      ctx.log('identity', `updated swarmos.workloads${out.txHash ? ` — tx ${out.txHash} https://sepolia.etherscan.io/tx/${out.txHash}` : ''}`);
      let fresh = await ids.resolve(id.ensName, true);
      for (let i = 0; i < 4 && fresh.eligible && [...fresh.workloads].sort().join(',') !== next; i++) { await new Promise((r) => setTimeout(r, this.opts.issueResolveRetryMs ?? 2500)); fresh = await ids.resolve(id.ensName, true); }
      if (fresh.eligible && fresh.payoutAddress?.toLowerCase() === w.provenAddress) { w.pub.identity = fresh; w.pub.identityStatus = 'resolved'; }
    } catch (e) { ctx.log('warn', `consent update for ${id.ensName} failed: ${safeErr(e)}`); }
    ctx.sync();
  }
  private roomCtx(room: Room, w: WorkerRec): IdCtx {
    return {
      key: room.id,
      log: (k, t) => this.log(room, k, t), push: () => this.pushWorker(room, w),
      sync: () => { if (room.workers.get(w.pub.workerId) === w) this.syncWorker(room, w); },
    };
  }


  /** Resolve (or issue, then resolve) a worker's ENS identity. Never blocks the socket handler. */
  async establishIdentity(room: Room, w: WorkerRec, claim: { ensName?: string; payoutAddress?: `0x${string}`; proofOk?: boolean; workloads?: WorkloadId[] }) {
    await this.establishCore(this.roomCtx(room, w), w, claim);
  }
  async establishCore(ctx: IdCtx, w: WorkerRec, claim: { ensName?: string; payoutAddress?: `0x${string}`; proofOk?: boolean; workloads?: WorkloadId[] }) {
    const ids = this.identity;
    if (!ids?.enabled) return;
    if (w.pub.identityStatus === 'issuing' || w.pub.identityStatus === 'resolving') return;
    const deny = (ensName: string, reason: string) => {
      w.pub.identity = { ensName, payoutAddress: null, workloads: [], price: null, endpoint: null, resolvedAt: Date.now(), network: 'sepolia', eligible: false, reason, records: {} };
      w.pub.identityStatus = 'failed'; w.proofDenied = true;
      ctx.log('warn', `${w.pub.label}: ${reason} (not eligible for payment)`);
      ctx.sync();
    };
    // DECISIONS #12: no name is issued or accepted without proof of control of the payout key.
    if (!claim.proofOk || !claim.payoutAddress) return deny(claim.ensName ?? w.pub.label, 'payout key proof missing/invalid');
    w.provenAddress = claim.payoutAddress.toLowerCase(); w.proofDenied = false;
    const prior = w.pub.identity?.ensName; // placeholder identities carry the device label (no dot): not a name
    let name = claim.ensName ?? (prior?.includes('.') ? prior : undefined);
    // Lost the stored name but proved the key: reuse the name this issuer already minted for the address (never mint a second one).
    if (!name) name = ids.nameFor?.(claim.payoutAddress);
    const returning = !!name;
    try {
      if (!name && claim.payoutAddress && ids.canIssue) {
        if (!this.issuer.take(ctx.key)) {
          w.pub.identity = { ensName: w.pub.label, payoutAddress: null, workloads: [], price: null, endpoint: null, resolvedAt: Date.now(), network: 'sepolia', eligible: false, reason: 'identity unavailable — issuance limit reached', records: {} };
          w.pub.identityStatus = 'failed';
          ctx.log('warn', `ENS issuance limit reached: ${w.pub.label} registered without a fresh name (not eligible for payment)`);
          ctx.sync();
          return;
        }
        w.pub.identityStatus = 'issuing'; ctx.push();
        ctx.log('identity', `minting ENS identity for ${w.pub.label} under ${ids.parent} (Sepolia)…`);
        const out = claim.workloads ? await ids.issue(w.pub.label, claim.payoutAddress, claim.workloads) : await ids.issue(w.pub.label, claim.payoutAddress);
        name = out.name; ids.remember?.(claim.payoutAddress, out.name);
        ctx.log('identity', `issued ${out.name}${out.txHash ? ` — tx ${out.txHash} https://sepolia.etherscan.io/tx/${out.txHash}` : ''}`);
      }
      if (!name) { w.pub.identityStatus = 'none'; ctx.push(); return; }
      w.pub.identityStatus = 'resolving'; ctx.push();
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
        ctx.log('warn', `${name}: ENS ownership proof failed — resolved payout address differs from the key this worker proved`);
        ctx.sync();
        return;
      }
      if (id.eligible) ids.remember?.(claim.payoutAddress, name); // payout == proven key (checked above): safe to index
      if (returning && id.eligible) ctx.log('identity', `re-verified returning worker ${name} (key proof ok)`);
      w.pub.identity = id;
      w.pub.identityStatus = id.eligible ? 'resolved' : 'failed';
      ctx.log('identity', id.eligible
        ? `resolved ${name} via ENS: workloads=${id.workloads.join(',')}, price=${formatUnits(parsePrice(id.price) ?? 0n)} tSWARM/GI, payout ${id.payoutAddress?.slice(0, 10)}…`
        : `${name} is NOT eligible: ${id.reason}`);
    } catch (e) {
      w.pub.identityStatus = 'failed';
      ctx.log('warn', `identity for ${w.pub.label} failed: ${safeErr(e)}`);
    }
    ctx.sync();
  }


  /* ───────────── Discoverable providers + recruitment (DECISIONS #13) ───────────── */
  private sockOp(socketId: string | null) { return socketId ? (this.io as unknown as { sockets?: { sockets?: Map<string, any> } }).sockets?.sockets?.get(socketId) : undefined; }
  private provCtx(p: Provider): IdCtx {
    return {
      key: 'provider:' + p.providerId,
      log: (kind, text) => this.io.to(p.socketId).emit(EV.agentLog, { t: Date.now(), kind, text }),
      push: () => this.providerPush(p),
      sync: () => this.providerPush(p),
    };
  }
  private providerPush(p: Provider) { if (this.registry.get(p.providerId) === p) this.io.to(p.socketId).emit(EV.providerUpdated, this.registry.public(p)); this.registry.onChange?.(); }

  providerHello(socketId: string) { return this.registry.hello(socketId); }
  /** provider:set — opt in/out and (re)declare capabilities; identity is established once per session via the same code as room workers. */
  providerSet(socketId: string, data: z.infer<typeof ProviderSetSchema>): { ok: true; provider: unknown } | { ok: false; error: string } {
    const p = this.registry.bySocket(socketId);
    if (!p) return { ok: false, error: 'say provider:hello first' };
    if (data.available && data.capabilities.benchItersPerMs <= 0) return { ok: false, error: 'run the benchmark before offering compute' };
    p.rec.pub.label = data.label; p.rec.pub.capabilities = data.capabilities; this.registry.touch(socketId);
    if (data.workloads) p.rec.pub.consent = [...new Set(data.workloads)];
    if (!data.available) {
      p.available = false; p.rec.pub.sharing = false;
      this.recruiter.providerGone(p, 'device turned availability off'); // pending invitation is declined immediately
      if (p.status === 'invited' || p.status === 'reserved') this.registry.setIdle(p);
    } else if (!p.available) {
      p.available = true; // availability is presence only; eligibility comes from ENS + proof
    }
    this.registry.onChange?.();
    if (data.available && p.rec.pub.identityStatus !== 'issuing' && p.rec.pub.identityStatus !== 'resolving') {
      void this.registerIdentityIn(this.provCtx(p), providerProofScope(p.providerId), p.rec, { ensName: data.ensName, payoutAddress: data.payoutAddress, proof: data.proof, workloads: data.workloads })
        .then(() => this.providerPush(p));
    }
    return { ok: true, provider: this.registry.public(p) };
  }
  providerRespond(socketId: string, invitationId: string, accept: boolean) { return this.recruiter.respond(socketId, invitationId, accept); }
  /** Socket gone or heartbeat stale: remove presence; pending invitations are declined. A recruited worker's loss is handled by workerLeft. */
  providerGone(socketId: string, reason = 'device disconnected') {
    const p = this.registry.remove(socketId);
    if (p) this.recruiter.providerGone(p, reason);
  }
  sweepProviders() { for (const p of this.registry.sweep()) this.recruiter.providerGone(p, 'heartbeat lost'); }

  private recruitChanged(jobId: string) {
    const room = this.recruitRooms.get(jobId); const job = room?.job;
    if (!room || !job || job.pub.jobId !== jobId || !job.pub.recruitment) return;
    this.refreshSummary(room, job);
  }
  private refreshSummary(room: Room, job: JobRun) {
    const r = job.pub.recruitment!;
    const invs = (job as JobRun & { invIds?: string[] }).invIds ?? [];
    r.invitations = invs.map((id) => this.recruiter.pub(id)).filter((x): x is InvitationPublic => !!x).map((x) => ({ ...x }));
    const n = (st: string) => r.invitations.filter((x) => x.state === st).length;
    r.invited = r.invitations.length; r.accepted = n('accepted'); r.declined = n('declined'); r.expired = n('expired'); r.cancelled = n('cancelled');
    this.toOwner(room, EV.recruitStatus, r);
    this.pushJob(room);
  }
  private invDesc(spec: JobPlan['spec']) { return kernelOf(spec).describe(spec); }

  /** Invite providers (state machine in Recruiter). Returns the created invitation ids. */
  private inviteRound(room: Room, job: JobRun, plan: JobPlan, rects: WorkUnit[], picks: { p: Provider; weight: number; why: string }[]): string[] {
    const spec = plan.spec;
    const total = Number(opsOf(spec, rects));
    const ids: string[] = [];
    const wsum = picks.reduce((s, x) => s + x.weight, 0) || 1;
    for (const { p, weight, why } of picks.slice(0, 8)) {
      const share = weight / wsum;
      const idn = p.rec.pub.identity; const price = parsePrice(idn?.price) ?? 0n;
      const units = Math.ceil(share * total);
      const bench = p.rec.pub.capabilities.benchItersPerMs;
      const r = this.recruiter.invite(p, room.id, {
        jobId: job.pub.jobId, agentName: this.rooms.state(room).orchestrator, targetEnsName: idn?.ensName ?? p.rec.pub.label, workload: spec.workload,
        description: this.invDesc(spec), estTiles: Math.max(1, Math.ceil(share * rects.length)), estGigaIters: units / 1e9,
        estDurationSec: bench > 0 ? units / (bench * 1000) : null,
        estReward: ((BigInt(units) * price + 999_999_999n) / 1_000_000_000n).toString(), maxConcurrent: p.rec.pub.capabilities.maxConcurrent,
      });
      if (!r.ok) { this.log(room, 'warn', `not invited: ${idn?.ensName ?? p.rec.pub.label} — ${r.error}`); continue; }
      (job as JobRun & { invIds?: string[] }).invIds!.push(r.inv.invitationId); ids.push(r.inv.invitationId);
      this.log(room, 'plan', `invited ${idn?.ensName ?? p.rec.pub.label} (${(share * 100).toFixed(0)}% planned share, est. reward ${formatUnits(BigInt(r.inv.estReward))} tSWARM, estimate only): ${why.slice(0, 100)}`);
    }
    this.refreshSummary(room, job);
    return ids;
  }

  /** Re-verify accepted providers against live ENS + their proven key, then move them into the room as workers. */
  private async joinAccepted(room: Room, job: JobRun, ids: string[]) {
    for (const id of ids) {
      const inv = this.recruiter.get(id); if (!inv || inv.pub.state !== 'accepted') continue;
      const p = this.registry.get(inv.pub.providerId);
      const name = p?.rec.pub.identity?.ensName;
      if (!p || p.socketId !== inv.socketId || p.invitationId !== id) { this.recruiter.cancel(id, 'provider no longer available'); continue; }
      let verdict: string | null = null; let fresh = p.rec.pub.identity;
      if (this.identity?.enabled) {
        const live = (n: string) => job.tel!.timed('ensVerify', () => this.identity!.resolve(n, true)).catch((e) => failedIdentity(n, 'resolution error: ' + safeErr(e), 'sepolia', Date.now()));
        let r = name ? await live(name) : null;
        // This name resolved eligible at discovery moments ago; an ineligible read now is usually a lagging
        // load-balanced RPC node (fresh subname). Re-read live ENS a few times; never overrides a payout mismatch.
        for (let i = 0; i < 3 && name && r && !r.eligible; i++) {
          await new Promise((res) => setTimeout(res, this.opts.issueResolveRetryMs ?? 1500));
          r = await live(name);
        }
        if (!r || !r.eligible) verdict = `ENS re-verification failed: ${r?.reason ?? 'no ENS name'}`;
        else if (r.payoutAddress?.toLowerCase() !== p.rec.provenAddress) verdict = 'ENS ownership proof failed';
        else if (!r.workloads.includes(job.workload ?? WORKLOAD_MANDELBROT_V1)) verdict = `ENS record does not advertise ${job.workload ?? WORKLOAD_MANDELBROT_V1}`;
        else fresh = r;
      }
      if (!verdict && !(p.rec.pub.consent ?? [WORKLOAD_MANDELBROT_V1]).includes(job.workload ?? WORKLOAD_MANDELBROT_V1)) verdict = `device did not consent to ${job.workload ?? WORKLOAD_MANDELBROT_V1}`;
      // state may have changed during the await (cancel, disconnect)
      if (job.pub.state !== 'recruiting' || inv.pub.state !== 'accepted' || this.registry.get(p.providerId) !== p) { if (inv.pub.state === 'accepted') this.recruiter.cancel(id, 'job no longer recruiting'); continue; }
      if (verdict) { this.recruiter.cancel(id, verdict); this.log(room, 'warn', `${name ?? p.rec.pub.label} not recruited: ${verdict}`); continue; }
      p.rec.pub.identity = fresh;
      p.rec.pub.sharing = true;
      p.rec.holdUntil = Date.now() + (this.opts.recruitReadyHoldMs ?? 5000); // cleared by the client's worker:availability after recruit:confirmed
      if (!this.rooms.adoptWorker(room, p.rec)) { this.recruiter.cancel(id, 'room full'); continue; }
      p.status = 'busy'; p.roomId = room.id; p.jobId = job.pub.jobId;
      const s = this.sockOp(p.socketId);
      if (s) { s.join(room.id); Object.assign(s.data ?? (s.data = {}), { roomId: room.id, role: 'worker', workerId: p.providerId }); }
      this.io.to(p.socketId).emit(EV.recruitConfirmed, { invitationId: id, roomId: room.id, workerId: p.providerId, sessionToken: p.rec.sessionToken, jobId: job.pub.jobId, state: { ...this.rooms.state(room), log: [] } });
      this.toAll(room, EV.workerJoined, p.rec.pub);
      job.pub.recruitment!.recruited++;
      this.log(room, 'discover', `${name ?? p.rec.pub.label} accepted and joined the swarm (live ENS + key proof re-verified)`);
    }
    this.refreshSummary(room, job);
  }

  /** After the job (settled / cancelled / failed): recruited devices leave the room and return to the registry. */
  releaseRecruits(room: Room, reason: string) {
    for (const w of [...room.workers.values()]) if (w.providerId) this.releaseOne(room, w, reason);
  }
  private releaseOne(room: Room, w: WorkerRec, reason: string) {
    const p = this.registry.get(w.providerId!);
    const jobId = room.job?.pub.jobId ?? '';
    this.rooms.dropWorker(room, w.pub.workerId);
    room.sessions.delete(w.sessionToken); // acceptance authorizes this job only: the old session token must not re-enter the room
    this.toAll(room, EV.workerLeft, { workerId: w.pub.workerId });
    w.providerId = undefined;
    if (p && p.socketId === w.socketId) {
      const s = this.sockOp(p.socketId);
      if (s) { s.leave(room.id); if (s.data) { s.data.roomId = undefined; s.data.role = undefined; s.data.workerId = undefined; } }
      this.io.to(p.socketId).emit(EV.recruitReleased, { roomId: room.id, jobId, reason });
      this.registry.setIdle(p);
      this.providerPush(p);
    }
  }

  /**
   * worker:leave. The device stops: in-flight units are revoked and re-queued through the normal revoke path; units already
   * verified stay counted and are paid at settlement (payee snapshot is kept); nothing in flight is paid.
   * A recruited provider is released back to available; a room (QR) worker stays in the room, not sharing.
   */
  leaveJob(room: Room, w: WorkerRec) {
    w.pub.sharing = false; w.holdUntil = undefined;
    this.log(room, 'discover', `${w.pub.label} left the job`);
    this.syncWorker(room, w); // sched.upsertWorker(sharing:false) revokes in-flight units, replan hook, pump
    if (w.providerId) {
      room.job?.sched?.removeWorker(w.pub.workerId);
      room.job?.known.delete(w.pub.workerId);
      this.releaseOne(room, w, 'device left the job');
      this.pump(room);
    }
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
        const nowEl = w.pub.sharing && this.eligible(w.pub, this.maxPriceOf(room), this.wl(room));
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
      room.job?.tel?.revoked(r.assignmentId);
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
    const spec = job.pub.plan!.spec; const kernel = kernelOf(spec);
    for (const a of assigns) {
      const w = room.workers.get(a.workerId);
      if (!w?.socketId) continue;
      const { input, inputRect } = kernel.prepareInput(spec, a.unit, job.data ?? null);
      const msg: TaskAssigned = {
        jobId: job.pub.jobId, taskId: a.taskId, assignmentId: a.assignmentId, spec,
        unit: a.unit, rect: a.rect, ...(inputRect ? { inputRect } : {}), ...(input ? { input: abOf(input) } : {}),
        deadline: a.deadline, ownerAgent: this.rooms.state(room).orchestrator,
      };
      this.io.to(w.socketId).emit(EV.taskAssigned, msg); job.tel?.assigned(a.assignmentId, a.workerId);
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

  async createJob(room: Room, prompt: string, budget: number, recruit?: boolean, data?: { uploadId?: string; shareDataConsent?: boolean }): Promise<{ ok: true } | { ok: false; error: string }> {
    const cur = room.job?.pub.state;
    if (cur === 'planning' || cur === 'recruiting' || cur === 'running' || cur === 'settling' || this.creating.has(room.id)) return { ok: false, error: 'a job is already active' };
    if (!(budget > 0) || !Number.isFinite(budget) || budget > this.maxBudget) return { ok: false, error: `budget must be between 0 and ${this.maxBudget} tSWARM (public demo cap)` };
    const budgetUnits = toBaseUnits(budget);
    if (budgetUnits <= 0n) return { ok: false, error: 'budget too small' };
    // V3 data sharing: an upload is only processed with the owner's explicit consent that parts go to other people's devices.
    let upload: ReturnType<UploadStore['get']> | undefined;
    if (data?.uploadId) {
      if (data.shareDataConsent !== true) { const m = 'Using an upload sends parts of your data to other devices in the swarm. Tick the consent box (shareDataConsent) to continue.'; this.log(room, 'warn', m); return { ok: false, error: m }; }
      upload = this.uploads.get(room.id, data.uploadId);
      if (!upload) { const m = 'upload not found or expired; upload it again'; this.log(room, 'warn', m); return { ok: false, error: m }; }
    }
    const limited = this.limiter.check(room.id);
    if (limited) { this.log(room, 'warn', limited); return { ok: false, error: limited }; }
    // Synchronously claim the room and a limiter slot BEFORE any await: concurrent creates must not share capacity.
    this.creating.add(room.id);
    const slot = this.limiter.record(room.id);
    try { return await this.createJobInner(room, prompt, budget, budgetUnits, slot, recruit !== false, upload); } finally { this.creating.delete(room.id); }
  }

  private async createJobInner(room: Room, prompt: string, budget: number, budgetUnits: bigint, slot: number, recruit: boolean, upload?: ReturnType<UploadStore['get']>): Promise<{ ok: true } | { ok: false; error: string }> {
    const tel = new JobTelemetry(() => this.now());
    const escrowing = !!(this.settlement?.enabled && this.identity?.enabled);
    if (escrowing) {
      const why = await tel.timed('reserve', () => this.settlement!.reserveEscrow(budgetUnits));
      if (why) { this.limiter.forget(room.id, slot); this.log(room, 'warn', why); return { ok: false, error: why }; }
    }
    const release = () => { if (escrowing) this.settlement!.releaseEscrow(budgetUnits); };
    const jobId = 'job-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
    const run: JobRun = {
      pub: { jobId, state: 'planning', prompt, plan: null, totalTiles: 0, acceptedTiles: 0, spent: '0', createdAt: Date.now() },
      sched: null, tiles: new Map(), perWorker: {}, budget: budgetUnits, spent: 0n, payees: new Map(),
      recruited: new Set(), weights: new Map(), known: new Set(), replans: 0, lastReplanAt: 0, tel,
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
        const id = await tel.timed('ensVerify', () => this.identity!.resolve(nm, true)).catch((e) => failedIdentity(nm, 'resolution error: ' + safeErr(e), 'sepolia', Date.now()));
        if (id.eligible && w.provenAddress && id.payoutAddress?.toLowerCase() !== w.provenAddress) { id.eligible = false; id.reason = 'ENS ownership proof failed'; }
        w.pub.identity = id; w.pub.identityStatus = id.eligible ? 'resolved' : 'failed';
        if (before !== id.eligible) this.log(room, 'identity', `${id.ensName} eligibility changed via ENS: ${id.eligible ? 'eligible' : 'excluded — ' + id.reason}`);
        this.pushWorker(room, w);
      }));
      this.log(room, 'identity', `re-verified ${named.length} worker identit${named.length === 1 ? 'y' : 'ies'} against live ENS records`);
    }
    const uInfo: PlanUpload | undefined = upload && { uploadId: upload.info.uploadId, kind: upload.info.kind, width: upload.info.width, height: upload.info.height, m: upload.info.m, k: upload.info.k, n: upload.info.n };
    const allowed = allowedWorkloads(uInfo);
    let eligibleWorkers = [...room.workers.values()].filter((w) => w.pub.sharing && allowed.some((x) => this.eligible(w.pub, undefined, x))).map((w) => w.pub);
    let plan: JobPlan;
    // Discoverable providers (DECISIONS #13): deterministic candidate filter, then the SAME single planner call.
    const candidates = recruit ? this.registry.candidates(12, new Set(), allowed) : [];
    const candPub = candidates.map((c) => ({ ...c.rec.pub, sharing: true }));
    if (candidates.length) this.log(room, 'discover', `discovered ${candidates.length} opted-in provider(s): ${candidates.map((c) => c.rec.pub.identity?.ensName ?? c.rec.pub.label).join(', ')}`);
    try {
      plan = await tel.timed('plan', () => this.planner.plan({ prompt, budget, workers: [...eligibleWorkers, ...candPub], upload: uInfo }));
    } catch (e) {
      release(); run.pub.state = 'failed'; this.pushJob(room);
      if (e instanceof UnsupportedWorkloadError) { // explicit refusal: the owner sees the reason in the agent log and the ack
        this.log(room, 'warn', `agent refused this job: ${e.reason}`);
        return { ok: false, error: `unsupported: ${e.reason}` };
      }
      this.log(room, 'warn', `planning failed: ${safeErr(e)}`);
      return { ok: false, error: 'planning failed' };
    }
    plan = { ...plan, budget: budgetUnits.toString() }; // protocol: base units; LLM never sets money
    // Deterministic validation of the proposal against schema + LIMITS (a Planner implementation is not trusted).
    const fail = (why: string, error = 'planning failed') => { release(); run.pub.state = 'failed'; this.pushJob(room); this.log(room, 'warn', why); return { ok: false as const, error }; };
    const parsed = parseWorkloadSpec(plan.spec);
    if (!parsed.ok || (parsed.spec.workload === WORKLOAD_MANDELBROT_V1 && parsed.spec.width * parsed.spec.height > LIMITS.maxPixels)) return fail('planner proposed a spec outside LIMITS or an unsupported workload; job rejected');
    plan = { ...plan, spec: parsed.spec };
    const kernel = kernelOf(plan.spec);
    if (!allowed.includes(plan.spec.workload)) return fail(`planner chose ${plan.spec.workload}, which cannot use ${upload ? 'this ' + upload.info.kind + ' upload' : 'no upload'}; job rejected`);
    // The upload must exist and match the workload and its dimensions exactly.
    const sp = plan.spec;
    if (upload) {
      const ui = upload.info;
      const okMatch = (sp.workload === WORKLOAD_IMAGE_FILTER_V1 && ui.kind === 'image-rgba' && sp.uploadId === ui.uploadId && sp.width === ui.width && sp.height === ui.height) ||
        (sp.workload === WORKLOAD_MATMUL_V1 && ui.kind === 'matrix-pair' && sp.source === 'upload' && sp.uploadId === ui.uploadId && sp.m === ui.m && sp.k === ui.k && sp.n === ui.n);
      if (!okMatch) return fail('planned spec does not match the uploaded data; job rejected');
    } else if (kernel.upload?.required || (sp.workload === WORKLOAD_MATMUL_V1 && sp.source === 'upload')) return fail('this workload needs an upload that was not provided; job rejected');
    try { run.data = kernel.loadData(sp, upload?.bytes ?? null); } catch (e) { return fail(`upload rejected: ${safeErr(e)}`, 'upload does not match the plan'); }
    run.workload = sp.workload; run.pub.workload = sp.workload; run.upload = uInfo;
    let rects = kernel.partition(plan.spec);
    if (rects.length > LIMITS.maxTilesPerJob || rects.length > WORKLOAD_LIMITS.maxUnitsPerJob) {
      release(); run.pub.state = 'failed'; this.pushJob(room);
      return { ok: false, error: 'too many tiles' };
    }
    // From here on eligibility is per the planned workload (consent + ENS record).
    eligibleWorkers = eligibleWorkers.filter((w) => this.eligible(w, undefined, sp.workload));
    const candIds = new Set(candidates.map((c) => c.providerId));
    const selected = candidates.filter((c) => this.eligible(c.rec.pub, undefined, sp.workload) && (plan.allocations.find((a) => a.workerId === c.providerId)?.weight ?? 0) > 0).slice(0, 8);
    // Deterministic budget check: worst case = every tile priced at the most expensive admissible worker.
    if (this.identity?.enabled) {
      // Providers the planner selected (weight > 0, <= 8) whose own ENS price fits the budget on its own.
      const wOf = new Map(plan.allocations.map((a) => [a.workerId, a]));
      for (const c of [...selected]) {
        const pr = parsePrice(c.rec.pub.identity?.price);
        if (pr === null || worstCaseCost(plan.spec, rects, [pr]) > budgetUnits) { selected.splice(selected.indexOf(c), 1); this.log(room, 'warn', `${c.rec.pub.identity?.ensName ?? c.rec.pub.label} excluded: price does not fit the budget`); }
      }
      void wOf;
      const prices = [...eligibleWorkers, ...selected.map((c) => c.rec.pub)].map((w) => parsePrice(w.identity?.price)).filter((p): p is bigint => p !== null);
      const fallback = parsePrice(this.identity.defaultPrice) ?? 0n;
      const maxPrice = prices.length ? prices.reduce((m, p) => (p > m ? p : m), fallback) : fallback;
      let worst = worstCaseCost(plan.spec, rects, [maxPrice]);
      if (worst > budgetUnits && plan.planner === 'llm' && this.planner.reduceSpec && plan.spec.workload === WORKLOAD_MANDELBROT_V1) {
        this.log(room, 'think', `budget insufficient (worst-case ${formatUnits(worst)} > ${formatUnits(budgetUnits)} tSWARM): asking the LLM planner for a cheaper spec (1 call)`);
        const reduce = this.planner.reduceSpec.bind(this.planner); const cur = plan.spec; const worstStr = formatUnits(worst);
        const red = await tel.timed('plan', () => reduce({ prompt, budget, workers: [...eligibleWorkers, ...selected.map((c) => ({ ...c.rec.pub, sharing: true }))] }, cur, worstStr));
        const redOk = !!red && parseWorkloadSpec(red).ok && red.width * red.height <= LIMITS.maxPixels;
        const r2 = redOk ? kernelOf(red!).partition(red!) : null;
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
    // Recruit requested but nobody can run it yet (e.g. a provider's ENS name is still being issued): wait a bounded time for an
    // eligible opted-in device instead of starting with no workers and never inviting anyone. Escrow is not opened yet.
    const waitMs = this.opts.recruitWaitMs ?? 0;
    if (recruit && waitMs > 0 && !candidates.length && this.eligibleNow(room).length === 0 && !this.registry.candidates(1, new Set(), [sp.workload]).length) {
      run.pub.state = 'recruiting';
      run.pub.recruitment = { discovered: 0, selected: 0, invited: 0, accepted: 0, declined: 0, expired: 0, cancelled: 0, recruited: 0, windowEndsAt: Date.now() + waitMs, invitations: [] };
      this.pushJob(room);
      this.log(room, 'discover', `no opted-in device runs ${sp.workload} yet; waiting up to ${Math.round(waitMs / 1000)} s for one (a device counts as soon as its ENS name is issued)`);
      const t0 = Date.now();
      while (Date.now() - t0 < waitMs && run.pub.state === 'recruiting' && this.eligibleNow(room).length === 0 && !this.registry.candidates(1, new Set(), [sp.workload]).length) await new Promise((r) => setTimeout(r, 500));
      if (run.pub.state !== 'recruiting') { release(); return { ok: false, error: 'cancelled while recruiting' }; }
      run.pub.recruitment.windowEndsAt = null;
    }
    if (recruit && (candidates.length || this.registry.candidates(1, new Set(), [sp.workload]).length)) {
      const out = await this.recruitPhase(room, run, plan, rects, selected, candIds);
      if (out !== 'ok') { release(); this.releaseRecruits(room, 'job did not start'); return { ok: false, error: out }; }
      // keep only allocations of workers actually present, renormalised
      const present = new Set(this.eligibleNow(room).map((w) => w.pub.workerId));
      const kept = plan.allocations.filter((a) => present.has(a.workerId)); const sum = kept.reduce((x, a) => x + a.weight, 0) || 1;
      plan = { ...plan, allocations: kept.map((a) => ({ ...a, weight: a.weight / sum })) };
    }
    if (this.settlement?.enabled && this.identity?.enabled) {
      this.log(room, 'pay', `escrowing ${formatUnits(budgetUnits)} tSWARM for this job on Tachi Signet…`);
      tel.start('escrow');
      this.settlement.openJob(jobId, budgetUnits).then(
        (r) => { tel.end('escrow'); release(); run.pub.settlement = { state: 'escrowed', escrowAmount: budgetUnits.toString(), escrowTx: r.txHash }; this.log(room, 'pay', `escrow confirmed on Tachi (${r.txHash.slice(0, 10)}…)`); },
        (e) => { tel.end('escrow'); release(); run.pub.settlement = { state: 'failed' }; this.log(room, 'warn', `escrow failed: ${safeErr(e)}`); },
      );
    }
    run.sched = new Scheduler(plan.spec, rects, Date.now, LIMITS.assignmentTimeoutMs, SPOT_CHECK_SAMPLES, run.data ?? null);
    tel.running(); run.pub.plan = plan; run.pub.totalTiles = rects.length; run.pub.state = 'running'; run.pub.startedAt = Date.now();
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

  /** Invite, wait for the window, join accepted devices; one backfill round if nobody is available. Returns 'ok' or an honest error. */
  private async recruitPhase(room: Room, run: JobRun, plan: JobPlan, rects: WorkUnit[], selected: Provider[], seen: Set<string>): Promise<'ok' | string> {
    const jobId = run.pub.jobId;
    this.recruitRooms.set(jobId, room);
    const discovered = seen.size; const invited = new Set<string>(); // `seen` = discovered candidates; `invited` = already asked (never asked twice)
    (run as JobRun & { invIds?: string[] }).invIds = [];
    run.pub.recruitment = { discovered, selected: selected.length, invited: 0, accepted: 0, declined: 0, expired: 0, cancelled: 0, recruited: 0, windowEndsAt: null, invitations: [] };
    run.pub.state = 'recruiting'; run.tel!.start('recruit');
    try {
      for (let round = 1; round <= 2; round++) {
        let picks: { p: Provider; weight: number; why: string }[];
        if (round === 1) picks = selected.map((p) => { const a = plan.allocations.find((x) => x.workerId === p.providerId)!; return { p, weight: a.weight, why: a.rationale }; });
        else {
          if (this.eligibleNow(room).length > 0) break;
          // one backfill round: next-best idle candidates, uniform weights, no extra planner call
          picks = this.registry.candidates(8, invited, [plan.spec.workload]).map((p) => ({ p, weight: 1, why: 'backfill: no device accepted in the first round' }));
          if (!picks.length) break;
          this.log(room, 'plan', `no device available after round 1; inviting ${picks.length} more (backfill, last round)`);
        }
        for (const x of picks) invited.add(x.p.providerId);
        run.pub.recruitment!.windowEndsAt = Date.now() + this.recruiter.windowMs;
        const ids = this.inviteRound(room, run, plan, rects, picks);
        if (!ids.length) continue;
        await run.tel!.timed('window', () => this.recruiter.awaitDone(ids)); // closes early when everyone responded; timers bound the wait
        if (run.pub.state !== 'recruiting') return 'cancelled while recruiting';
        await this.joinAccepted(room, run, ids);
        if (run.pub.state !== 'recruiting') return 'cancelled while recruiting';
        for (const id of ids) { const i = this.recruiter.pub(id); if (i && i.state !== 'accepted' && i.reason) this.log(room, 'warn', `${i.targetEnsName}: ${i.state}${i.reason ? ' (' + i.reason + ')' : ''}`); }
      }
      run.pub.recruitment!.windowEndsAt = null;
      if (this.eligibleNow(room).length === 0) {
        run.pub.state = 'failed'; this.pushJob(room);
        this.log(room, 'warn', 'no devices accepted the invitation and no room workers are sharing; job not started');
        return 'no devices accepted';
      }
      return 'ok';
    } catch (e) {
      run.pub.state = 'failed'; this.pushJob(room);
      this.log(room, 'warn', `recruitment failed: ${safeErr(e)}`);
      return 'recruitment failed';
    } finally {
      run.tel!.end('recruit');
      this.recruiter.cancelJob(jobId, 'recruitment finished'); // any still-pending invitation is cancelled when the job starts/ends
      if (run.pub.recruitment) this.refreshSummary(room, run);
    }
  }

  cancelJob(room: Room) {
    const job = room.job;
    if (!job || (job.pub.state !== 'running' && job.pub.state !== 'planning' && job.pub.state !== 'recruiting')) return;
    this.recruiter.cancelJob(job.pub.jobId, 'job cancelled by owner');
    job.sched?.cancel();
    if (job.replanTimer) { clearTimeout(job.replanTimer); job.replanTimer = undefined; }
    job.pub.state = 'cancelled'; job.pub.finishedAt = Date.now();
    this.pushJob(room); this.log(room, 'warn', 'job cancelled by owner');
    for (const w of room.workers.values()) this.pushWorker(room, w);
    // Escrow was opened at job start: settle verified work and refund the rest, otherwise the budget stays locked on-chain.
    if (job.sched && this.settlement?.enabled && this.identity?.enabled) void this.settle(room, job);
    else this.releaseRecruits(room, 'job cancelled');
  }

  handleCompletion(room: Room, w: WorkerRec, assignmentId: string, computeMs: number, buf: ArrayBuffer) {
    const job = room.job;
    if (!job?.sched) return this.rejectCompletion(room, w, assignmentId, { ok: false, reason: 'unknown_assignment' });
    const tel = job.tel; const receivedAt = tel?.clock() ?? 0;
    const res = job.sched.complete(assignmentId, w.pub.workerId, buf);
    const verifyMs = (tel?.clock() ?? 0) - receivedAt;
    if (!res.ok) return this.rejectCompletion(room, w, assignmentId, res);
    const { task } = res;
    tel?.accepted({ assignmentId, workerId: w.pub.workerId, ensName: w.pub.identity?.ensName ?? null, selfReportedMs: computeMs, ops: kernelOf(job.pub.plan!.spec).ops(job.pub.plan!.spec, task.unit), receivedAt, verifyMs });
    job.tiles.set(task.taskId, { taskId: task.taskId, unit: task.unit, rect: task.rect, workerId: w.pub.workerId, result: buf });
    job.pub.acceptedTiles = job.sched.count('accepted');
    w.pub.tilesCompleted++;
    const pw = (job.perWorker[w.pub.workerId] ??= { tiles: 0, computeMs: 0 });
    pw.tiles++; pw.computeMs += computeMs;
    this.accrue(room, job, w, task.unit);
    this.log(room, 'verify', `verified ${task.rect ? 'tile' : 'unit'} ${task.taskId} from ${w.pub.label} (sampled check passed, ${computeMs.toFixed(0)} ms)`);
    const tile: TileResult = { jobId: job.pub.jobId, taskId: task.taskId, workerId: w.pub.workerId, unit: task.unit, rect: task.rect, result: buf };
    this.toOwner(room, EV.tileAccepted, tile);
    if (job.sched.done) {
      job.pub.state = 'completed'; job.pub.finishedAt = Date.now();
      job.pub.metrics = {
        wallMs: job.pub.finishedAt - (job.pub.startedAt ?? job.pub.createdAt),
        computeMsTotal: Object.values(job.perWorker).reduce((s, x) => s + x.computeMs, 0),
        perWorker: job.perWorker,
      };
      tel?.completed(); if (tel) { job.pub.metrics.phases = tel.phases(); job.pub.metrics.contributions = tel.contributions(); }
      const settle = !!(this.settlement?.enabled && this.identity?.enabled); // even with no payees: finalize refunds the escrow
      if (settle) job.pub.state = 'settling';
      this.pushJob(room);
      this.toAll(room, EV.jobCompleted, job.pub);
      this.log(room, 'done', `render complete: ${job.pub.totalTiles} tiles in ${(job.pub.metrics.wallMs / 1000).toFixed(1)} s`);
      if (settle) void this.settle(room, job);
      else {
        if (job.payees.size === 0) this.log(room, 'warn', 'no payouts: no worker had a verified ENS payout identity');
        else this.log(room, 'warn', `payouts not sent: settlement offline (${this.settlement?.publicInfo().reason ?? 'not configured'})`);
        this.releaseRecruits(room, 'job completed');
      }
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
  private accrue(room: Room, job: JobRun, w: WorkerRec, unit: WorkUnit) {
    const id = w.pub.identity;
    if (!this.identity?.enabled || !id?.eligible || !id.payoutAddress) return;
    let payee = job.payees.get(w.pub.workerId);
    if (!payee) {
      const price = parsePrice(id.price);
      if (price === null) return;
      payee = { workerId: w.pub.workerId, ensName: id.ensName, recipient: id.payoutAddress as `0x${string}`, pricePerGI: price, amount: 0n };
      job.payees.set(w.pub.workerId, payee);
    }
    const add = costOf(job.pub.plan!.spec, [unit], payee.pricePerGI);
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
      if (room.job?.pub.jobId === p.jobId) room.job.tel?.paid(p.workerId, BigInt(p.amount));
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
    job.tel?.start('settle'); job.pub.settlement = { ...job.pub.settlement, state: 'settling' };
    try {
      const o = await this.settlement!.settleJob(job.pub.jobId, job.budget, payees, emit, (k, t) => this.log(room, k, t));
      job.pub.settlement = {
        escrowAmount: job.budget.toString(), escrowTx: o.escrowTx ?? job.pub.settlement?.escrowTx, paidTotal: o.paid.toString(),
        ...(o.finalized ? { refundAmount: o.refundAmount, refundTx: o.finalizeTx } : {}),
        state: o.unresolved ? 'settling' : o.finalized && o.failedPayouts === 0 ? 'settled' : 'failed',
      };
      job.tel?.end('settle');
      if (job.pub.metrics && job.tel) { job.pub.metrics.phases = job.tel.phases(); job.pub.metrics.contributions = job.tel.contributions(); }
    } finally {
      if (room.job === job && job.pub.state === 'settling') { job.pub.state = 'completed'; this.pushJob(room); }
      this.log(room, 'done', `settlement finished for ${job.pub.jobId}`);
      if (room.job === job) this.releaseRecruits(room, 'job settled');
      this.settling.delete(room.id);
    }
  }

  /** Replay accepted tiles to a (re)joining owner socket. */
  replayTiles(room: Room, socketId: string) {
    const job = room.job;
    if (!job) return;
    if (job.pub.plan) this.io.to(socketId).emit(EV.jobPlanned, job.pub.plan);
    for (const t of job.tiles.values()) {
      const tr: TileResult = { jobId: job.pub.jobId, taskId: t.taskId, workerId: t.workerId, unit: t.unit, rect: t.rect, result: t.result };
      this.io.to(socketId).emit(EV.tileAccepted, tr);
    }
  }
}
