import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { JobPlan, ResolvedIdentity, WorkerPublic } from '@swarmos/shared';
import { renderTile } from '@swarmos/compute';
import { JobTelemetry } from '../src/telemetry';
import { Orchestrator } from '../src/orchestrator';
import { RoomManager, type WorkerRec } from '../src/rooms';
import { SettlementService } from '../src/settlement';
import { Journal } from '../src/journal';
import type { IdentityService } from '../src/identity';

describe('JobTelemetry (fake clock)', () => {
  const mk = () => { let t = 1000; const tel = new JobTelemetry(() => t); return { tel, adv: (ms: number) => { t += ms; } }; };

  it('emits nothing that was not measured', () => {
    const { tel, adv } = mk();
    expect(tel.phases()).toEqual({});
    adv(50); tel.start('plan'); // open span: not finished, not reported
    expect(tel.phases()).toEqual({});
    expect(tel.contributions()).toEqual([]);
  });

  it('computes phase durations from spans, units and completion', async () => {
    const { tel, adv } = mk();
    tel.start('plan'); adv(30); tel.end('plan');
    tel.start('recruit'); adv(400); tel.end('recruit');
    await tel.timed('ensVerify', async () => { adv(120); });
    await tel.timed('ensVerify', async () => { adv(80); });
    tel.start('escrow'); adv(700); tel.end('escrow');
    tel.assigned('a1', 'w1'); adv(10); tel.assigned('a2', 'w1');
    adv(100); const r1 = tel.clock(); adv(5); tel.accepted({ assignmentId: 'a1', workerId: 'w1', ensName: 'w1.eth', selfReportedMs: 40, ops: 1000, receivedAt: r1, verifyMs: 5 });
    adv(20); const r2 = tel.clock(); adv(3); tel.accepted({ assignmentId: 'a2', workerId: 'w1', ensName: 'w1.eth', selfReportedMs: 50, ops: 500, receivedAt: r2, verifyMs: 3 });
    tel.completed(); adv(10);
    tel.start('settle'); adv(900); tel.end('settle');
    const p = tel.phases();
    expect(p.planMs).toBe(30); expect(p.recruitMs).toBe(400); expect(p.ensVerifyMs).toBe(200); expect(p.escrowMs).toBe(700);
    expect(p.verifyMs).toBe(8); expect(p.settleMs).toBe(900);
    // first assign at t0+30+400+200+700; last accept 10+100+5+20+3 later
    expect(p.computeMs).toBe(10 + 100 + 5 + 20 + 3);
    expect(p.totalMs).toBe(30 + 400 + 200 + 700 + 138); // frozen at completed()
    const [c] = tel.contributions();
    expect(c).toMatchObject({ workerId: 'w1', ensName: 'w1.eth', verifiedUnits: 2, verifiedOps: 1500, selfReportedComputeMs: 90, earned: '0' });
    // a1: received 110 ms after its assignment, minus 40 self-reported = 70; a2: assigned 10 ms later, received at +135, so 125 - 50 = 75
    expect(c.overheadMs).toBe(70 + 75);
  });

  it('revoked or unknown assignments do not produce overhead or units; earned only from confirmed payouts', () => {
    const { tel, adv } = mk();
    tel.assigned('a1', 'w1'); tel.revoked('a1'); adv(10);
    tel.accepted({ assignmentId: 'a1', workerId: 'w1', ensName: null, selfReportedMs: 1, ops: 1, receivedAt: tel.clock(), verifyMs: 0 });
    const [c] = tel.contributions();
    expect(c.overheadMs).toBe(0); expect(c.ensName).toBeNull();
    tel.paid('w1', 7n); tel.paid('ghost', 9n);
    expect(tel.contributions().map((x) => x.earned)).toEqual(['7']);
  });
});

