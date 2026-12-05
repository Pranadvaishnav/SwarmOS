/**
 * Per-job telemetry: pure (no I/O, injectable clock). Everything reported here was measured by the coordinator;
 * a quantity that was never measured is absent, never zero-filled. `selfReportedComputeMs` comes from the device
 * and is labelled as such; verified units/ops are what the coordinator accepted.
 */
import type { DeviceContribution, JobPhaseTimings } from '@swarmos/shared';

type Span = 'plan' | 'recruit' | 'window' | 'reserve' | 'ensVerify' | 'escrow' | 'settle' | 'verify';
const SPAN_FIELD: Record<Span, keyof JobPhaseTimings> = {
  plan: 'planMs', recruit: 'recruitMs', window: 'recruitWindowMs', reserve: 'escrowReserveMs', ensVerify: 'ensVerifyMs', escrow: 'escrowMs', settle: 'settleMs', verify: 'verifyMs',
};

interface Dev { ensName: string | null; units: number; ops: number; selfMs: number; overheadMs: number; earned: bigint }

export class JobTelemetry {
  private t0: number;
  private open = new Map<Span, number>();
  private sums = new Map<Span, number>();
  private firstAssign?: number;
  private runAt?: number;
  private lastAccept?: number;
  private doneAt?: number;
  private assigns = new Map<string, { workerId: string; at: number }>();
  private devs = new Map<string, Dev>();

  constructor(private now: () => number = Date.now) { this.t0 = now(); }

  /** Start a span (a span restarted while open keeps its first start). */
  start(s: Span) { if (!this.open.has(s)) this.open.set(s, this.now()); }
  end(s: Span) {
    const t = this.open.get(s); if (t === undefined) return;
    this.open.delete(s); this.add(s, this.now() - t);
  }
  add(s: Span, ms: number) { this.sums.set(s, (this.sums.get(s) ?? 0) + Math.max(0, ms)); }
  /** Accumulating timer around one call (e.g. each live ENS resolution; concurrent calls add up). */
  async timed<T>(s: Span, fn: () => Promise<T>): Promise<T> {
    const t = this.now();
    try { return await fn(); } finally { this.add(s, this.now() - t); }
  }

  assigned(assignmentId: string, workerId: string) {
    const at = this.now();
    this.firstAssign ??= at;
    this.assigns.set(assignmentId, { workerId, at });
  }
  /** The telemetry clock (use to timestamp a result on arrival, before verification). */
  clock() { return this.now(); }
  /** A unit was verified and accepted. `receivedAt` from clock() on arrival; `verifyMs` = server verification time. */
  accepted(a: { assignmentId: string; workerId: string; ensName: string | null; selfReportedMs: number; ops: number; receivedAt: number; verifyMs: number }) {
    const rec = this.assigns.get(a.assignmentId); this.assigns.delete(a.assignmentId);
    this.add('verify', a.verifyMs);
    this.lastAccept = this.now();
    const d = this.devs.get(a.workerId) ?? { ensName: a.ensName, units: 0, ops: 0, selfMs: 0, overheadMs: 0, earned: 0n };
    d.ensName = a.ensName ?? d.ensName; d.units++; d.ops += a.ops; d.selfMs += a.selfReportedMs;
    if (rec) d.overheadMs += Math.max(0, a.receivedAt - rec.at - a.selfReportedMs); // network + queueing
    this.devs.set(a.workerId, d);
  }
  revoked(assignmentId: string) { this.assigns.delete(assignmentId); }
  paid(workerId: string, amount: bigint) { const d = this.devs.get(workerId); if (d) d.earned += amount; }
  /** Job entered `running` (dispatch can start). */
  running() { this.runAt ??= this.now(); }
  /** Job reached `completed` (all units verified). Freezes totalMs. */
  completed() { this.doneAt ??= this.now(); }

  phases(): JobPhaseTimings {
    const out: JobPhaseTimings = {};
    for (const [s, f] of Object.entries(SPAN_FIELD) as [Span, keyof JobPhaseTimings][]) if (this.sums.has(s)) out[f] = Math.round(this.sums.get(s)!);
    if (this.firstAssign !== undefined && this.runAt !== undefined) out.dispatchMs = Math.round(Math.max(0, this.firstAssign - this.runAt));
    if (this.firstAssign !== undefined && this.lastAccept !== undefined) out.computeMs = Math.round(this.lastAccept - this.firstAssign);
    if (this.doneAt !== undefined) out.totalMs = Math.round(this.doneAt - this.t0);
    return out;
  }
  contributions(): DeviceContribution[] {
    return [...this.devs].map(([workerId, d]) => ({
      workerId, ensName: d.ensName, verifiedUnits: d.units, verifiedOps: d.ops,
      selfReportedComputeMs: Math.round(d.selfMs), overheadMs: Math.round(d.overheadMs), earned: d.earned.toString(),
    }));
  }
}
