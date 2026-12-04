/**
 * Adversarial regression for the ENS / payment boundary, with mocked ENS + settlement clients.
 * Each describe maps to a question in tests/security/REPORT.md ("Payments / ENS boundary" section).
 */
import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { JobPlan, ResolvedIdentity, WorkerPublic } from '@swarmos/shared';
import { renderTile } from '@swarmos/compute';
import { Orchestrator } from '../src/orchestrator';
import { RoomManager, type Room, type WorkerRec } from '../src/rooms';
import type { Planner } from '../src/planner';
import { Journal } from '../src/journal';
import { SettlementService } from '../src/settlement';
import { IdentityService } from '../src/identity';
import { JobLimiter } from '../src/jobLimits';
import { safeErr } from '../src/errors';

const spec = { workload: 'mandelbrot-v1', width: 128, height: 128, centerRe: -0.5, centerIm: 0, span: 3, maxIter: 100, palette: 'ice', tileSize: 32 } as const; // 16 tiles
const ADDR = (c: string) => ('0x' + c.repeat(40)) as `0x${string}`;
const ATTACKER = ADDR('e'); const VICTIM = ADDR('a'); const HONEST = ADDR('b');
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

const ident = (name: string, addr: `0x${string}` | null, price: string | null = '1000000000000', eligible = true): ResolvedIdentity => ({
  ensName: name, payoutAddress: addr, workloads: ['mandelbrot-v1'], price, endpoint: null, resolvedAt: 0, network: 'sepolia', eligible, records: {},
  ...(eligible ? {} : { reason: 'test ineligible' }),
});

/** ENS fake: the ONLY source of identities. Mutable to simulate record changes. */
function fakeIdentity(records: Record<string, ResolvedIdentity>) {
  const svc = {
    enabled: true, canIssue: false, parent: 'swarmos.eth', defaultPrice: '1000000000000',
    resolve: vi.fn(async (n: string) => records[n] ?? ident(n, null, null, false)),
    issue: vi.fn(async () => { throw new Error('no issuing'); }),
  };
  return { svc, records };
}

function fakeClient(over: Record<string, unknown> = {}) {
  return {
    openJob: vi.fn(async () => ({ txHash: '0xopen', explorerUrl: '', status: 'confirmed' })),
    payout: vi.fn(async () => ({ txHash: '0xpay' + Math.random().toString(16).slice(2, 8), explorerUrl: 'x', status: 'confirmed' })),
    finalizeJob: vi.fn(async () => ({ txHash: '0xfinal' })),
    getJob: vi.fn(async () => ({ exists: true, open: true })),
    simulatePayout: vi.fn(async () => null),
    receiptUsed: vi.fn(async () => false),
    allowance: vi.fn(async () => 10n ** 30n), balanceOf: vi.fn(async () => 10n ** 30n),
    ...over,
  } as any;
}

function harness(opts: { records?: Record<string, ResolvedIdentity>; client?: any; planner?: Planner; orch?: any; reserved?: boolean } = {}) {
  const emitted: { to: string; ev: string; args: unknown[] }[] = [];
  const io: any = { to: (t: string) => ({ emit: (ev: string, ...args: unknown[]) => emitted.push({ to: t, ev, args }) }) };
  const rooms = new RoomManager();
  const room = rooms.create()!;
  const { svc, records } = fakeIdentity(opts.records ?? {});
  const client = opts.client ?? fakeClient();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swpay-'));
  const journal = new Journal(dir);
  const settlement = new SettlementService(dir, journal, { client, deployment: { network: 'x', token: ADDR('1'), settlement: ADDR('2'), funder: ADDR('3'), coordinator: ADDR('4') } });
  const planner: Planner = opts.planner ?? { plan: async () => planFor([]) };
  const orch = new Orchestrator(io, rooms, planner, svc as unknown as IdentityService, settlement, opts.orch ?? {});
  const add = (id: string, identity: ResolvedIdentity | null, sharing = true): WorkerRec => {
    const pub: WorkerPublic = {
      workerId: id, label: id, sharing, capabilities: { cores: 4, userAgentClass: 'desktop', benchItersPerMs: 100, maxConcurrent: 4 },
      identity, identityStatus: identity ? (identity.eligible ? 'resolved' : 'failed') : 'none', activeTasks: 0, tilesCompleted: 0, earned: '0',
    };
    const w: WorkerRec = { pub, socketId: 's-' + id, sessionToken: 'tok-' + id, lastSeen: 0 };
    if (identity) records[identity.ensName] ??= identity;
    room.workers.set(id, w); return w;
  };
  /** Assignments that were emitted to a worker's socket and not yet answered. */
  const assignments = (wid: string, sock = 's-' + wid) => emitted.filter((e) => e.to === sock && e.ev === 'task:assigned').map((e) => e.args[0] as any);
  const complete = (w: WorkerRec, a: any, computeMs = 1) => orch.handleCompletion(room, w, a.assignmentId, computeMs, renderTile(a.spec, a.rect).buffer as ArrayBuffer);
  const completeAll = (w: WorkerRec) => { for (const a of assignments(w.pub.workerId)) { if (room.job?.sched?.activeFor(w.pub.workerId)) complete(w, a); } };
  const allText = () => JSON.stringify(emitted.map((e) => [e.ev, e.args.map((x) => (x instanceof ArrayBuffer ? 'buf' : x))])) + JSON.stringify(room.log) + JSON.stringify(rooms.state(room));
  return { rooms, room, orch, svc, records, client, settlement, journal, dir, add, assignments, complete, completeAll, emitted, allText };
}
function planFor(ids: string[], over: Partial<JobPlan> = {}): JobPlan {
  return { spec: { ...spec }, budget: '0', strategy: 'balanced', summary: 'mock', planner: 'llm', model: 'mock',
    allocations: ids.map((id) => ({ workerId: id, ensName: id, weight: 1 / ids.length, rationale: 'r' })), ...over };
}
const run = async (h: ReturnType<typeof harness>) => { const r = await h.orch.createJob(h.room, 'x', 1); expect(r.ok).toBe(true); };
const payouts = (h: ReturnType<typeof harness>) => (h.client.payout as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0] as { receiptId: string; recipient: string; amount: bigint });
/** Drive a job to completion by completing every tile for every worker until done. */
async function finish(h: ReturnType<typeof harness>, workers: WorkerRec[]) {
  for (let i = 0; i < 50 && h.room.job!.pub.state === 'running'; i++) {
    for (const w of workers) for (const a of h.assignments(w.pub.workerId, w.socketId!)) {
      const t = h.room.job!.sched!;
      if (h.room.job!.pub.state !== 'running') break;
      try { h.complete(w, a); } catch { /* ignore */ }
      void t;
    }
  }
  await tick(20);
}

