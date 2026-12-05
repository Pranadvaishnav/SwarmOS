import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { JobPlan, WorkerPublic } from '@swarmos/shared';
import { partition } from '@swarmos/compute';
import { Orchestrator } from '../src/orchestrator';
import { RoomManager, type Room } from '../src/rooms';
import { Scheduler } from '../src/scheduler';
import { DeterministicPlanner, type PlanInput, type Planner } from '../src/planner';
import { Journal } from '../src/journal';
import { SettlementService } from '../src/settlement';

const spec = { workload: 'mandelbrot-v1', width: 256, height: 256, centerRe: -0.5, centerIm: 0, span: 3, maxIter: 100, palette: 'ice', tileSize: 32 } as const;
const wp = (id: string, bench = 100): WorkerPublic => ({
  workerId: id, label: id, sharing: true,
  capabilities: { cores: 4, userAgentClass: 'desktop', benchItersPerMs: bench, maxConcurrent: 4 },
  identity: { ensName: `${id}.swarmos.eth`, payoutAddress: '0x' + '1'.repeat(40), workloads: ['mandelbrot-v1'], price: '1000000000000', endpoint: null, resolvedAt: 0, network: 'sepolia', eligible: true, records: {} },
  identityStatus: 'resolved', activeTasks: 0, tilesCompleted: 0, earned: '0',
});
const io: any = { to: () => ({ emit: () => {} }) };
function setup(planner: Planner, opts = {}, identity?: any) {
  const rooms = new RoomManager();
  const room = rooms.create()!;
  const orch = new Orchestrator(io, rooms, planner, identity, undefined, opts);
  const add = (id: string, bench = 100) => { const w = { pub: wp(id, bench), socketId: 's-' + id, sessionToken: id, lastSeen: 0 }; room.workers.set(id, w); return w; };
  return { room, orch, add };
}
const planFor = (ids: string[], weights: number[] = []): JobPlan => ({
  spec: { ...spec }, budget: '0', strategy: 'balanced', summary: 'mock', planner: 'llm', model: 'mock',
  allocations: ids.map((id, i) => ({ workerId: id, ensName: id + '.swarmos.eth', weight: weights[i] ?? 1 / ids.length, rationale: 'because ' + id })),
});
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

describe('scheduler recruitment + caps', () => {
  const rects = partition(spec as any);
  it('does not dispatch to non-recruited workers', () => {
    const s = new Scheduler(spec as any, rects);
    s.upsertWorker({ workerId: 'a', sharing: true, maxConcurrent: 4, bench: 10, recruited: true });
    s.upsertWorker({ workerId: 'b', sharing: true, maxConcurrent: 4, bench: 1000, recruited: false });
    const out = s.pump();
    expect(out.length).toBe(4); expect(out.every((x) => x.workerId === 'a')).toBe(true);
  });
  it('maxShare caps a worker', () => {
    const s = new Scheduler(spec as any, rects);
    s.upsertWorker({ workerId: 'a', sharing: true, maxConcurrent: 4, bench: 10, maxShare: 2 });
    expect(s.pump().length).toBe(2);
    expect(s.pump().length).toBe(0);
  });
});

describe('orchestrator recruitment', () => {
  it('only recruited workers receive tiles; plan lines carry rationale', async () => {
    const planner: Planner = { plan: async () => planFor(['a']) };
    const { room, orch, add } = setup(planner);
    add('a'); add('b', 5000);
    const res = await orch.createJob(room, 'x', 1);
    expect(res.ok).toBe(true);
    const sched = room.job!.sched!;
    expect(sched.activeFor('a')).toBeGreaterThan(0); expect(sched.activeFor('b')).toBe(0);
    expect(room.log.some((l) => l.kind === 'plan' && l.text.includes('recruited a.swarmos.eth') && l.text.includes('because a'))).toBe(true);
  });
  it('deterministic planner recruits all eligible', async () => {
    const { room, orch, add } = setup(new DeterministicPlanner());
    add('a'); add('b');
    await orch.createJob(room, 'small', 1);
    expect([...room.job!.recruited].sort()).toEqual(['a', 'b']);
    expect(room.log.some((l) => l.text.includes('[deterministic]'))).toBe(true);
  });
  it('safety net recruits all eligible when no recruited worker remains', async () => {
    const planner: Planner = { plan: async () => planFor([]) };
    const { room, orch, add } = setup(planner);
    await orch.createJob(room, 'x', 1);
    const w = add('late'); orch.syncWorker(room, w);
    expect(room.job!.recruited.has('late')).toBe(true);
    expect(room.job!.sched!.activeFor('late')).toBeGreaterThan(0);
    expect(room.log.some((l) => l.text.includes('safety net'))).toBe(true);
  });
});

