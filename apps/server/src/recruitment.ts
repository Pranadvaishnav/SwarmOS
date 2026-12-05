/**
 * Discoverable providers (presence) + server-authoritative invitation state machine (DECISIONS #13).
 * Presence is ephemeral and in memory; identity/price/payout come from ENS (never from the client).
 * No I/O here besides the injected `emit`; the Orchestrator drives joins and money.
 */
import { randomBytes } from 'node:crypto';
import { WORKLOAD_MANDELBROT_V1 } from '@swarmos/shared';
import type { WorkloadId } from '@swarmos/shared';
import type { InvitationPublic, InvitationState, ProviderPublic, ProviderStatus, WorkerPublic } from '@swarmos/shared';
import type { WorkerRec } from './rooms';

const tok = (n: number) => randomBytes(n).toString('hex');
export type Emit = (socketId: string, ev: string, payload: unknown) => void;

export interface Provider {
  providerId: string; socketId: string;
  /** Worker-shaped record: identity machinery is shared with room workers. Adopted into the room on join. */
  rec: WorkerRec;
  available: boolean; status: ProviderStatus;
  invitationId?: string; roomId?: string; jobId?: string;
  invites: number[]; // timestamps of invitations sent (rate limit)
}

export class ProviderRegistry {
  private byId = new Map<string, Provider>();
  private bySock = new Map<string, string>();
  /** ENS gating on? (local dev without ENS: providers are eligible but cannot be paid.) */
  requireIdentity = true;
  onChange?: () => void;
  constructor(private o: { now?: () => number; max?: number; staleMs?: number } = {}) {}
  private now() { return (this.o.now ?? Date.now)(); }

  hello(socketId: string): { ok: true; providerId: string; nonce: string } | { ok: false; error: string } {
    const ex = this.bySocket(socketId);
    if (ex) { ex.rec.nonce = tok(16); ex.rec.identityEstablished = false; return { ok: true, providerId: ex.providerId, nonce: ex.rec.nonce }; }
    if (this.byId.size >= (this.o.max ?? 500)) return { ok: false, error: 'provider registry full' };
    const providerId = 'p-' + tok(6);
    const pub: WorkerPublic = {
      workerId: providerId, label: 'device-' + providerId.slice(2, 6), sharing: false,
      capabilities: { cores: 1, userAgentClass: 'unknown', benchItersPerMs: 0, maxConcurrent: 1 },
      identity: null, identityStatus: 'none', activeTasks: 0, tilesCompleted: 0, earned: '0',
    };
    const rec: WorkerRec = { pub, socketId, sessionToken: tok(24), lastSeen: this.now(), nonce: tok(16), identityEstablished: false };
    const p: Provider = { providerId, socketId, rec, available: false, status: 'idle', invites: [] };
    this.byId.set(providerId, p); this.bySock.set(socketId, providerId);
    return { ok: true, providerId, nonce: rec.nonce! };
  }
  bySocket(socketId: string) { const id = this.bySock.get(socketId); return id ? this.byId.get(id) : undefined; }
  get(providerId: string) { return this.byId.get(providerId); }
  touch(socketId: string) { const p = this.bySocket(socketId); if (p) p.rec.lastSeen = this.now(); }
  remove(socketId: string): Provider | undefined {
    const p = this.bySocket(socketId); if (!p) return undefined;
    this.byId.delete(p.providerId); this.bySock.delete(socketId); this.onChange?.(); return p;
  }
  /** Providers whose heartbeat is stale (>30 s) and that are not in a job. */
  sweep(): Provider[] {
    const out: Provider[] = [];
    for (const p of [...this.byId.values()]) {
      if ((p.status === 'idle' || p.status === 'invited') && this.now() - p.rec.lastSeen > (this.o.staleMs ?? 30_000)) { this.remove(p.socketId); out.push(p); }
    }
    return out;
  }