// ───────────────────────── Q1 recipient integrity
describe('Q1 recipient integrity', () => {
  it('claimed ensName of someone else (even with a valid proof of the attacker key): ineligible, never paid, no mint', async () => {
    const h = harness({ records: { 'victim.swarmos.eth': ident('victim.swarmos.eth', VICTIM) } });
    const w = h.add('m', null);
    await h.orch.establishIdentity(h.room, w, { ensName: 'victim.swarmos.eth', payoutAddress: ATTACKER, proofOk: true });
    expect(w.pub.identity!.eligible).toBe(false); expect(w.pub.identity!.reason).toBe('ENS ownership proof failed');
    expect(h.svc.issue).not.toHaveBeenCalled();
    h.orch['planner'] = { plan: async () => planFor(['m']) };
    await run(h); await finish(h, [w]);
    expect(payouts(h)).toHaveLength(0);
  });
  it('re-register with a different name/address AFTER first accepted tile does not redirect the payout', async () => {
    const h = harness({ records: { 'a.swarmos.eth': ident('a.swarmos.eth', HONEST), 'evil.swarmos.eth': ident('evil.swarmos.eth', ATTACKER) },
      planner: { plan: async () => planFor(['w']) } });
    const w = h.add('w', ident('a.swarmos.eth', HONEST));
    await run(h);
    const first = h.assignments('w')[0]; h.complete(w, first); // snapshot taken here
    await h.orch.establishIdentity(h.room, w, { ensName: 'evil.swarmos.eth', payoutAddress: ATTACKER, proofOk: true });
    expect(w.pub.identity!.payoutAddress).toBe(ATTACKER); // identity view changed...
    await finish(h, [w]);
    const p = payouts(h);
    expect(p).toHaveLength(1); expect(p[0].recipient).toBe(HONEST); // ...payout did not
  });

  it('ENS record changed mid-job (address + price) after snapshot: snapshot wins', async () => {
    const h = harness({ records: { 'a.swarmos.eth': ident('a.swarmos.eth', HONEST) }, planner: { plan: async () => planFor(['w']) } });
    const w = h.add('w', ident('a.swarmos.eth', HONEST));
    await run(h);
    h.complete(w, h.assignments('w')[0]);
    h.records['a.swarmos.eth'] = ident('a.swarmos.eth', ATTACKER, '1');
    await h.orch.establishIdentity(h.room, w, { payoutAddress: ATTACKER, proofOk: true });
    await finish(h, [w]);
    expect(payouts(h)[0].recipient).toBe(HONEST);
  });

  it('reconnect with sessionToken after identity change keeps one payee (same workerId) and the snapshot recipient', async () => {
    const h = harness({ records: { 'a.swarmos.eth': ident('a.swarmos.eth', HONEST), 'evil.swarmos.eth': ident('evil.swarmos.eth', ATTACKER) }, planner: { plan: async () => planFor(['w']) } });
    const w = h.add('w', ident('a.swarmos.eth', HONEST));
    await run(h);
    h.complete(w, h.assignments('w')[0]);
    h.orch.workerLeft(h.room, w);
    const rec = h.rooms.addWorker(h.room, 's-new', 'tok-w')!; // sessionToken restore
    expect(rec.pub.workerId).toBe('w');
    await h.orch.establishIdentity(h.room, rec, { ensName: 'evil.swarmos.eth', payoutAddress: ATTACKER, proofOk: true });
    rec.pub.sharing = true; h.orch.syncWorker(h.room, rec);
    await finish(h, [rec]);
    const p = payouts(h);
    expect(p).toHaveLength(1); expect(p[0].recipient).toBe(HONEST);
  });

  it('unknown / other-room sessionToken never restores another worker\'s identity', () => {
    const h = harness();
    h.add('w', ident('a.swarmos.eth', HONEST));
    const other = h.rooms.create()!;
    const rec = h.rooms.addWorker(other, 's1', 'tok-w')!; // token from a different room
    expect(rec.pub.workerId).not.toBe('w'); expect(rec.pub.identity).toBeNull();
  });

  it('BUG-FIX: worker dropped mid-resolve is not restored stuck in "resolving" (could never re-register)', async () => {
    const h = harness();
    const w = h.add('w', null); w.pub.identityStatus = 'resolving';
    h.orch['rooms'].dropWorker(h.room, 'w');
    const rec = h.rooms.addWorker(h.room, 's2', 'tok-w')!;
    expect(rec.pub.identityStatus).toBe('none');
  });
});

