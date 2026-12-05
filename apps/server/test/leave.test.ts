/** worker:leave semantics: in-flight revoked + reassigned, verified units paid, nothing in flight paid, recruit released. */
import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WorkerLeaveSchema } from '@swarmos/shared';
import type { JobPlan, ResolvedIdentity, WorkerPublic } from '@swarmos/shared';
import { renderTile } from '@swarmos/compute';
import { Orchestrator } from '../src/orchestrator';
import { RoomManager, type WorkerRec } from '../src/rooms';
import { SettlementService } from '../src/settlement';
import { Journal } from '../src/journal';
import { costOf } from '../src/pricing';
import type { IdentityService } from '../src/identity';

const spec = { workload: 'mandelbrot-v1', width: 128, height: 128, centerRe: -0.5, centerIm: 0, span: 3, maxIter: 100, palette: 'ice', tileSize: 32 } as const; // 16 tiles
const ADDR = (c: string) => ('0x' + c.repeat(40)) as `0x${string}`;
const PRICE = '1000000000000';
const idn = (name: string, a: `0x${string}`): ResolvedIdentity => ({ ensName: name, payoutAddress: a, workloads: ['mandelbrot-v1'], price: PRICE, endpoint: null, resolvedAt: 0, network: 'sepolia', eligible: true, records: {} });