describe('orchestrator telemetry end to end (mock ENS + settlement)', () => {
  const spec = { workload: 'mandelbrot-v1', width: 64, height: 64, centerRe: -0.5, centerIm: 0, span: 3, maxIter: 50, palette: 'ice', tileSize: 32 } as const; // 4 tiles
  const ADDR = ('0x' + 'b'.repeat(40)) as `0x${string}`;
  const idn: ResolvedIdentity = { ensName: 'w.swarmos.eth', payoutAddress: ADDR, workloads: ['mandelbrot-v1'], price: '1000000000000', endpoint: null, resolvedAt: 0, network: 'sepolia', eligible: true, records: {} };
  it('populates phases, contributions and a settlement summary with a separate refund', async () => {
    const emitted: any[] = [];
    const io: any = { to: (t: string) => ({ emit: (ev: string, ...a: unknown[]) => emitted.push({ t, ev, a }) }) };
    const rooms = new RoomManager(); const room = rooms.create()!;
    const client: any = {
      openJob: vi.fn(async () => ({ txHash: '0xopen' })), payout: vi.fn(async () => ({ txHash: '0xpay', explorerUrl: '' })),
      finalizeJob: vi.fn(async () => ({ txHash: '0xfin' })), getJob: vi.fn(async () => ({ budget: 1000n, spent: 400n, open: false, exists: true })),
      receiptUsed: vi.fn(async () => false), allowance: vi.fn(async () => 10n ** 30n), balanceOf: vi.fn(async () => 10n ** 30n),
    };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swtel-'));
    const settlement = new SettlementService(dir, new Journal(dir), { client, deployment: { network: 'x', token: ADDR, settlement: ADDR, funder: ADDR, coordinator: ADDR } });
    const ids = { enabled: true, canIssue: false, parent: 'swarmos.eth', defaultPrice: '1000000000000', resolve: vi.fn(async () => idn) } as unknown as IdentityService;
    const planner = { plan: async (): Promise<JobPlan> => ({ spec: { ...spec }, budget: '0', strategy: 'balanced', summary: 's', planner: 'deterministic', allocations: [{ workerId: 'w', ensName: idn.ensName, weight: 1, rationale: 'r' }] }) };
    const orch = new Orchestrator(io, rooms, planner, ids, settlement, {});
    const pub: WorkerPublic = { workerId: 'w', label: 'w', sharing: true, capabilities: { cores: 4, userAgentClass: 'desktop', benchItersPerMs: 100, maxConcurrent: 4 }, identity: idn, identityStatus: 'resolved', activeTasks: 0, tilesCompleted: 0, earned: '0' };
    const w: WorkerRec = { pub, socketId: 's-w', sessionToken: 't', lastSeen: 0 }; room.workers.set('w', w);
    expect((await orch.createJob(room, 'x', 1, false)).ok).toBe(true);
    for (const e of emitted.filter((e) => e.ev === 'task:assigned')) { const a = e.a[0]; orch.handleCompletion(room, w, a.assignmentId, 3, renderTile(a.spec, a.rect).buffer as ArrayBuffer); }
    await new Promise((r) => setTimeout(r, 30));
    const j = room.job!.pub;
    expect(j.state).toBe('completed');
    const ph = j.metrics!.phases!;
    expect(ph.planMs).toBeGreaterThanOrEqual(0); expect(ph.ensVerifyMs).toBeGreaterThanOrEqual(0); expect(ph.totalMs).toBeGreaterThanOrEqual(0);
    expect(ph.verifyMs).toBeDefined(); expect(ph.settleMs).toBeDefined(); expect(ph.escrowMs).toBeDefined();
    expect(ph.recruitMs).toBeUndefined(); // recruit:false: never measured, so absent
    const c = j.metrics!.contributions!;
    expect(c).toHaveLength(1); expect(c[0]).toMatchObject({ workerId: 'w', ensName: 'w.swarmos.eth', verifiedUnits: 4, selfReportedComputeMs: 12 });
    expect(c[0].verifiedOps).toBeGreaterThan(0); expect(c[0].earned).toBe(room.job!.spent.toString());
    expect(j.settlement).toMatchObject({ state: 'settled', escrowTx: '0xopen', refundTx: '0xfin', refundAmount: '600', paidTotal: room.job!.spent.toString() });
  });
});