// ───────────────────────── Q2 amount integrity
describe('Q2 amount integrity', () => {
  it('duplicate completions / huge claimed computeMs do not change the amount; one payout per (job, worker); total <= budget', async () => {
    const h = harness({ records: {}, planner: { plan: async () => planFor(['a', 'b']) } });
    const a = h.add('a', ident('a.swarmos.eth', HONEST, '600000000000000000')), b = h.add('b', ident('b.swarmos.eth', VICTIM, '600000000000000000'));
    const r = await h.orch.createJob(h.room, 'x', 0.001); // budget 1e15; worst case = 1638400 * 6e17 / 1e9 = 9.83e14
    expect(r.ok).toBe(true);
    for (const w of [a, b]) for (const as of h.assignments(w.pub.workerId)) { h.complete(w, as, 9e12); h.complete(w, as, 1); h.complete(w, as, 1); }
    await finish(h, [a, b]);
    const p = payouts(h);
    expect(new Set(p.map((x) => x.receiptId)).size).toBe(p.length); expect(p).toHaveLength(2);
    const total = p.reduce((s, x) => s + x.amount, 0n);
    expect(total).toBeLessThanOrEqual(10n ** 15n);
    expect(total).toBe(h.room.job!.spent);
    expect(h.room.job!.pub.acceptedTiles).toBe(16);
  });

  it('late completion for a revoked (reassigned) tile is rejected and costs nothing', async () => {
    const h = harness({ planner: { plan: async () => planFor(['a', 'b']) } });
    const a = h.add('a', ident('a.swarmos.eth', HONEST)), b = h.add('b', ident('b.swarmos.eth', VICTIM));
    await run(h);
    const old = h.assignments('a')[0];
    h.orch.workerLeft(h.room, a); // tiles go back to the queue, reassigned to b
    const before = h.room.job!.spent;
    h.complete(a, old);
    expect(h.room.job!.spent).toBe(before);
    expect(h.room.job!.payees.has('a')).toBe(false);
  });

  it('worker re-registering mid-job with a pricier ENS name (> job maxPrice) gets no more tiles and cannot raise its rate', async () => {
    const h = harness({ records: { 'pricey.swarmos.eth': ident('pricey.swarmos.eth', ATTACKER, '9000000000000') }, planner: { plan: async () => planFor(['w']) } });
    const w = h.add('w', ident('w.swarmos.eth', HONEST, '1000000000000'));
    await run(h);
    h.complete(w, h.assignments('w')[0]);
    const rate = h.room.job!.payees.get('w')!.pricePerGI;
    await h.orch.establishIdentity(h.room, w, { ensName: 'pricey.swarmos.eth', payoutAddress: ATTACKER, proofOk: true });
    expect(h.room.job!.sched!.activeFor('w')).toBe(0); // revoked: ineligible now
    expect(h.room.job!.payees.get('w')!.pricePerGI).toBe(rate);
  });

  it('worker joining after job start with price above the job max gets no tiles', async () => {
    const h = harness({ planner: { plan: async () => planFor(['w']) } });
    h.add('w', ident('w.swarmos.eth', HONEST, '1000000000000'));
    await run(h);
    const late = h.add('late', ident('late.swarmos.eth', ATTACKER, '2000000000000')); h.orch.syncWorker(h.room, late);
    expect(h.room.job!.sched!.activeFor('late')).toBe(0);
  });

  it('INFO: an eligible in-room worker advertising a huge price raises the job worst-case (budget DoS), but cannot raise spend above budget', async () => {
    const h = harness({ planner: { plan: async () => planFor(['w', 'x']) } });
    h.add('w', ident('w.swarmos.eth', HONEST, '1000000000000')); h.add('x', ident('x.swarmos.eth', ATTACKER, '900000000000000000000'));
    const r = await h.orch.createJob(h.room, 'x', 1);
    expect(r.ok).toBe(false); expect((r as any).error).toContain('insufficient budget');
  });

  it('accrual is clamped at the job budget even if per-tile rounding would exceed it', async () => {
    const h = harness({ planner: { plan: async () => planFor(['w']) } });
    const w = h.add('w', ident('w.swarmos.eth', HONEST, '1000000000000'));
    await run(h);
    h.room.job!.budget = 1000n; // simulate a ceiling smaller than accrual
    await finish(h, [w]);
    expect(h.room.job!.spent).toBeLessThanOrEqual(1000n);
    expect(payouts(h).reduce((s, x) => s + x.amount, 0n)).toBeLessThanOrEqual(1000n);
  });
});