function harness() {
  const emitted: { to: string; ev: string; a: any[] }[] = [];
  const io: any = { to: (t: string) => ({ emit: (ev: string, ...a: unknown[]) => emitted.push({ to: t, ev, a }) }) };
  const rooms = new RoomManager(); const room = rooms.create()!;
  const client: any = {
    openJob: vi.fn(async () => ({ txHash: '0xopen' })), payout: vi.fn(async (p: any) => ({ txHash: '0xpay-' + p.receiptId.slice(-4), explorerUrl: '' })),
    finalizeJob: vi.fn(async () => ({ txHash: '0xfin' })), getJob: vi.fn(async () => ({ budget: 1n, spent: 1n, open: false, exists: true })),
    receiptUsed: vi.fn(async () => false), allowance: vi.fn(async () => 10n ** 30n), balanceOf: vi.fn(async () => 10n ** 30n),
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swleave-'));
  const settlement = new SettlementService(dir, new Journal(dir), { client, deployment: { network: 'x', token: ADDR('1'), settlement: ADDR('2'), funder: ADDR('3'), coordinator: ADDR('4') } });
  const records: Record<string, ResolvedIdentity> = {};
  const ids = { enabled: true, canIssue: false, parent: 'swarmos.eth', defaultPrice: PRICE, resolve: vi.fn(async (n: string) => records[n]) } as unknown as IdentityService;
  const planner = { plan: async (): Promise<JobPlan> => ({ spec: { ...spec }, budget: '0', strategy: 'balanced', summary: 's', planner: 'deterministic', allocations: [...room.workers.keys()].map((id) => ({ workerId: id, ensName: id, weight: 0.5, rationale: 'r' })) }) };
  const orch = new Orchestrator(io, rooms, planner, ids, settlement, { replanDebounceMs: 0 });
  const add = (id: string, a: `0x${string}`) => {
    const identity = idn(id + '.swarmos.eth', a); records[identity.ensName] = identity;
    const pub: WorkerPublic = { workerId: id, label: id, sharing: true, capabilities: { cores: 4, userAgentClass: 'desktop', benchItersPerMs: 100, maxConcurrent: 4 }, identity, identityStatus: 'resolved', activeTasks: 0, tilesCompleted: 0, earned: '0' };
    const w: WorkerRec = { pub, socketId: 's-' + id, sessionToken: 'tok-' + id, lastSeen: 0 }; room.workers.set(id, w); return w;
  };
  const assigns = (id: string) => emitted.filter((e) => e.to === 's-' + id && e.ev === 'task:assigned').map((e) => e.a[0]);
  const complete = (w: WorkerRec, a: any) => orch.handleCompletion(room, w, a.assignmentId, 5, renderTile(a.spec, a.rect).buffer as ArrayBuffer);
  return { emitted, room, orch, add, assigns, complete, client };
}

describe('worker:leave', () => {
  it('schema accepts an empty object / short reason and rejects unknown keys', () => {
    expect(WorkerLeaveSchema.safeParse({}).success).toBe(true);
    expect(WorkerLeaveSchema.safeParse({ reason: 'battery' }).success).toBe(true);
    expect(WorkerLeaveSchema.safeParse({ code: 'x' }).success).toBe(false);
  });

  it('leaving mid-job: job completes on the remaining worker; leaver paid only for accepted units; stale completion rejected', async () => {
    const h = harness();
    const a = h.add('a', ADDR('a')), b = h.add('b', ADDR('b'));
    expect((await h.orch.createJob(h.room, 'x', 1, false)).ok).toBe(true);
    const aAssigned = h.assigns('a');
    expect(aAssigned.length).toBeGreaterThanOrEqual(2);
    const [done1, done2] = aAssigned;
    h.complete(a, done1); h.complete(a, done2); // pump hands a replacement units: those are in flight too
    const inflight = h.assigns('a').filter((x) => x !== done1 && x !== done2);
    expect(inflight.length).toBe(4);
    h.orch.leaveJob(h.room, a);
    // a's in-flight units were revoked through the normal path and told to the worker
    expect(h.emitted.filter((e) => e.to === 's-a' && e.ev === 'task:reassigned').length).toBe(inflight.length);
    expect(h.room.job!.sched!.activeFor('a')).toBe(0);
    expect(a.pub.sharing).toBe(false);
    // stale completion after leave: rejected, nothing accrues
    const spentBefore = h.room.job!.spent;
    for (const s of inflight) h.complete(a, s);
    expect(h.emitted.filter((e) => e.to === 's-a' && e.ev === 'task:rejected' && e.a[0].reason === 'stale').length).toBe(inflight.length);
    expect(h.room.job!.spent).toBe(spentBefore);
    // b finishes everything else
    for (let i = 0; i < 40 && h.room.job!.pub.state === 'running'; i++) for (const s of h.assigns('b')) { try { h.complete(b, s); } catch { /* done */ } }
    await new Promise((r) => setTimeout(r, 30));
    expect(h.room.job!.pub.acceptedTiles).toBe(16);
    expect(h.room.job!.sched!.tasks.get(done1.taskId)!.workerId).toBe('a'); // a's verified unit stayed with a
    const pays = h.client.payout.mock.calls.map((c: any[]) => c[0]);
    const pa = pays.find((p: any) => p.receiptId.endsWith(':a'));
    const rect = (x: any) => x.rect;
    expect(pa.amount).toBe(costOf(spec as any, [rect(done1), rect(done2)], BigInt(PRICE)));
    expect(pays.some((p: any) => p.receiptId.endsWith(':b'))).toBe(true);
    // contributions show a with exactly 2 verified units
    expect(h.room.job!.pub.metrics!.contributions!.find((c) => c.workerId === 'a')!.verifiedUnits).toBe(2);
  });

  it('leaving with nothing verified: nothing paid to the leaver', async () => {
    const h = harness();
    const a = h.add('a', ADDR('a')), b = h.add('b', ADDR('b'));
    await h.orch.createJob(h.room, 'x', 1, false);
    h.orch.leaveJob(h.room, a);
    for (let i = 0; i < 40 && h.room.job!.pub.state === 'running'; i++) for (const s of h.assigns('b')) { try { h.complete(b, s); } catch { /* done */ } }
    await new Promise((r) => setTimeout(r, 30));
    expect(h.room.job!.pub.acceptedTiles).toBe(16);
    expect(h.client.payout.mock.calls.map((c: any[]) => c[0].receiptId)).toEqual([expect.stringMatching(/:b$/)]);
    expect(h.room.job!.payees.has('a')).toBe(false);
  });
});