describe('replanning', () => {
  const mkPlanner = () => {
    const replan = vi.fn(async (i: PlanInput, _r: string): Promise<JobPlan> => ({
      ...planFor(i.workers.map((w) => w.workerId)),
      spec: { ...spec, width: 64, height: 64, maxIter: 16 }, budget: '1', // hostile: must be ignored
    }));
    const planner: Planner = { plan: async () => planFor(['a']), replan };
    return { planner, replan };
  };
  it('worker join replans once, only recruitment changes (spec/budget pinned)', async () => {
    const { planner, replan } = mkPlanner();
    const { room, orch, add } = setup(planner, { replanDebounceMs: 10_000 });
    add('a'); await orch.createJob(room, 'x', 1);
    const before = JSON.parse(JSON.stringify({ spec: room.job!.pub.plan!.spec, budget: room.job!.pub.plan!.budget }));
    const b = add('b'); orch.syncWorker(room, b); await tick(5);
    expect(replan).toHaveBeenCalledTimes(1);
    expect(room.job!.recruited.has('b')).toBe(true);
    expect({ spec: room.job!.pub.plan!.spec, budget: room.job!.pub.plan!.budget }).toEqual(before);
  });
  it('debounces', async () => {
    const { planner, replan } = mkPlanner();
    const { room, orch, add } = setup(planner, { replanDebounceMs: 40 });
    add('a'); await orch.createJob(room, 'x', 1);
    const b = add('b'); orch.syncWorker(room, b);
    const c = add('c'); orch.syncWorker(room, c);
    await tick(5); expect(replan).toHaveBeenCalledTimes(1);
    await tick(80); expect(replan).toHaveBeenCalledTimes(2);
  });
  it('caps replans per job', async () => {
    const { planner, replan } = mkPlanner();
    const { room, orch, add } = setup(planner, { replanDebounceMs: 0, maxReplans: 2 });
    add('a'); await orch.createJob(room, 'x', 1);
    for (const id of ['b', 'c', 'd', 'e']) { const w = add(id); orch.syncWorker(room, w); await tick(5); }
    expect(replan).toHaveBeenCalledTimes(2);
  });
  it('recruited worker leaving with >=20% left triggers replan', async () => {
    const { planner, replan } = mkPlanner();
    const { room, orch, add } = setup(planner, { replanDebounceMs: 0 });
    const a = add('a'); add('b'); await orch.createJob(room, 'x', 1);
    orch.workerLeft(room, a); await tick(5);
    expect(replan).toHaveBeenCalledTimes(1);
  });
});

describe('insufficient budget reduction', () => {
  const identity = { enabled: true, defaultPrice: '1000000000000', resolve: async (n: string) => wp(n.split('.')[0]).identity! };
  const big = { ...spec, width: 2048, height: 2048, maxIter: 5000, tileSize: 256 };
  // price 1e12/GI => worst case ~2.1e13 base units (2048^2*5000)
  const bigPlan = (): JobPlan => ({ ...planFor(['a']), spec: { ...big } });
  it('LLM reduced spec within budget is accepted after the same deterministic check', async () => {
    const reduceSpec = vi.fn(async () => ({ ...spec, width: 128, height: 128, maxIter: 50 }));
    const { room, orch, add } = setup({ plan: async () => bigPlan(), reduceSpec }, {}, identity);
    add('a');
    const res = await orch.createJob(room, 'x', 0.000015);
    expect(reduceSpec).toHaveBeenCalledTimes(1);
    expect(res.ok).toBe(true);
    expect((room.job!.pub.plan!.spec as any).width).toBe(128);
  });
  it('still over budget -> fails with reason', async () => {
    const reduceSpec = vi.fn(async () => ({ ...big, maxIter: 4000 }));
    const { room, orch, add } = setup({ plan: async () => bigPlan(), reduceSpec }, {}, identity);
    add('a');
    const res = await orch.createJob(room, 'x', 0.00001);
    expect(res.ok).toBe(false); expect((res as any).error).toContain('insufficient budget');
  });
  it('deterministic path never asks for reduction', async () => {
    const reduceSpec = vi.fn(async () => null);
    const det: JobPlan = { ...bigPlan(), planner: 'deterministic' };
    const { room, orch, add } = setup({ plan: async () => det, reduceSpec }, {}, identity);
    add('a');
    const res = await orch.createJob(room, 'x', 0.00001);
    expect(res.ok).toBe(false); expect(reduceSpec).not.toHaveBeenCalled();
  });
});