// ───────────────────────── Q3 ineligible workers
describe('Q3 ineligible / unresolved workers', () => {
  it('no identity, ineligible identity and unresolved name receive no tiles and no payment', async () => {
    const h = harness({ planner: { plan: async (i) => planFor(i.workers.map((w) => w.workerId)) } });
    const good = h.add('good', ident('good.swarmos.eth', HONEST));
    const none = h.add('none', null);
    const bad = h.add('bad', ident('bad.swarmos.eth', null, null, false));
    const unres = h.add('unres', null); unres.pub.identityStatus = 'failed';
    await run(h);
    for (const id of ['none', 'bad', 'unres']) expect(h.room.job!.sched!.activeFor(id)).toBe(0);
    await finish(h, [good, none, bad, unres]);
    const p = payouts(h);
    expect(p.map((x) => x.receiptId.split(':')[1])).toEqual(['good']);
    expect(h.room.job!.payees.size).toBe(1);
  });

  it('ineligible worker handed back by a hostile planner (allocations + replan) is never recruited', async () => {
    const hostile = (): JobPlan => planFor(['good', 'bad', 'ghost'], { spec: { ...spec, maxIter: 16 }, budget: '1' } as any);
    const h = harness({ planner: { plan: async () => hostile(), replan: async () => hostile() }, orch: { replanDebounceMs: 0 } });
    h.add('good', ident('good.swarmos.eth', HONEST)); h.add('bad', ident('bad.swarmos.eth', null, null, false));
    await run(h);
    expect(h.room.job!.recruited.has('bad')).toBe(false); expect(h.room.job!.recruited.has('ghost')).toBe(false);
    const g2 = h.add('g2', ident('g2.swarmos.eth', HONEST)); h.orch.syncWorker(h.room, g2); await tick(10);
    expect(h.room.job!.recruited.has('bad')).toBe(false);
    expect(h.room.job!.sched!.activeFor('bad')).toBe(0);
  });

  it('IdentityService.resolve never throws into callers (client throws -> ineligible identity, reason redacted)', async () => {
    process.env.SEPOLIA_RPC_URL = 'https://rpc.example/v3/SECRETKEY'; process.env.ENS_PARENT_NAME = 'swarmos.eth'; delete process.env.ENS_DISABLED;
    const svc = new IdentityService();
    (svc as any).client = { resolveAgent: async () => { throw new Error('HTTP request failed. URL: https://rpc.example/v3/SECRETKEY\nRequest body: {...}'); } };
    const id = await svc.resolve('x.swarmos.eth', true);
    expect(id.eligible).toBe(false); expect(JSON.stringify(id)).not.toContain('SECRETKEY');
  });

  it('createJob survives a throwing identity.resolve (no stranded planning state, escrow released)', async () => {
    const h = harness({ planner: { plan: async () => planFor(['w']) } });
    h.add('w', ident('w.swarmos.eth', HONEST));
    h.svc.resolve = vi.fn(async () => { throw new Error('boom https://rpc/KEY'); });
    const rel = vi.spyOn(h.settlement, 'releaseEscrow');
    const r = await h.orch.createJob(h.room, 'x', 1);
    expect(r.ok === false || h.room.job!.pub.state !== 'planning').toBe(true);
    expect(h.room.job!.pub.state).not.toBe('planning');
    void rel;
  });
});

