import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { WorkerPublic } from '@swarmos/shared';
import { Orchestrator } from '../src/orchestrator';
import { RoomManager, type WorkerRec } from '../src/rooms';
import { AddressIndex } from '../src/addressIndex';
import { DeterministicPlanner } from '../src/planner';

const A = ('0x' + 'a'.repeat(40)) as `0x${string}`; const B = ('0x' + 'b'.repeat(40)) as `0x${string}`;
function setup(dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swidx-'))) {
  const index = new AddressIndex(dir);
  const records: Record<string, string> = {}; let n = 0;
  const identity: any = {
    enabled: true, canIssue: true, parent: 'swarmos.eth', defaultPrice: '1',
    nameFor: (a: string) => index.get(a), remember: (a: string, nm: string) => index.set(a, nm),
    issue: vi.fn(async (_l: string, addr: string) => { const name = `dev-${n++}.swarmos.eth`; records[name] = addr; return { name, txHash: '0x1' }; }),
    resolve: vi.fn(async (name: string) => ({ ensName: name, payoutAddress: records[name] ?? null, workloads: ['mandelbrot-v1'], price: '1', endpoint: null, resolvedAt: 0, network: 'sepolia', eligible: !!records[name], records: {} })),
  };
  const io: any = { to: () => ({ emit: () => {} }) };
  const rooms = new RoomManager(); const room = rooms.create()!;
  const orch = new Orchestrator(io, rooms, new DeterministicPlanner(), identity, undefined, { issueResolveRetryMs: 0 });
  const worker = (id: string): WorkerRec => {
    const pub: WorkerPublic = { workerId: id, label: id, sharing: true, capabilities: { cores: 1, userAgentClass: 'desktop', benchItersPerMs: 100, maxConcurrent: 1 }, identity: null, identityStatus: 'none', activeTasks: 0, tilesCompleted: 0, earned: '0' };
    const w: WorkerRec = { pub, socketId: 's-' + id, sessionToken: id, lastSeen: 0 }; room.workers.set(id, w); return w;
  };
  return { orch, room, identity, records, worker, index, dir };
}
const establish = (s: ReturnType<typeof setup>, w: WorkerRec, addr: `0x${string}`, proofOk = true, ensName?: string) =>
  s.orch.establishIdentity(s.room, w, { payoutAddress: addr, proofOk, ensName });

describe('address -> ENS name reuse', () => {
  it('a proven address that lost its stored name gets the SAME name back (no second mint), even after a restart', async () => {
    const s = setup(); const w1 = s.worker('w1');
    await establish(s, w1, A);
    const first = w1.pub.identity!.ensName;
    expect(s.identity.issue).toHaveBeenCalledTimes(1);
    const w2 = s.worker('w2'); await establish(s, w2, A); // new session, no stored name
    expect(w2.pub.identity!.ensName).toBe(first); expect(s.identity.issue).toHaveBeenCalledTimes(1);
    const s2 = setup(s.dir); s2.records[first] = A; // service restart: index reloaded from disk
    const w3 = s2.worker('w3'); await establish(s2, w3, A);
    expect(w3.pub.identity!.ensName).toBe(first); expect(s2.identity.issue).not.toHaveBeenCalled();
  });
  it('an unproven claim never reuses or mints', async () => {
    const s = setup(); await establish(s, s.worker('w1'), A);
    const w = s.worker('w2'); await establish(s, w, A, false);
    expect(w.pub.identity!.eligible).toBe(false); expect(s.identity.issue).toHaveBeenCalledTimes(1);
  });
  it('a different address never gets another address\'s name; a mismatched ENS payout is refused (and not re-minted)', async () => {
    const s = setup(); const wa = s.worker('wa'); await establish(s, wa, A);
    const name = wa.pub.identity!.ensName;
    const wb = s.worker('wb'); await establish(s, wb, B);
    expect(wb.pub.identity!.ensName).not.toBe(name); expect(s.identity.issue).toHaveBeenCalledTimes(2);
    s.records[name] = B; // ENS now pays someone else: the indexed name for A must be refused
    const wa2 = s.worker('wa2'); await establish(s, wa2, A);
    expect(wa2.pub.identity!.eligible).toBe(false); expect(wa2.pub.identity!.reason).toMatch(/ownership proof/);
    expect(s.identity.issue).toHaveBeenCalledTimes(2);
  });
  it('index keeps the first name for an address', () => {
    const i = new AddressIndex(fs.mkdtempSync(path.join(os.tmpdir(), 'swidx-')));
    i.set(A, 'one.eth'); i.set(A.toUpperCase().replace('0X', '0x') as any, 'two.eth');
    expect(i.get(A)).toBe('one.eth');
  });
});