  /** Eligible for `workloads` (any of): device consent for it AND, with ENS on, the live ENS record + key proof. */
  eligible(p: Provider, workloads: readonly WorkloadId[] = [WORKLOAD_MANDELBROT_V1]): boolean {
    if (!p.available || p.status !== 'idle' || p.rec.pub.capabilities.benchItersPerMs <= 0) return false;
    const consent = p.rec.pub.consent ?? [WORKLOAD_MANDELBROT_V1];
    const ok = workloads.filter((w) => consent.includes(w));
    if (!ok.length) return false;
    if (!this.requireIdentity) return true;
    const id = p.rec.pub.identity;
    return !!(id?.eligible && ok.some((w) => id.workloads.includes(w)) && id.payoutAddress && p.rec.provenAddress);
  }
  /** Deterministic candidate filter: idle, available, ENS-eligible; fastest first; capped. */
  candidates(limit = 12, exclude: ReadonlySet<string> = new Set(), workloads: readonly WorkloadId[] = [WORKLOAD_MANDELBROT_V1]): Provider[] {
    return [...this.byId.values()].filter((p) => !exclude.has(p.providerId) && this.eligible(p, workloads))
      .sort((a, b) => b.rec.pub.capabilities.benchItersPerMs - a.rec.pub.capabilities.benchItersPerMs || a.providerId.localeCompare(b.providerId))
      .slice(0, limit);
  }
  public(p: Provider): ProviderPublic {
    const id = p.rec.pub.identity; const c = p.rec.pub.capabilities;
    return {
      providerId: p.providerId, label: p.rec.pub.label, deviceClass: c.userAgentClass, benchItersPerMs: c.benchItersPerMs, maxConcurrent: c.maxConcurrent,
      ensName: id?.ensName?.includes('.') ? id.ensName : null, identityStatus: p.rec.pub.identityStatus,
      eligible: this.requireIdentity ? !!id?.eligible && !!p.rec.provenAddress : true,
      price: id?.price ?? null, payoutAddress: id?.payoutAddress ?? null, status: p.status, lastSeen: p.rec.lastSeen,
    };
  }
  /** Visible presence: opted-in providers only (available:false disappears immediately). */
  directory(): ProviderPublic[] { return [...this.byId.values()].filter((p) => p.available).map((p) => this.public(p)); }
  /** Back to the pool after a job (or a closed invitation). */
  setIdle(p: Provider) { p.status = 'idle'; p.invitationId = undefined; p.roomId = undefined; p.jobId = undefined; p.rec.pub.sharing = false; this.onChange?.(); }
}

export interface RecruitOpts { windowMs?: number; perProviderPerMin?: number; globalPerMin?: number; now?: () => number }
interface Inv { pub: InvitationPublic; roomId: string; socketId: string; timer?: ReturnType<typeof setTimeout>; settle: () => void; done: Promise<void> }

export class Recruiter {
  private invs = new Map<string, Inv>();
  private global: number[] = [];
  constructor(private reg: ProviderRegistry, private emit: Emit, private o: RecruitOpts = {}, private changed: (jobId: string) => void = () => {}) {}
  private now() { return (this.o.now ?? Date.now)(); }
  get windowMs() { return this.o.windowMs ?? 20_000; }
  get(id: string) { return this.invs.get(id); }
  pub(id: string) { return this.invs.get(id)?.pub; }

  /**
   * Invite one provider. Synchronous state transition idle -> invited: a provider can never hold two invitations.
   * Rate limits: <= perProviderPerMin per provider, <= globalPerMin overall.
   */
  invite(p: Provider, roomId: string, base: Omit<InvitationPublic, 'invitationId' | 'providerId' | 'state' | 'expiresAt'>): { ok: true; inv: InvitationPublic } | { ok: false; error: string } {
    const t = this.now();
    if (!this.reg.get(p.providerId) || !p.available) return { ok: false, error: 'provider unavailable' };
    if (p.status !== 'idle') return { ok: false, error: `provider is ${p.status}` };
    p.invites = p.invites.filter((x) => x > t - 60_000);
    if (p.invites.length >= (this.o.perProviderPerMin ?? 6)) return { ok: false, error: 'provider invite rate limit' };
    this.global = this.global.filter((x) => x > t - 60_000);
    if (this.global.length >= (this.o.globalPerMin ?? Number(process.env.RECRUIT_MAX_INVITES_PER_MIN ?? 60))) return { ok: false, error: 'global invite rate limit' };
    const pub: InvitationPublic = { ...base, invitationId: 'inv-' + tok(8), providerId: p.providerId, state: 'pending', expiresAt: t + this.windowMs };
    let settle!: () => void;
    const done = new Promise<void>((r) => { settle = r; });
    const inv: Inv = { pub, roomId, socketId: p.socketId, settle, done };
    this.invs.set(pub.invitationId, inv);
    p.status = 'invited'; p.invitationId = pub.invitationId; p.invites.push(t); this.global.push(t);
    inv.timer = setTimeout(() => this.close(inv, 'expired', 'no response within the window'), this.windowMs);
    inv.timer.unref?.();
    this.emit(p.socketId, 'recruit:invite', pub);
    this.reg.onChange?.(); this.changed(pub.jobId);
    return { ok: true, inv: pub };
  }