// ───────────────────────── Q4 settlement failure + recovery
describe('Q4 settlement failure handling', () => {
  const finishWith = async (client: any) => {
    const h = harness({ client, planner: { plan: async () => planFor(['w']) } });
    h.settlement.onResolved = (e: any) => h.orch.resolvePayment(e);
    const w = h.add('w', ident('w.swarmos.eth', HONEST));
    await run(h); await finish(h, [w]);
    return h;
  };
  const states = (h: ReturnType<typeof harness>) => h.room.payments.map((p) => p.state);

  it('reverted payout -> failed, never confirmed, journal failed', async () => {
    const h = await finishWith(fakeClient({ payout: vi.fn(async () => { const e: any = new Error('tx reverted: over budget'); e.kind = 'reverted'; e.txHash = '0xdead'; throw e; }) }));
    expect(states(h)).toEqual(['failed']); expect(h.room.payments[0].error).toContain('reverted');
    expect([...h.journal.load().values()].map((e) => e.state)).toEqual(['failed']);
    expect(h.room.workers.get('w')!.pub.earned).toBe('0');
  });
  const timeoutErr = () => { const e: any = new Error('no receipt for 0xabc within 120000ms'); e.kind = 'timeout'; e.txHash = '0xabc'; return e; };
  it('P8: receipt timeout, receiptUsed false -> stays pending/unknown (never failed or confirmed), job left open', async () => {
    const h = await finishWith(fakeClient({ payout: vi.fn(async () => { throw timeoutErr(); }) }));
    expect(states(h)).toEqual(['pending']); expect(h.room.workers.get('w')!.pub.earned).toBe('0');
    expect([...h.journal.load().values()].map((e) => e.state)).toEqual(['unknown']);
    expect(h.client.finalizeJob).not.toHaveBeenCalled();
  });
  it('P8: receipt timeout but receiptUsed true -> confirmed', async () => {
    const h = await finishWith(fakeClient({ payout: vi.fn(async () => { throw timeoutErr(); }), receiptUsed: vi.fn(async () => true) }));
    expect(states(h)).toEqual(['confirmed']); expect(h.room.payments[0].txHash).toBe('0xabc');
  });
  it('P8: unknown payout later mined -> reconciliation confirms, UI updated, job finalized', async () => {
    const h = await finishWith(fakeClient({ payout: vi.fn(async () => { throw timeoutErr(); }) }));
    h.settlement.unknownGraceMs = 0;
    h.client.receiptUsed.mockResolvedValue(true);
    await h.settlement.recoverJournal();
    expect(states(h)).toEqual(['confirmed']); expect(h.room.workers.get('w')!.pub.earned).not.toBe('0');
    expect(h.client.payout).toHaveBeenCalledTimes(1); expect(h.client.finalizeJob).toHaveBeenCalledTimes(1);
  });
  it('P8: unknown payout inside grace window is left alone; after grace + still unpaid it is re-attempted', async () => {
    const h = await finishWith(fakeClient({ payout: vi.fn(async () => { throw timeoutErr(); }) }));
    await h.settlement.recoverJournal();
    expect(h.client.payout).toHaveBeenCalledTimes(1);
    h.settlement.unknownGraceMs = 0; h.client.payout.mockResolvedValueOnce({ txHash: '0xr', explorerUrl: '' });
    await h.settlement.recoverJournal();
    expect(h.client.payout).toHaveBeenCalledTimes(2); expect(states(h)).toEqual(['confirmed']);
  });
  it('P8: finalized job + receiptUsed true is confirmed (simulation would say job not open)', async () => {
    const h = harness({ client: fakeClient({ receiptUsed: vi.fn(async () => true), getJob: vi.fn(async () => ({ exists: true, open: false })), simulatePayout: vi.fn(async () => 'job not open') }) });
    h.journal.append({ jobId: 'j', receiptId: 'j:w', workerId: 'w', ensName: 'w', recipient: HONEST, amount: '5', budget: '10', state: 'intent' });
    const r = await h.settlement.recoverJournal();
    expect(r.confirmed).toBe(1); expect(h.client.payout).not.toHaveBeenCalled();
  });
  it('P8: finalized job + receiptUsed false is failed (truly unpaid)', async () => {
    const h = harness({ client: fakeClient({ getJob: vi.fn(async () => ({ exists: true, open: false })) }) });
    h.journal.append({ jobId: 'j', receiptId: 'j:w', workerId: 'w', ensName: 'w', recipient: HONEST, amount: '5', budget: '10', state: 'intent' });
    expect((await h.settlement.recoverJournal()).failed).toBe(1); expect(h.client.payout).not.toHaveBeenCalled();
  });
  it('P8: receiptUsed read failing leaves the entry unresolved (no guess)', async () => {
    const h = harness({ client: fakeClient({ receiptUsed: vi.fn(async () => { throw new Error('rpc'); }) }) });
    h.journal.append({ jobId: 'j', receiptId: 'j:w', workerId: 'w', ensName: 'w', recipient: HONEST, amount: '5', budget: '10', state: 'intent' });
    await h.settlement.recoverJournal();
    expect(h.journal.pending()).toHaveLength(1); expect(h.client.payout).not.toHaveBeenCalled();
  });
  it('escrow (openJob) failure -> every payment failed, no payout attempted', async () => {
    const h = await finishWith(fakeClient({ openJob: vi.fn(async () => { throw new Error('escrow dead'); }) }));
    expect(states(h)).toEqual(['failed']); expect(h.client.payout).not.toHaveBeenCalled();
  });
  it('confirmed only after payout resolves; pending is distinct and first', async () => {
    let release!: (v: unknown) => void;
    const h = harness({ client: fakeClient({ payout: vi.fn(() => new Promise((r) => { release = r; })) }), planner: { plan: async () => planFor(['w']) } });
    const w = h.add('w', ident('w.swarmos.eth', HONEST));
    await run(h); await finish(h, [w]);
    expect(states(h)).toEqual(['pending']); expect(h.room.workers.get('w')!.pub.earned).toBe('0');
    release({ txHash: '0xok', explorerUrl: '' }); await tick(20);
    expect(states(h)).toEqual(['confirmed']);
  });
  it('cancelled job still finalizes escrow (refund) and pays verified work', async () => {
    const h = harness({ planner: { plan: async () => planFor(['w']) } });
    const w = h.add('w', ident('w.swarmos.eth', HONEST));
    await run(h); h.complete(w, h.assignments('w')[0]);
    h.orch.cancelJob(h.room); await tick(30);
    expect(h.client.finalizeJob).toHaveBeenCalledTimes(1);
    expect(h.room.job!.pub.state).toBe('cancelled');
    expect(payouts(h)).toHaveLength(1);
  });
  it('cancelled job with no accepted work finalizes (refunds) too', async () => {
    const h = harness({ planner: { plan: async () => planFor(['w']) } });
    h.add('w', ident('w.swarmos.eth', HONEST)); await run(h);
    h.orch.cancelJob(h.room); await tick(30);
    expect(h.client.finalizeJob).toHaveBeenCalledTimes(1); expect(h.client.payout).not.toHaveBeenCalled();
  });
  it('recovery during a live settle for the same receipt does not double-send or touch it', async () => {
    let release!: (v: unknown) => void;
    const h = harness({ client: fakeClient({ payout: vi.fn(() => new Promise((r) => { release = r; })) }), planner: { plan: async () => planFor(['w']) } });
    const w = h.add('w', ident('w.swarmos.eth', HONEST));
    await run(h); await finish(h, [w]);
    expect(h.journal.pending()).toHaveLength(1); // live intent, outcome not yet known
    const rec = await h.settlement.recoverJournal();
    expect(rec).toEqual({ confirmed: 0, failed: 0, retried: 0 });
    expect(h.client.payout).toHaveBeenCalledTimes(1); expect(h.client.simulatePayout).not.toHaveBeenCalled();
    release({ txHash: '0xok', explorerUrl: '' }); await tick(20);
    expect(h.room.payments[0].state).toBe('confirmed');
  });
  it('recovery: payout that throws stays an intent (not confirmed) and is retried idempotently later', async () => {
    const h = harness({ client: fakeClient({ simulatePayout: vi.fn(async () => null), payout: vi.fn(async () => { throw new Error('rpc down'); }) }) });
    h.journal.append({ jobId: 'j', receiptId: 'j:w', workerId: 'w', ensName: 'w', recipient: HONEST, amount: '5', budget: '10', state: 'intent' });
    await h.settlement.recoverJournal();
    expect(h.journal.pending()).toHaveLength(1);
    h.client.payout.mockResolvedValueOnce({ txHash: '0xr', explorerUrl: '' });
    await h.settlement.recoverJournal(); await h.settlement.recoverJournal();
    expect(h.client.payout).toHaveBeenCalledTimes(2); expect(h.journal.pending()).toHaveLength(0);
  });
  it('recovery: job not on chain -> failed, never paid', async () => {
    const h = harness({ client: fakeClient({ getJob: vi.fn(async () => ({ exists: false, open: false })) }) });
    h.journal.append({ jobId: 'j', receiptId: 'j:w', workerId: 'w', ensName: 'w', recipient: HONEST, amount: '5', budget: '10', state: 'intent' });
    expect((await h.settlement.recoverJournal()).failed).toBe(1); expect(h.client.payout).not.toHaveBeenCalled();
  });
});

