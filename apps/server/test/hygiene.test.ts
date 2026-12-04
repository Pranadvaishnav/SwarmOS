import { describe, expect, it, vi } from 'vitest';
import { Orchestrator } from '../src/orchestrator';
import { RoomManager } from '../src/rooms';
import { DeterministicPlanner } from '../src/planner';
import { IssueLimiter } from '../src/jobLimits';

const io: any = { to: () => ({ emit: () => {} }) };
const MIN = 60_000;

describe('P9 room GC', () => {
  const mk = () => { const rooms = new RoomManager(); return { rooms, a: rooms.create()!, b: rooms.create()! }; };
  it('evicts only idle rooms after the TTL; connected rooms are kept and the clock resets', () => {
    const { rooms, a, b } = mk();
    const sockets = (id: string) => (id === b.id ? 1 : 0);
    expect(rooms.sweep(sockets, () => false, 15 * MIN, 0)).toHaveLength(0);
    expect(rooms.sweep(sockets, () => false, 15 * MIN, 14 * MIN)).toHaveLength(0);
    const gone = rooms.sweep(sockets, () => false, 15 * MIN, 16 * MIN);
    expect(gone.map((r) => r.id)).toEqual([a.id]);
    expect(rooms.get(a.id)).toBeUndefined(); expect(rooms.get(b.id)).toBeDefined();
  });
  it('never evicts a busy room (job/settlement), and idle clock restarts after it is no longer busy', () => {
    const { rooms, a } = mk();
    let busy = true;
    rooms.sweep(() => 0, () => busy, 15 * MIN, 0);
    expect(rooms.sweep(() => 0, () => busy, 15 * MIN, 60 * MIN)).toHaveLength(0);
    busy = false;
    expect(rooms.sweep(() => 0, () => busy, 15 * MIN, 61 * MIN)).toHaveLength(0); // clock starts now
    expect(rooms.sweep(() => 0, () => busy, 15 * MIN, 77 * MIN).map((r) => r.id)).toContain(a.id);
  });
  it('orchestrator.isBusy covers running jobs and in-flight settlement', async () => {
    const rooms = new RoomManager(); const room = rooms.create()!;
    const orch = new Orchestrator(io, rooms, new DeterministicPlanner());
    expect(orch.isBusy(room)).toBe(false);
    await orch.createJob(room, 'small', 1);
    expect(orch.isBusy(room)).toBe(true); // planning/running
    orch.cancelJob(room);
    expect(orch.isBusy(room)).toBe(false);
    (orch as any).settling.add(room.id);
    expect(orch.isBusy(room)).toBe(true);
  });
  it('full registry recovers once idle rooms are evicted', () => {
    const rooms = new RoomManager();
    let n = 0; while (rooms.create()) n++;
    expect(rooms.create()).toBeNull();
    rooms.sweep(() => 0, () => false, 15 * MIN, 0);
    rooms.sweep(() => 0, () => false, 15 * MIN, 16 * MIN);
    expect(n).toBeGreaterThan(0); expect(rooms.create()).not.toBeNull();
  });
});

describe('P10 ENS issuance caps', () => {
  const mkOrch = (issueLimits: any) => {
    const rooms = new RoomManager();
    const issue = vi.fn(async (label: string) => ({ name: `${label}-x.swarmos.eth`, txHash: '0xabc' }));
    const identity: any = {
      enabled: true, canIssue: true, parent: 'swarmos.eth', issue,
      resolve: async (n: string) => ({ ensName: n, payoutAddress: '0x' + '2'.repeat(40), workloads: ['mandelbrot-v1'], price: '5', endpoint: null, resolvedAt: 0, network: 'sepolia', eligible: true, records: {} }),
    };
    const orch = new Orchestrator(io, rooms, new DeterministicPlanner(), identity, undefined, { issueLimits });
    return { rooms, orch, issue };
  };
  const join = (rooms: RoomManager, room: any, n: number) => rooms.addWorker(room, 'sock' + n + Math.random())!;
  const addr = ('0x' + '2'.repeat(40)) as `0x${string}`;

  it('per-room cap: beyond it workers get no name and an honest not-eligible reason', async () => {
    const { rooms, orch, issue } = mkOrch({ perRoomMax: 2, globalMax: 100 });
    const room = rooms.create()!;
    const ws = [1, 2, 3].map((i) => join(rooms, room, i));
    for (const w of ws) await orch.establishIdentity(room, w, { payoutAddress: addr, proofOk: true });
    expect(issue).toHaveBeenCalledTimes(2);
    expect(ws[0].pub.identity?.eligible).toBe(true);
    expect(ws[2].pub.identity?.eligible).toBe(false);
    expect(ws[2].pub.identity?.reason).toContain('issuance limit');
    expect(ws[2].pub.identityStatus).toBe('failed');
  });
  it('global cap spans rooms', async () => {
    const { rooms, orch, issue } = mkOrch({ perRoomMax: 100, globalMax: 2 });
    const r1 = rooms.create()!, r2 = rooms.create()!;
    for (const [r, i] of [[r1, 1], [r1, 2], [r2, 3]] as const) await orch.establishIdentity(r, join(rooms, r, i), { payoutAddress: addr, proofOk: true });
    expect(issue).toHaveBeenCalledTimes(2);
  });
  it('claiming an existing name does not consume an issuance slot', async () => {
    const { rooms, orch, issue } = mkOrch({ perRoomMax: 1, globalMax: 1 });
    const room = rooms.create()!;
    await orch.establishIdentity(room, join(rooms, room, 1), { ensName: 'someone.swarmos.eth', payoutAddress: addr, proofOk: true });
    expect(issue).not.toHaveBeenCalled();
  });
  it('IssueLimiter window slides after an hour', () => {
    let t = 0; const l = new IssueLimiter({ perRoomMax: 100, globalMax: 1, now: () => t });
    expect(l.take('r')).toBe(true); expect(l.take('r')).toBe(false);
    t = 3_600_001; expect(l.take('r')).toBe(true);
  });
});