describe('journal replay idempotency', () => {
  const mk = (sim: string | null) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swj-'));
    const journal = new Journal(dir);
    journal.append({ jobId: 'job-1', receiptId: 'job-1:a', workerId: 'a', ensName: 'a.swarmos.eth', recipient: '0x' + '2'.repeat(40), amount: '100', budget: '1000', state: 'intent' });
    const client: any = {
      getJob: vi.fn(async () => ({ exists: true, open: true })),
      receiptUsed: vi.fn(async () => sim === 'receipt used'),
      simulatePayout: vi.fn(async () => sim),
      payout: vi.fn(async () => ({ txHash: '0xabc', explorerUrl: '', status: 'confirmed' })),
      finalizeJob: vi.fn(async () => ({ txHash: '0xfin' })),
    };
    return { journal, svc: new SettlementService(dir, journal, { client }), client };
  };
  it('receipt used -> confirmed without second payout', async () => {
    const { journal, svc, client } = mk('receipt used');
    const r = await svc.recoverJournal();
    expect(r.confirmed).toBe(1); expect(client.payout).not.toHaveBeenCalled();
    expect(journal.pending()).toHaveLength(0);
  });
  it('unpaid intent is re-attempted once; replay afterwards is a no-op', async () => {
    const { journal, svc, client } = mk(null);
    await svc.recoverJournal(); await svc.recoverJournal();
    expect(client.payout).toHaveBeenCalledTimes(1);
    expect(journal.load().get('job-1:a')!.txHash).toBe('0xabc');
  });
  it('other revert -> failed, not retried', async () => {
    const { journal, svc, client } = mk('over budget');
    const r = await svc.recoverJournal();
    expect(r.failed).toBe(1); expect(client.payout).not.toHaveBeenCalled(); expect(journal.pending()).toHaveLength(0);
  });
});

describe('public playground protections', () => {
  it('per-room limit and global limit give honest errors', async () => {
    const { room, orch, add } = setup(new DeterministicPlanner(), { limits: { perRoomMax: 2, globalMax: 3 } });
    add('a');
    for (let i = 0; i < 2; i++) { expect((await orch.createJob(room, 'small', 1)).ok).toBe(true); orch.cancelJob(room); }
    const r = await orch.createJob(room, 'small', 1);
    expect(r.ok).toBe(false); expect((r as any).error).toContain('per 10 minutes per room');
  });
  it('global cap spans rooms', async () => {
    const rooms = new RoomManager();
    const orch = new Orchestrator(io, rooms, new DeterministicPlanner(), undefined, undefined, { limits: { globalMax: 1 } });
    const r1 = rooms.create()!, r2 = rooms.create()!;
    expect((await orch.createJob(r1, 'small', 1)).ok).toBe(true);
    const r = await orch.createJob(r2, 'small', 1);
    expect((r as any).error).toContain('across all rooms');
  });
  it('budget above cap rejected', async () => {
    const { room, orch } = setup(new DeterministicPlanner(), { maxBudget: 5 });
    expect((await orch.createJob(room, 'small', 6)).ok).toBe(false);
  });
});

describe('escrow capacity guard', () => {
  const identity = { enabled: true, defaultPrice: '1000000000000', resolve: async (n: string) => wp(n.split('.')[0]).identity! };
  it('fails before planning when allowance is exhausted', async () => {
    const plan = vi.fn(async () => planFor(['a']));
    const settlement: any = { enabled: true, reserveEscrow: async () => 'escrow allowance exhausted — operator must re-approve', releaseEscrow: vi.fn(), openJob: vi.fn() };
    const rooms = new RoomManager(); const room = rooms.create()!;
    const orch = new Orchestrator(io, rooms, { plan }, identity as any, settlement);
    const r = await orch.createJob(room, 'x', 1);
    expect((r as any).error).toContain('re-approve'); expect(plan).not.toHaveBeenCalled(); expect(settlement.openJob).not.toHaveBeenCalled();
  });
  it('releases the reservation when the job fails after reserving', async () => {
    const settlement: any = { enabled: true, reserveEscrow: async () => null, releaseEscrow: vi.fn(), openJob: vi.fn() };
    const rooms = new RoomManager(); const room = rooms.create()!;
    const orch = new Orchestrator(io, rooms, { plan: async () => { throw new Error('boom'); } }, identity as any, settlement);
    expect((await orch.createJob(room, 'x', 1)).ok).toBe(false);
    expect(settlement.releaseEscrow).toHaveBeenCalledTimes(1);
  });
});