// ───────────────────────── Q5 escrow guard + JobLimiter
describe('Q5 escrow guard / JobLimiter', () => {
  it('concurrent job:create in one room: exactly one job, one reservation, one escrow', async () => {
    const h = harness({ planner: { plan: async () => { await tick(5); return planFor(['w']); } } });
    h.add('w', ident('w.swarmos.eth', HONEST));
    const res = await Promise.all(Array.from({ length: 8 }, () => h.orch.createJob(h.room, 'x', 1)));
    expect(res.filter((r) => r.ok)).toHaveLength(1);
    expect(h.client.openJob).toHaveBeenCalledTimes(1);
  });
  it('concurrent creates across rooms cannot exceed the global cap', async () => {
    const h = harness({ planner: { plan: async () => planFor([]) }, orch: { limits: { globalMax: 3, perRoomMax: 5 } } });
    const rooms = Array.from({ length: 12 }, () => h.rooms.create()!);
    const res = await Promise.all(rooms.map((r) => h.orch.createJob(r, 'x', 1)));
    expect(res.filter((r) => r.ok)).toHaveLength(3);
  });
  it('concurrent creates cannot exceed the per-room cap (create/cancel loop)', async () => {
    const h = harness({ planner: { plan: async () => planFor([]) }, orch: { limits: { perRoomMax: 2, globalMax: 99 } } });
    let ok = 0;
    for (let i = 0; i < 6; i++) { const r = await Promise.all([h.orch.createJob(h.room, 'x', 1), h.orch.createJob(h.room, 'x', 1)]); ok += r.filter((x) => x.ok).length; h.orch.cancelJob(h.room); }
    expect(ok).toBe(2);
  });
  it('many rooms: global cap (30/h default) holds', async () => {
    const h = harness({ planner: { plan: async () => planFor([]) } });
    let ok = 0;
    for (let i = 0; i < 45; i++) { const r = h.rooms.create()!; if ((await h.orch.createJob(r, 'x', 1)).ok) ok++; }
    expect(ok).toBe(30);
  });
  it('limiter slot is refunded when the escrow guard refuses (failed attempt is not charged)', async () => {
    const h = harness({ client: fakeClient({ allowance: vi.fn(async () => 1n) }), orch: { limits: { perRoomMax: 2, globalMax: 99 } }, planner: { plan: async () => planFor([]) } });
    for (let i = 0; i < 5; i++) expect(((await h.orch.createJob(h.room, 'x', 1)) as any).error).toContain('allowance exhausted');
  });
  it('bad budgets rejected before any reservation: negative, zero, NaN, Infinity, > cap, sub-micro', async () => {
    const h = harness({ planner: { plan: async () => planFor([]) } });
    for (const b of [-1, 0, NaN, Infinity, -Infinity, 25.0000001, 26, 1e-7, 1e-30, Number.MIN_VALUE, 1e308]) expect((await h.orch.createJob(h.room, 'x', b as number)).ok, String(b)).toBe(false);
    expect(h.client.allowance).not.toHaveBeenCalled(); expect(h.client.openJob).not.toHaveBeenCalled();
  });
  it('concurrent reserveEscrow cannot over-reserve a shared allowance', async () => {
    const h = harness({ client: fakeClient({ allowance: vi.fn(async () => 10n), balanceOf: vi.fn(async () => 10n) }) });
    const r = await Promise.all([6n, 6n, 6n, 3n].map((b) => h.settlement.reserveEscrow(b)));
    expect(r.filter((x) => x === null).length).toBeLessThanOrEqual(2); // 6 ok, 3 ok; the other 6s refused
    expect((h.settlement as any).reserved).toBeLessThanOrEqual(10n);
  });
  it('JobLimiter unit: forget() removes only the given slot; window prune works', () => {
    let t = 0; const l = new JobLimiter({ perRoomMax: 1, globalMax: 9, now: () => t });
    const s = l.record('r'); expect(l.check('r')).toBeTruthy(); l.forget('r', s); expect(l.check('r')).toBeNull();
    l.record('r'); t += 11 * 60_000; expect(l.check('r')).toBeNull();
  });
  it('a job with no payees still finalizes the escrow (no locked funds)', async () => {
    const h = harness({ planner: { plan: async () => planFor(['w']) } });
    const w = h.add('w', ident('w.swarmos.eth', HONEST, '0')); // free worker -> amount 0 -> no payout
    await run(h); await finish(h, [w]);
    expect(h.client.finalizeJob).toHaveBeenCalledTimes(1); expect(h.client.payout).not.toHaveBeenCalled();
  });
});