  /** Close a pending invitation (declined/expired/cancelled). No-op unless pending. */
  private close(inv: Inv, state: Exclude<InvitationState, 'pending' | 'accepted'>, reason?: string) {
    if (inv.pub.state !== 'pending' && !(inv.pub.state === 'accepted' && state === 'cancelled')) return false;
    inv.pub.state = state; inv.pub.reason = reason;
    if (inv.timer) clearTimeout(inv.timer);
    const p = this.reg.get(inv.pub.providerId);
    if (p && p.invitationId === inv.pub.invitationId) { this.reg.setIdle(p); }
    this.emit(inv.socketId, 'recruit:closed', { invitationId: inv.pub.invitationId, state, reason });
    inv.settle(); this.changed(inv.pub.jobId);
    return true;
  }
  cancel(invitationId: string, reason: string) { const i = this.invs.get(invitationId); return i ? this.close(i, 'cancelled', reason) : false; }
  /** Cancel a job's open invitations: pending ones, and accepted-but-not-yet-joined ones. Joined (busy) providers are untouched. */
  cancelJob(jobId: string, reason: string) {
    for (const i of this.invs.values()) {
      if (i.pub.jobId !== jobId) continue;
      if (i.pub.state === 'accepted' && this.reg.get(i.pub.providerId)?.status === 'busy') continue;
      this.close(i, 'cancelled', reason);
    }
  }

  /** Provider socket response. Only the target socket, only pending + unexpired; anything else is an error with no side effects. */
  respond(socketId: string, invitationId: string, accept: boolean): { ok: true; state: InvitationState } | { ok: false; error: string } {
    const inv = this.invs.get(invitationId);
    if (!inv) return { ok: false, error: 'unknown invitation' };
    if (inv.socketId !== socketId) return { ok: false, error: 'not your invitation' };
    if (inv.pub.state !== 'pending') return { ok: false, error: `invitation already ${inv.pub.state}` };
    if (this.now() > inv.pub.expiresAt) { this.close(inv, 'expired', 'response after the window'); return { ok: false, error: 'invitation expired' }; }
    const p = this.reg.get(inv.pub.providerId);
    if (!accept) { this.close(inv, 'declined', 'declined by the device owner'); return { ok: true, state: 'declined' }; }
    if (!p || p.invitationId !== invitationId || !p.available) { this.close(inv, 'cancelled', 'provider no longer available'); return { ok: false, error: 'provider no longer available' }; }
    inv.pub.state = 'accepted'; if (inv.timer) clearTimeout(inv.timer);
    p.status = 'reserved'; // accepted: held for this job until joined or cancelled
    inv.settle(); this.reg.onChange?.(); this.changed(inv.pub.jobId);
    this.emit(inv.socketId, 'recruit:closed', { invitationId, state: 'accepted' });
    return { ok: true, state: 'accepted' };
  }
  /** Provider went away (disconnect / unavailable / stale). */
  providerGone(p: Provider, reason: string) {
    for (const i of this.invs.values()) if (i.pub.providerId === p.providerId && (i.pub.state === 'pending' || (i.pub.state === 'accepted' && p.status !== 'busy'))) { // busy = already joined: worker-left path owns it
      if (i.pub.state === 'pending') this.close(i, 'declined', reason); else this.close(i, 'cancelled', reason);
    }
  }
  awaitDone(ids: string[]): Promise<void> { return Promise.all(ids.map((i) => this.invs.get(i)?.done ?? Promise.resolve())).then(() => undefined); }
}
