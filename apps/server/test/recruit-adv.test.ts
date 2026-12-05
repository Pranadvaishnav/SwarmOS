/** Adversarial regression for AirDrop-style recruitment (DECISIONS #13). Mocked ENS + settlement; real Orchestrator/Recruiter/Scheduler. */
import { describe, expect, it, vi } from 'vitest';
import { schnorr } from '@noble/curves/secp256k1';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { evmAddressFromPubKey } from '@tachibtc/tachi-sdk-ts';
import { providerProofScope, workerProofMessage } from '@swarmos/shared';
import { renderTile } from '@swarmos/compute';
import { Orchestrator } from '../src/orchestrator';
import { RoomManager } from '../src/rooms';
import { DeterministicPlanner } from '../src/planner';
import { SettlementService } from '../src/settlement';
import { Journal } from '../src/journal';

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const mkKey = () => { const priv = schnorr.utils.randomPrivateKey(); const pub = hex(schnorr.getPublicKey(priv)); return { priv, pub, addr: evmAddressFromPubKey(pub).toLowerCase() as `0x${string}` }; };
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const caps = { cores: 4, userAgentClass: 'desktop' as const, benchItersPerMs: 1000, maxConcurrent: 4 };
const PRICE = '1000000000000';

function world(o: { windowMs?: number; recruit?: any; limits?: any; settle?: any; planner?: any } = {}) {
  const emitted: { to: string; ev: string; p: any }[] = [];
  const socks = new Map<string, any>();
  const io: any = { to: (t: string) => ({ emit: (ev: string, p: unknown) => emitted.push({ to: t, ev, p }) }), sockets: { sockets: socks } };
  const sock = (id: string) => { const s = { id, rooms: new Set<string>(), data: {} as any, join(r: string) { this.rooms.add(r); }, leave(r: string) { this.rooms.delete(r); } }; socks.set(id, s); return s; };
  const records: Record<string, string> = {}; const prices: Record<string, string> = {}; const bad = new Map<string, string>();
  let n = 0;
  const identity: any = {
    enabled: true, canIssue: true, parent: 'swarmos.eth', defaultPrice: PRICE,
    issue: vi.fn(async (_l: string, addr: string) => { const name = `dev-${n++}.swarmos.eth`; records[name] = addr; return { name, txHash: '0xabc' }; }),
    resolve: vi.fn(async (name: string) => {
      const b = bad.get(name) ?? bad.get('*'); const addr = records[name];
      return { ensName: name, payoutAddress: addr ?? null, workloads: ['mandelbrot-v1'], price: prices[name] ?? PRICE, endpoint: null, resolvedAt: 0, network: 'sepolia', eligible: !!addr && !b, reason: b, records: {} };
    }),
  };
  let settlement: any;
  if (o.settle) { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swrec-')); settlement = new SettlementService(dir, new Journal(dir), { client: o.settle, deployment: { network: 'x', token: '0x' + '1'.repeat(40), settlement: '0x' + '2'.repeat(40), funder: '0x' + '3'.repeat(40), coordinator: '0x' + '4'.repeat(40) } as any }); }
  const rooms = new RoomManager();
  const orch = new Orchestrator(io, rooms, o.planner ?? new DeterministicPlanner(), identity, settlement, { issueResolveRetryMs: 0, recruitReadyHoldMs: 0, recruit: { windowMs: o.windowMs ?? 5000, ...(o.recruit ?? {}) }, replanDebounceMs: 0, limits: o.limits });
  async function provider(socketId: string, opt: { bench?: number; claim?: `0x${string}`; proofKey?: ReturnType<typeof mkKey> } = {}) {
    sock(socketId);
    const k = mkKey(); const pk = opt.proofKey ?? k;
    const h = orch.providerHello(socketId) as any;
    const payout = opt.claim ?? k.addr;
    const sig = hex(schnorr.sign(createHash('sha256').update(workerProofMessage(providerProofScope(h.providerId), h.nonce, payout), 'utf8').digest(), pk.priv));
    const set = (available = true) => orch.providerSet(socketId, { available, label: 'dev', capabilities: { ...caps, benchItersPerMs: opt.bench ?? 1000 }, payoutAddress: payout, proof: { pubKey: pk.pub, sig } });
    set(true);
    for (let i = 0; i < 50 && !['resolved', 'failed'].includes(orch.registry.get(h.providerId)!.rec.pub.identityStatus); i++) await tick(2);
    return { k, h, id: h.providerId as string, socketId, set };
  }
  const invites = (sid: string) => emitted.filter((e) => e.to === sid && e.ev === 'recruit:invite').map((e) => e.p);
  const ev = (sid: string, name: string) => emitted.filter((e) => e.to === sid && e.ev === name).map((e) => e.p);
  const nameOf = (id: string) => orch.registry.get(id)!.rec.pub.identity!.ensName;
  return { orch, rooms, room: () => rooms.create()!, provider, invites, ev, emitted, identity, records, prices, bad, socks, sock, nameOf };
}
type W = ReturnType<typeof world>;
const start = (w: W, r: any, budget = 5) => w.orch.createJob(r, 'a small quick image', budget, true);
const waitInvite = async (w: W, sid: string) => { for (let i = 0; i < 100 && !w.invites(sid).length; i++) await tick(2); return w.invites(sid)[0]; };
const assigned = (w: W, sid: string) => w.emitted.filter((e) => e.to === sid && e.ev === 'task:assigned').map((e) => e.p);
const complete = (w: W, r: any, id: string, sid: string) => {
  const rec = r.workers.get(id); let n = 0;
  if (!rec) return 0;
  for (const a of assigned(w, sid)) if (r.job.sched.activeFor(id)) { w.orch.handleCompletion(r, rec, a.assignmentId, 1, renderTile(a.spec, a.rect).buffer as ArrayBuffer); n++; }
  return n;
};
const driveToEnd = async (w: W, r: any, ps: { id: string; socketId: string }[]) => { for (let i = 0; i < 100 && ['running', 'recruiting'].includes(r.job.pub.state); i++) { for (const p of ps) complete(w, r, p.id, p.socketId); await tick(1); } };

describe('R1 spoofed / replayed / late acceptance', () => {
  it('only the invited socket can respond: other provider, owner socket, room worker, unknown socket -> no side effects', async () => {
    const w = world(); const r = w.room();
    const a = await w.provider('sa'); await w.provider('sb');
    r.workers.set('rw', { pub: { workerId: 'rw', label: 'rw', sharing: false, capabilities: caps, identity: null, identityStatus: 'none', activeTasks: 0, tilesCompleted: 0, earned: '0' }, socketId: 'srw', sessionToken: 't', lastSeen: 0 });
    w.sock('sowner');
    const j = start(w, r); const inv = await waitInvite(w, 'sa');
    for (const s of ['sb', 'sowner', 'srw', 'nobody', '']) expect(w.orch.providerRespond(s, inv.invitationId, true), s).toMatchObject({ ok: false });
    expect(w.orch.recruiter.pub(inv.invitationId)!.state).toBe('pending');
    expect(w.orch.registry.get(a.id)!.status).toBe('invited'); expect(r.workers.has(a.id)).toBe(false);
    expect(w.orch.providerRespond('sa', inv.invitationId, true)).toEqual({ ok: true, state: 'accepted' });
    const ib = await waitInvite(w, 'sb'); w.orch.providerRespond('sb', ib.invitationId, false);
    await j;
  });
  it('double accept / accept-after-decline / accept-after-join are errors with no extra membership', async () => {
    const w = world(); const r = w.room(); const a = await w.provider('sa');
    const j = start(w, r); const inv = await waitInvite(w, 'sa');
    expect(w.orch.providerRespond('sa', inv.invitationId, true).ok).toBe(true);
    for (let i = 0; i < 5; i++) expect(w.orch.providerRespond('sa', inv.invitationId, true).ok).toBe(false);
    expect((await j).ok).toBe(true);
    expect(w.orch.providerRespond('sa', inv.invitationId, true).ok).toBe(false);
    expect([...r.workers.keys()].filter((x) => x === a.id)).toHaveLength(1);
    expect(w.ev('sa', 'recruit:confirmed')).toHaveLength(1);
  });
  it('accept after expiry and after cancel is rejected; provider returns to idle', async () => {
    const w = world({ windowMs: 40 }); const r = w.room(); const a = await w.provider('sa');
    const j = start(w, r); const inv = await waitInvite(w, 'sa');
    await tick(80);
    expect(w.orch.providerRespond('sa', inv.invitationId, true)).toMatchObject({ ok: false });
    expect(w.orch.recruiter.pub(inv.invitationId)!.state).toBe('expired');
    expect(w.orch.registry.get(a.id)!.status).toBe('idle'); expect((await j).ok).toBe(false); expect(r.workers.has(a.id)).toBe(false);
    const w2 = world(); const r2 = w2.room(); await w2.provider('sa');
    const j2 = start(w2, r2); const inv2 = await waitInvite(w2, 'sa');
    w2.orch.cancelJob(r2);
    expect(w2.orch.providerRespond('sa', inv2.invitationId, true)).toMatchObject({ ok: false }); await j2;
  });
  it('provider turning availability off while reserved (accepted, ENS re-verify pending) is never joined', async () => {
    const w = world(); const r = w.room(); const a = await w.provider('sa');
    const j = start(w, r); const inv = await waitInvite(w, 'sa');
    w.orch.providerRespond('sa', inv.invitationId, true);
    a.set(false); // same tick: before joinAccepted resumes
    expect((await j).ok).toBe(false);
    expect(r.workers.has(a.id)).toBe(false); expect(assigned(w, 'sa')).toHaveLength(0);
  });
});

describe('R2 flooding, races, cross-room', () => {
  it('provider receives <= perProviderPerMin invitations even if many owners/rooms hammer it', async () => {
    const w = world({ windowMs: 5, recruit: { perProviderPerMin: 3, globalPerMin: 1000 }, limits: { globalMax: 100, perRoomMax: 100 } });
    const a = await w.provider('sa');
    for (let i = 0; i < 12; i++) { const r = w.room(); await start(w, r); }
    expect(w.invites('sa').length).toBeLessThanOrEqual(3);
    expect(w.orch.registry.get(a.id)!.status).toBe('idle');
  });
  it('global invite cap holds across many providers', async () => {
    const w = world({ windowMs: 5, recruit: { globalPerMin: 4 }, limits: { globalMax: 100 } });
    for (let i = 0; i < 8; i++) await w.provider('s' + i);
    for (let i = 0; i < 3; i++) await start(w, w.room());
    expect(w.emitted.filter((e) => e.ev === 'recruit:invite').length).toBeLessThanOrEqual(4);
  });
  it('owner create/cancel loop is bounded by the per-room job limit (not by provider invites)', async () => {
    const w = world({ windowMs: 5, limits: { perRoomMax: 2, globalMax: 99 } }); await w.provider('sa'); const r = w.room();
    let ok = 0, lim = 0;
    for (let i = 0; i < 5; i++) { const x = start(w, r); await tick(2); w.orch.cancelJob(r); const res = await x; if ((res as any).error?.includes('rate limit')) lim++; else ok++; }
    expect(lim).toBeGreaterThanOrEqual(3);
  });
  it('two owners racing for one provider: exactly one invitation, one membership', async () => {
    const w = world(); const r1 = w.room(), r2 = w.room(); const a = await w.provider('sa');
    const j1 = start(w, r1), j2 = start(w, r2);
    await tick(20);
    expect(w.invites('sa')).toHaveLength(1);
    const inv = w.invites('sa')[0]; w.orch.providerRespond('sa', inv.invitationId, true);
    await Promise.all([j1, j2]);
    const members = [r1, r2].filter((r) => r.workers.has(a.id));
    expect(members).toHaveLength(1); expect(w.orch.registry.get(a.id)!.roomId).toBe(members[0].id);
    expect(w.socks.get('sa').data.roomId).toBe(members[0].id);
  });
  it('accepted invite joins only the inviting room; provider has no way to name a room/job (respond takes invitationId only)', async () => {
    const w = world(); const rA = w.room(), rB = w.room(); const a = await w.provider('sa');
    const j = start(w, rA); const inv = await waitInvite(w, 'sa');
    expect(inv).not.toHaveProperty('roomId');
    w.orch.providerRespond('sa', inv.invitationId, true); await j;
    expect(rA.workers.has(a.id)).toBe(true); expect(rB.workers.has(a.id)).toBe(false);
    expect(w.socks.get('sa').rooms.has(rB.id)).toBe(false);
    // a second owner cannot invite or steal a busy provider
    await start(w, rB); expect(w.invites('sa')).toHaveLength(1); expect(rB.workers.has(a.id)).toBe(false);
  });
});

describe('R3 identity: mismatched key, forged data, ENS changes, money', () => {
  it('proof signed by a different key than the claimed payout address -> ineligible, never invited', async () => {
    const w = world(); const r = w.room();
    const victim = mkKey(); const evil = mkKey();
    const p = await w.provider('sa', { claim: victim.addr, proofKey: evil });
    expect(w.orch.registry.public(w.orch.registry.get(p.id)!).eligible).toBe(false);
    await start(w, r); expect(w.invites('sa')).toHaveLength(0); expect(r.workers.has(p.id)).toBe(false);
  });
  it('claimed payout address cannot be injected: recruit payout is the ENS-resolved, proven address', async () => {
    const w = world(); const r = w.room(); const a = await w.provider('sa');
    const j = start(w, r); const inv = await waitInvite(w, 'sa'); w.orch.providerRespond('sa', inv.invitationId, true); await j;
    complete(w, r, a.id, 'sa');
    expect(r.job!.payees.get(a.id)!.recipient.toLowerCase()).toBe(a.k.addr);
  });
  it('ENS price raised above the job max between invite and accept: joins but gets no tiles and no payee; others unaffected', async () => {
    const w = world(); const r = w.room(); const a = await w.provider('sa'); const b = await w.provider('sb');
    const j = start(w, r); const ia = await waitInvite(w, 'sa'); const ib = await waitInvite(w, 'sb');
    w.prices[w.nameOf(a.id)] = '900000000000000000000'; // ENS record changed after planning
    w.orch.providerRespond('sa', ia.invitationId, true); w.orch.providerRespond('sb', ib.invitationId, true);
    expect((await j).ok).toBe(true);
    expect(r.job!.sched!.activeFor(a.id)).toBe(0); expect(assigned(w, 'sa')).toHaveLength(0);
    await driveToEnd(w, r, [a, b]);
    expect(r.job!.payees.has(a.id)).toBe(false); expect(r.job!.spent).toBeLessThanOrEqual(r.job!.budget);
  });
  it('workload record revoked between invite and accept: no membership, no tiles', async () => {
    const w = world(); const r = w.room(); const a = await w.provider('sa');
    const j = start(w, r); const inv = await waitInvite(w, 'sa');
    w.bad.set(w.nameOf(a.id), 'workload revoked'); w.orch.providerRespond('sa', inv.invitationId, true);
    expect((await j).ok).toBe(false); expect(r.workers.has(a.id)).toBe(false); expect(assigned(w, 'sa')).toHaveLength(0);
  });
  it('ENS payout re-pointed between invite and accept -> proof mismatch, refused', async () => {
    const w = world(); const r = w.room(); const a = await w.provider('sa');
    const j = start(w, r); const inv = await waitInvite(w, 'sa');
    w.records[w.nameOf(a.id)] = mkKey().addr; w.orch.providerRespond('sa', inv.invitationId, true);
    expect((await j).ok).toBe(false); expect(r.workers.has(a.id)).toBe(false);
  });
  it('inflated bench/maxConcurrent only affect scheduling share; pay = accepted tiles x ENS price; total <= budget; acceptance alone pays 0', async () => {
    const w = world(); const r = w.room(); const a = await w.provider('sa', { bench: 1e7 }); const b = await w.provider('sb', { bench: 1 });
    const j = start(w, r, 1); for (const s of ['sa', 'sb']) { const i = await waitInvite(w, s); w.orch.providerRespond(s, i.invitationId, true); } await j;
    expect(r.job!.payees.size).toBe(0); expect(r.job!.spent).toBe(0n);
    await driveToEnd(w, r, [a, b]);
    expect(r.job!.spent).toBeLessThanOrEqual(r.job!.budget);
    const tiles = r.job!.pub.acceptedTiles; expect(tiles).toBe(r.job!.pub.totalTiles);
    expect([...r.job!.payees.values()].reduce((s, p) => s + p.amount, 0n)).toBe(r.job!.spent);
  });
  it('backfill/recruit with a pricier ENS record than any planned worker never receives tiles (worst-case uses max admissible price)', async () => {
    const w = world(); const r = w.room(); w.prices['dev-1.swarmos.eth'] = '500000000000000000'; // 2nd provider's ENS price
    const a = await w.provider('sa'); const b = await w.provider('sb'); expect(w.nameOf(b.id)).toBe('dev-1.swarmos.eth');
    void 0; // b is eligible but > budget by itself -> excluded at selection
    const j = start(w, r, 0.001); const ia = await waitInvite(w, 'sa'); w.orch.providerRespond('sa', ia.invitationId, true); await tick(5);
        const res = await j;
    expect(w.invites('sb')).toHaveLength(0);
    if (res.ok) { await driveToEnd(w, r, [a, b]); expect(r.job!.spent).toBeLessThanOrEqual(r.job!.budget); expect(r.job!.payees.has(b.id)).toBe(false); }
  });
});

describe('R4 disconnects and release', () => {
  const settleClient = () => ({
    openJob: vi.fn(async () => ({ txHash: '0xopen', explorerUrl: '', status: 'confirmed' })),
    payout: vi.fn(async () => ({ txHash: '0xpay', explorerUrl: '', status: 'confirmed' })),
    finalizeJob: vi.fn(async () => ({ txHash: '0xfin' })),
    getJob: vi.fn(async () => ({ exists: true, open: true })), simulatePayout: vi.fn(async () => null),
    allowance: vi.fn(async () => 10n ** 30n), balanceOf: vi.fn(async () => 10n ** 30n),
  });
  it('disconnect while accepted-not-joined: invitation cancelled, no membership, registry entry gone', async () => {
    const w = world(); const r = w.room(); const a = await w.provider('sa');
    const j = start(w, r); const inv = await waitInvite(w, 'sa');
    w.orch.providerRespond('sa', inv.invitationId, true); w.orch.providerGone('sa');
    expect((await j).ok).toBe(false); expect(r.workers.has(a.id)).toBe(false); expect(w.orch.registry.get(a.id)).toBeUndefined();
  });
  it('disconnect mid-compute then job finishes with the other recruit; leaver is still paid for accepted tiles; escrow finalized once', async () => {
    const client = settleClient();
    const w = world({ settle: client }); const r = w.room(); const a = await w.provider('sa'); const b = await w.provider('sb');
    const j = start(w, r); for (const s of ['sa', 'sb']) { const i = await waitInvite(w, s); w.orch.providerRespond(s, i.invitationId, true); } await j;
    expect(complete(w, r, a.id, 'sa')).toBeGreaterThan(0);
    w.orch.workerLeft(r, r.workers.get(a.id)!); w.orch.providerGone('sa');
    await tick(5); await driveToEnd(w, r, [b]); await tick(40);
    expect(r.job!.pub.state).toBe('completed');
    expect(client.finalizeJob).toHaveBeenCalledTimes(1);
    const ids = client.payout.mock.calls.map((c: any) => c[0].receiptId);
    expect(new Set(ids).size).toBe(ids.length); expect(ids.some((x: string) => x.endsWith(':' + a.id))).toBe(true);
    expect(w.orch.registry.get(b.id)!.status).toBe('idle');
  });
  it('disconnect while settling: payout still sent to the snapshot recipient; release does not throw; provider entry removed', async () => {
    let release!: (v: unknown) => void;
    const client: any = settleClient(); client.payout = vi.fn(() => new Promise((rs) => { release = rs; }));
    const w = world({ settle: client }); const r = w.room(); const a = await w.provider('sa');
    const j = start(w, r); const inv = await waitInvite(w, 'sa'); w.orch.providerRespond('sa', inv.invitationId, true); await j;
    await driveToEnd(w, r, [a]); await tick(20);
    expect(r.job!.pub.state).toBe('settling');
    w.orch.workerLeft(r, r.workers.get(a.id)!); w.orch.providerGone('sa');
    release({ txHash: '0xok', explorerUrl: '' }); await tick(30);
    expect(client.payout).toHaveBeenCalledTimes(1); expect(client.payout.mock.calls[0][0].recipient.toLowerCase()).toBe(a.k.addr);
    expect(r.job!.pub.state).toBe('completed'); expect(client.finalizeJob).toHaveBeenCalledTimes(1);
  });
  it('after release: provider is idle, socket cleared, receives no more tasks, session token cannot re-enter the room, can be recruited again', async () => {
    const w = world(); const r = w.room(); const a = await w.provider('sa');
    const j = start(w, r); const inv = await waitInvite(w, 'sa'); w.orch.providerRespond('sa', inv.invitationId, true); await j;
    const tok = w.ev('sa', 'recruit:confirmed')[0].sessionToken;
    await driveToEnd(w, r, [a]); await tick(5);
    expect(w.orch.registry.get(a.id)!.status).toBe('idle'); expect(w.socks.get('sa').data.roomId).toBeUndefined();
    const before = assigned(w, 'sa').length; w.orch.pump(r); await tick(5); expect(assigned(w, 'sa').length).toBe(before);
    expect(w.rooms.addWorker(r, 'sx', tok)!.pub.workerId).not.toBe(a.id); // stale session token must not resurrect the recruit
    const r2 = w.room(); const j2 = start(w, r2); for (let i = 0; i < 100 && w.invites('sa').length < 2; i++) await tick(2); expect(w.invites('sa')).toHaveLength(2); const inv2 = w.invites('sa')[1];
    w.orch.providerRespond('sa', inv2.invitationId, true); await j2; expect(r2.workers.has(a.id)).toBe(true);
  });
  it('cancel while running (no settlement) releases recruits', async () => {
    const w = world(); const r = w.room(); const a = await w.provider('sa');
    const j = start(w, r); const inv = await waitInvite(w, 'sa'); w.orch.providerRespond('sa', inv.invitationId, true); await j;
    w.orch.cancelJob(r);
    expect(w.orch.registry.get(a.id)!.status).toBe('idle'); expect(r.workers.has(a.id)).toBe(false);
  });
});

describe('R5 directory / log information leaks', () => {
  it('ProviderPublic, invitations and every owner-visible emit contain no socket id, nonce, key proof or session token', async () => {
    const w = world(); const r = w.room(); const a = await w.provider('SOCKETID-LEAKCHECK-1');
    const j = start(w, r); const inv = await waitInvite(w, 'SOCKETID-LEAKCHECK-1'); w.orch.providerRespond('SOCKETID-LEAKCHECK-1', inv.invitationId, true); await j;
    const secrets = [a.h.nonce, a.k.pub, 'SOCKETID-LEAKCHECK-1', w.ev('SOCKETID-LEAKCHECK-1', 'recruit:confirmed')[0].sessionToken, r.ownerToken];
    const pub = JSON.stringify(w.orch.registry.directory()) + JSON.stringify(w.orch.registry.public(w.orch.registry.get(a.id)!));
    for (const s of secrets) expect(pub).not.toContain(s);
    const visible = w.emitted.filter((e) => !e.to.startsWith('SOCKETID')).map((e) => JSON.stringify([e.ev, e.p instanceof ArrayBuffer ? '' : e.p])).join('\n') + JSON.stringify(r.log) + JSON.stringify(w.rooms.state(r));
    for (const s of secrets.slice(0, 4)) expect(visible, String(s).slice(0, 12)).not.toContain(s);
    expect(Object.keys(w.orch.registry.directory()[0]).sort()).toEqual(['benchItersPerMs', 'deviceClass', 'eligible', 'ensName', 'identityStatus', 'label', 'lastSeen', 'maxConcurrent', 'payoutAddress', 'price', 'providerId', 'status']);
  });
  it('unavailable (opted-out) providers are not in the directory', async () => {
    const w = world(); const a = await w.provider('sa'); a.set(false);
    expect(w.orch.registry.directory()).toHaveLength(0);
  });
});