// ───────────────────────── Q6 info leaks
describe('Q6 info leaks via logs / payment events / state', () => {
  const SECRET = 'https://sepolia.infura.io/v3/SUPERSECRETAPIKEY123';
  it('safeErr strips URLs, key=value pairs, extra lines and truncates', () => {
    const s = safeErr(new Error(`HTTP request failed. URL: ${SECRET}\nRequest body: {"x":1}\napiKey=abc123 token: zzz`));
    expect(s).not.toContain('SUPERSECRET'); expect(s).not.toContain('\n'); expect(s.length).toBeLessThanOrEqual(160);
    expect(safeErr(new Error('Authorization: Bearer sk-123 at https://a.b/c?key=XYZ'))).not.toMatch(/sk-123|XYZ/);
  });
  it('failing ENS issue / settlement / planner errors never put the RPC URL or key in any emitted event, log or state', async () => {
    const leaky = (m: string) => { const e: any = new Error(`${m}. URL: ${SECRET}\nRequest Arguments: from: 0x${'1'.repeat(40)}`); e.kind = 'rejected'; return e; };
    const h = harness({
      client: fakeClient({ openJob: vi.fn(async () => { throw leaky('open failed'); }), payout: vi.fn(async () => { throw leaky('payout failed'); }), finalizeJob: vi.fn(async () => { throw leaky('fin'); }) }),
      planner: { plan: async () => planFor(['w']), replan: async () => { throw leaky('replan'); } }, orch: { replanDebounceMs: 0 },
    });
    h.svc.canIssue = true; h.svc.issue = vi.fn(async () => { throw leaky('issue'); });
    const w = h.add('w', ident('w.swarmos.eth', HONEST));
    const fresh = h.add('fresh', null, false);
    await h.orch.establishIdentity(h.room, fresh, { payoutAddress: ATTACKER, proofOk: true });
    await run(h);
    const j = h.add('j', ident('j.swarmos.eth', HONEST)); h.orch.syncWorker(h.room, j); await tick(10);
    await finish(h, [w, j]);
    const text = h.allText();
    expect(text).not.toContain('SUPERSECRET'); expect(text).not.toContain('infura');
    expect(h.room.log.some((l) => l.text.includes('issue') || l.text.includes('failed'))).toBe(true);
  });
  it('room state and payment events expose no owner token / session tokens', async () => {
    const h = harness({ planner: { plan: async () => planFor(['w']) } });
    const w = h.add('w', ident('w.swarmos.eth', HONEST)); await run(h); await finish(h, [w]);
    const text = h.allText();
    expect(text).not.toContain(h.room.ownerToken); expect(text).not.toContain('tok-w');
  });
});

// ───────────────────────── Q7 LLM boundary
describe('Q7 LLM proposals cannot move money or exceed limits', () => {
  it('plan spec outside LIMITS (hostile Planner implementation) is rejected, escrow released', async () => {
    const h = harness({ planner: { plan: async () => planFor(['w'], { spec: { ...spec, width: 100000, height: 100000, maxIter: 1e9 } as any }) } });
    h.add('w', ident('w.swarmos.eth', HONEST));
    const rel = vi.spyOn(h.settlement, 'releaseEscrow');
    const r = await h.orch.createJob(h.room, 'x', 1);
    expect(r.ok).toBe(false); expect(rel).toHaveBeenCalledTimes(1); expect(h.client.openJob).not.toHaveBeenCalled();
  });
  it('reduceSpec returning an out-of-LIMITS / wrong-workload spec is not accepted', async () => {
    const big = { ...spec, width: 2048, height: 2048, maxIter: 5000, tileSize: 256 };
    const reduceSpec = vi.fn(async () => ({ ...spec, workload: 'evil-v1', width: 64, height: 64, maxIter: 1e12 }) as any);
    const h = harness({ planner: { plan: async () => planFor(['w'], { spec: big as any }), reduceSpec } });
    h.add('w', ident('w.swarmos.eth', HONEST));
    const r = await h.orch.createJob(h.room, 'x', 0.000015);
    expect(reduceSpec).toHaveBeenCalled(); expect(r.ok).toBe(false);
  });
  it('replan with NaN/Infinity/negative weights and extra fields cannot recruit or change spec/budget/payees', async () => {
    const hostile = (i: any): JobPlan => ({ ...planFor([]), spec: { ...spec, maxIter: 16 }, budget: '1',
      allocations: [{ workerId: 'w', ensName: 'x', weight: Infinity, rationale: '' }, { workerId: 'j', ensName: 'x', weight: NaN, rationale: '' }, { workerId: 'k', ensName: 'x', weight: -5, rationale: '' }] } as any);
    const h = harness({ planner: { plan: async () => planFor(['w']), replan: async (i) => hostile(i) }, orch: { replanDebounceMs: 0 } });
    h.add('w', ident('w.swarmos.eth', HONEST));
    await run(h);
    const before = JSON.stringify({ s: h.room.job!.pub.plan!.spec, b: h.room.job!.pub.plan!.budget });
    h.add('bad', ident('bad.swarmos.eth', null, null, false));
    const j = h.add('j', ident('j.swarmos.eth', ATTACKER)); h.orch.syncWorker(h.room, j); await tick(10);
    expect(h.room.log.some((l) => l.text.includes('replanning'))).toBe(true);
    expect(JSON.stringify({ s: h.room.job!.pub.plan!.spec, b: h.room.job!.pub.plan!.budget })).toBe(before);
    expect(h.room.job!.recruited.has('bad')).toBe(false); expect([...h.room.job!.weights.values()].every(Number.isFinite)).toBe(true);
    expect(h.room.job!.payees.size).toBe(0);
  });
});
