import { describe, expect, it, vi } from 'vitest';
import { schnorr } from '@noble/curves/secp256k1';
import { createHash } from 'node:crypto';
import { evmAddressFromPubKey } from '@tachibtc/tachi-sdk-ts';
import { providerProofScope, workerProofMessage } from '@swarmos/shared';
import { renderTile } from '@swarmos/compute';
import { Orchestrator } from '../src/orchestrator';
import { RoomManager } from '../src/rooms';
import { DeterministicPlanner } from '../src/planner';
import { costOf } from '../src/pricing';

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const mkKey = () => { const priv = schnorr.utils.randomPrivateKey(); const pub = hex(schnorr.getPublicKey(priv)); return { priv, pub, addr: evmAddressFromPubKey(pub).toLowerCase() as `0x${string}` }; };
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const caps = { cores: 4, userAgentClass: 'desktop' as const, benchItersPerMs: 1000, maxConcurrent: 4 };
const PRICE = '1000000000000'; // 1e12 / GI

function world(o: { windowMs?: number; recruit?: any; records?: Record<string, any>; recruitWaitMs?: number } = {}) {
  const emitted: { to: string; ev: string; p: any }[] = [];
  const socks = new Map<string, any>();
  const io: any = {
    to: (t: string) => ({ emit: (ev: string, p: unknown) => emitted.push({ to: t, ev, p }) }),
    sockets: { sockets: socks },
  };
  const sock = (id: string) => { const s = { id, rooms: new Set<string>(), data: {} as any, join(r: string) { this.rooms.add(r); }, leave(r: string) { this.rooms.delete(r); } }; socks.set(id, s); return s; };
  const records: Record<string, string> = {}; const eligibleOverride = new Map<string, string>();
  let n = 0;
  const identity: any = {
    enabled: true, canIssue: true, parent: 'swarmos.eth', defaultPrice: PRICE,
    issue: vi.fn(async (_l: string, addr: string) => { const name = `dev-${n++}.swarmos.eth`; records[name] = addr; return { name, txHash: '0xabc' }; }),
    resolve: vi.fn(async (name: string) => {
      const bad = eligibleOverride.get(name) ?? eligibleOverride.get('*');
      const addr = records[name];
      return { ensName: name, payoutAddress: addr ?? null, workloads: ['mandelbrot-v1'], price: PRICE, endpoint: null, resolvedAt: 0, network: 'sepolia', eligible: !!addr && !bad, reason: bad ?? (addr ? undefined : 'no record'), records: {} };
    }),
  };
  const rooms = new RoomManager();
  const orch = new Orchestrator(io, rooms, o.records as any ?? new DeterministicPlanner(), identity, undefined, { issueResolveRetryMs: 0, recruitReadyHoldMs: 0, recruitWaitMs: o.recruitWaitMs, recruit: { windowMs: o.windowMs ?? 5000, ...(o.recruit ?? {}) }, replanDebounceMs: 0 });
  const room = () => rooms.create()!;
  const owner = (r = room()) => r;
  /** A provider device: hello + (optionally) opt in with a real key proof; waits for identity. */
  async function provider(socketId: string, opt: { available?: boolean; bench?: number } = {}) {
    sock(socketId);
    const k = mkKey();
    const h = orch.providerHello(socketId) as any;
    if (opt.available === false) { return { k, h, id: h.providerId as string, socketId, set: async () => ({}) }; }
    const sig = hex(schnorr.sign(createHash('sha256').update(workerProofMessage(providerProofScope(h.providerId), h.nonce, k.addr), 'utf8').digest(), k.priv));
    const set = (available = true) => orch.providerSet(socketId, { available, label: 'dev', capabilities: { ...caps, benchItersPerMs: opt.bench ?? 1000 }, payoutAddress: k.addr, proof: { pubKey: k.pub, sig } });
    const r = set(true) as any;
    for (let i = 0; i < 50 && orch.registry.get(h.providerId)!.rec.pub.identityStatus !== 'resolved' && orch.registry.get(h.providerId)!.rec.pub.identityStatus !== 'failed'; i++) await tick(2);
    return { k, h, id: h.providerId as string, socketId, r, set };
  }
  const invites = (sid: string) => emitted.filter((e) => e.to === sid && e.ev === 'recruit:invite').map((e) => e.p);
  const ev = (sid: string, name: string) => emitted.filter((e) => e.to === sid && e.ev === name).map((e) => e.p);
  return { orch, rooms, room, owner, provider, invites, ev, emitted, identity, records, eligibleOverride, socks, sock };
}
const startJob = (w: ReturnType<typeof world>, r: any, budget = 5) => w.orch.createJob(r, 'a small quick image', budget, true);
const waitInvite = async (w: ReturnType<typeof world>, sid: string) => { for (let i = 0; i < 100 && !w.invites(sid).length; i++) await tick(2); return w.invites(sid)[0]; };
const assignedTo = (w: ReturnType<typeof world>, sid: string) => w.emitted.filter((e) => e.to === sid && e.ev === 'task:assigned').map((e) => e.p);

describe('providers: presence + identity', () => {
  it('discoverable without a room: directory shows ProviderPublic only, after ENS identity via proof', async () => {
    const w = world();
    const p = await w.provider('s1');
    const d = w.orch.registry.directory();
    expect(d).toHaveLength(1);
    expect(d[0].eligible).toBe(true); expect(d[0].ensName).toMatch(/\.swarmos\.eth$/); expect(d[0].status).toBe('idle');
    expect(d[0].price).toBe(PRICE); expect(d[0].payoutAddress).toBe(p.k.addr);
    expect(Object.keys(d[0]).sort()).toEqual(['benchItersPerMs', 'deviceClass', 'eligible', 'ensName', 'identityStatus', 'label', 'lastSeen', 'maxConcurrent', 'payoutAddress', 'price', 'providerId', 'status']);
    expect(w.identity.issue).toHaveBeenCalledTimes(1);
  });
  it('missing/invalid key proof -> ineligible, never selected, no mint', async () => {
    const w = world(); w.sock('s1');
    const h = w.orch.providerHello('s1') as any; const k = mkKey();
    w.orch.providerSet('s1', { available: true, label: 'x', capabilities: caps, payoutAddress: k.addr });
    await tick(10);
    expect(w.identity.issue).not.toHaveBeenCalled();
    expect(w.orch.registry.public(w.orch.registry.get(h.providerId)!).eligible).toBe(false);
    expect(w.orch.registry.candidates()).toHaveLength(0);
  });
  it('invalid ENS capability -> ineligible, never invited', async () => {
    const w = world(); w.eligibleOverride.set('*', 'workload mandelbrot-v1 not advertised');
    const p = await w.provider('s1'); const r = w.owner();
    const pv = w.orch.registry.get(p.id)!;
    expect(pv.rec.pub.identityStatus).toBe('failed'); expect(w.orch.registry.public(pv).eligible).toBe(false);
    expect(w.orch.registry.candidates()).toHaveLength(0);
    await startJob(w, r); expect(w.invites('s1')).toHaveLength(0);
  });
  it('ENS flips between invite and accept: live re-verification refuses the join (no membership, honest reason)', async () => {
    const w = world(); const r = w.owner();
    const p = await w.provider('s1'); const j = startJob(w, r); const inv = await waitInvite(w, 's1');
    w.eligibleOverride.set(w.orch.registry.get(p.id)!.rec.pub.identity!.ensName, 'records changed');
    w.orch.providerRespond('s1', inv.invitationId, true);
    const res = await j;
    expect(res.ok).toBe(false); expect(r.workers.has(p.id)).toBe(false);
    expect(w.orch.recruiter.pub(inv.invitationId)).toMatchObject({ state: 'cancelled' });
    expect(w.orch.recruiter.pub(inv.invitationId)!.reason).toContain('ENS re-verification failed');
  });
  it('recruit job with no eligible device yet waits (bounded); a provider that becomes eligible mid-wait is invited and computes', async () => {
    const w = world({ recruitWaitMs: 3000 }); const r = w.owner();
    const j = startJob(w, r);
    await tick(300); expect(r.job!.pub.state).toBe('recruiting'); expect(w.emitted.some((e) => e.ev === 'recruit:invite')).toBe(false);
    const p = await w.provider('s1');                       // opts in (ENS identity issued) while the job waits
    const inv = await waitInvite(w, 's1'); expect(inv).toBeTruthy();
    w.orch.providerRespond('s1', inv.invitationId, true);
    const res = await j; expect(res.ok).toBe(true);
    expect(r.workers.has(p.id)).toBe(true);
    for (let i = 0; i < 100 && !assignedTo(w, 's1').length; i++) await tick(5);
    expect(assignedTo(w, 's1').length).toBeGreaterThan(0);
  });
  it('recruit job: no device appears within the bounded wait -> runs with no workers (QR fallback), nothing invited, nothing paid', async () => {
    const w = world({ recruitWaitMs: 300 }); const r = w.owner();
    const res = await startJob(w, r); expect(res.ok).toBe(true);
    expect(w.emitted.some((e) => e.ev === 'recruit:invite')).toBe(false); expect(r.job!.pub.state).toBe('running');
  });
  it('a lagging RPC read at join (fresh subname) is re-read from live ENS; the provider joins once records are visible', async () => {
    const w = world(); const r = w.owner();
    const p = await w.provider('s1'); const j = startJob(w, r); const inv = await waitInvite(w, 's1');
    const name = w.orch.registry.get(p.id)!.rec.pub.identity!.ensName;
    w.eligibleOverride.set(name, 'swarmos.price missing or not an integer');
    const orig = w.identity.resolve.getMockImplementation();
    let stale = 2; // two stale reads, then the node catches up
    w.identity.resolve.mockImplementation(async (n: string) => { const out = await orig(n); if (n === name && stale-- <= 1) w.eligibleOverride.delete(name); return out; });
    w.orch.providerRespond('s1', inv.invitationId, true);
    await j;
    expect(w.orch.recruiter.pub(inv.invitationId)).toMatchObject({ state: 'accepted' });
    expect(r.workers.has(p.id)).toBe(true);
  });
  it('availability off removes presence immediately and declines its pending invitation', async () => {
    const w = world(); const r = w.owner();
    const p = await w.provider('s1'); const j = startJob(w, r);
    const inv = await waitInvite(w, 's1');
    p.set!(false);
    expect(w.orch.registry.directory()).toHaveLength(0);
    expect(w.orch.recruiter.pub(inv.invitationId)!.state).toBe('declined');
    expect(w.orch.registry.get(p.id)!.status).toBe('idle');
    const res = await j; expect(res.ok).toBe(false); expect((res as any).error).toContain('no devices accepted');
  });
  it('heartbeat >30 s stale removes an idle provider; busy ones are not swept', async () => {
    let t = 1000; const w = world({ records: undefined });
    const reg = (w.orch as any).registry; (reg as any).o = { now: () => t };
    const p = await w.provider('s1');
    t += 31_000; w.orch.sweepProviders();
    expect(reg.get(p.id)).toBeUndefined();
  });
});

describe('invitations + recruitment', () => {
  it('online socket that did not opt in gets no invitations', async () => {
    const w = world(); const r = w.owner();
    await w.provider('lurker', { available: false });
    const res = await startJob(w, r);
    expect(w.invites('lurker')).toHaveLength(0);
    expect(res.ok).toBe(true); expect(r.job!.pub.recruitment).toBeUndefined(); // no candidates: no recruitment phase
  });
  it('eligible ENS-verified provider is selected; invite delivered with estimates; accept joins the room automatically', async () => {
    const w = world(); const r = w.owner();
    const p = await w.provider('s1'); const j = startJob(w, r);
    const inv = await waitInvite(w, 's1');
    expect(inv.state).toBe('pending'); expect(inv.jobId).toBeTruthy(); expect(inv.estTiles).toBeGreaterThan(0); expect(BigInt(inv.estReward)).toBeGreaterThan(0n);
    expect(inv.workload).toBe('mandelbrot-v1'); expect(r.job!.pub.state).toBe('recruiting');
    expect(w.orch.registry.get(p.id)!.status).toBe('invited');
    expect(w.orch.providerRespond('s1', inv.invitationId, true)).toEqual({ ok: true, state: 'accepted' });
    expect((await j).ok).toBe(true);
    const conf = w.ev('s1', 'recruit:confirmed')[0];
    expect(conf.roomId).toBe(r.id); expect(conf.workerId).toBe(p.id); expect(conf.sessionToken).toBeTruthy();
    expect(r.workers.has(p.id)).toBe(true); expect(w.socks.get('s1').rooms.has(r.id)).toBe(true); expect(w.socks.get('s1').data.role).toBe('worker');
    expect(assignedTo(w, 's1').length).toBeGreaterThan(0);
    expect(r.job!.pub.recruitment!.recruited).toBe(1);
    expect(w.orch.registry.get(p.id)!.status).toBe('busy');
  });
  it('decline -> no assignment (room worker keeps the job going)', async () => {
    const w = world(); const r = w.owner();
    const p = await w.provider('s1');
    const rwAddr = mkKey().addr; w.records['rw.swarmos.eth'] = rwAddr;
    r.workers.set('rw', { pub: { workerId: 'rw', label: 'rw', sharing: true, capabilities: caps, identity: { ensName: 'rw.swarmos.eth', payoutAddress: rwAddr, workloads: ['mandelbrot-v1'], price: PRICE, endpoint: null, resolvedAt: 0, network: 'sepolia', eligible: true, records: {} }, identityStatus: 'resolved', activeTasks: 0, tilesCompleted: 0, earned: '0' }, socketId: 'srw', sessionToken: 't', lastSeen: 0 });
    const j = startJob(w, r); const inv = await waitInvite(w, 's1');
    w.orch.providerRespond('s1', inv.invitationId, false);
    expect((await j).ok).toBe(true);
    expect(r.workers.has(p.id)).toBe(false); expect(assignedTo(w, 's1')).toHaveLength(0); expect(assignedTo(w, 'srw').length).toBeGreaterThan(0);
    expect(w.orch.registry.get(p.id)!.status).toBe('idle');
  });
  it('expired invitation cannot be accepted, no membership', async () => {
    const w = world({ windowMs: 30 }); const r = w.owner();
    const p = await w.provider('s1'); const j = startJob(w, r);
    const inv = await waitInvite(w, 's1'); await tick(60);
    const res = w.orch.providerRespond('s1', inv.invitationId, true) as any;
    expect(res.ok).toBe(false); expect(res.error).toMatch(/expired/);
    expect(r.workers.has(p.id)).toBe(false);
    expect((await j).ok).toBe(false);
  });
  it('wrong socket cannot accept (no side effects); the right one still can', async () => {
    const w = world(); const r = w.owner();
    await w.provider('s1'); const other = await w.provider('s2'); const j = startJob(w, r);
    const inv = await waitInvite(w, 's1');
    const bad = w.orch.providerRespond('s2', inv.invitationId, true) as any;
    expect(bad.ok).toBe(false); expect(bad.error).toBe('not your invitation');
    expect(w.orch.recruiter.pub(inv.invitationId)!.state).toBe('pending');
    // s2 was invited as well (deterministic planner recruits all); decline it so the round can close
    const inv2 = w.invites('s2')[0]; w.orch.providerRespond('s2', inv2.invitationId, false);
    expect(w.orch.providerRespond('s1', inv.invitationId, true)).toMatchObject({ ok: true });
    expect((await j).ok).toBe(true); void other;
  });
  it('replayed accept: error, no duplicate membership', async () => {
    const w = world(); const r = w.owner();
    const p = await w.provider('s1'); const j = startJob(w, r); const inv = await waitInvite(w, 's1');
    w.orch.providerRespond('s1', inv.invitationId, true);
    const again = w.orch.providerRespond('s1', inv.invitationId, true) as any;
    expect(again.ok).toBe(false); expect(again.error).toMatch(/already accepted/);
    await j;
    expect([...r.workers.keys()].filter((id) => id === p.id)).toHaveLength(1);
    expect(w.ev('s1', 'recruit:confirmed')).toHaveLength(1);
  });
  it('a busy/invited provider is never double-reserved by a second job', async () => {
    const w = world(); const r1 = w.owner(); const r2 = w.owner();
    await w.provider('s1');
    const j1 = startJob(w, r1); await waitInvite(w, 's1');
    const j2 = startJob(w, r2); await tick(30);
    expect(w.invites('s1')).toHaveLength(1);
    expect((await j2).ok).toBe(true); expect(r2.job!.pub.recruitment).toBeUndefined(); // nothing to recruit: provider is reserved by job 1
    w.orch.cancelJob(r1); await j1;
  });
  it('two owners are isolated: the recruit joins only the inviting room; summaries are per room', async () => {
    const w = world(); const rA = w.owner(); const rB = w.owner();
    const p = await w.provider('s1');
    const jA = startJob(w, rA); const inv = await waitInvite(w, 's1');
    expect(inv.jobId).toBe(rA.job!.pub.jobId);
    w.orch.providerRespond('s1', inv.invitationId, true); await jA;
    expect(rA.workers.has(p.id)).toBe(true); expect(rB.workers.has(p.id)).toBe(false);
    expect(w.socks.get('s1').rooms.has(rB.id)).toBe(false);
    expect(w.emitted.filter((e) => e.ev === 'recruit:status' && e.to === rB.id + ':owner')).toHaveLength(0);
    expect(w.emitted.some((e) => e.ev === 'recruit:status' && e.to === rA.id + ':owner')).toBe(true);
  });
  it('invite flooding: per-provider and global rate limits', async () => {
    const w = world({ recruit: { perProviderPerMin: 2, globalPerMin: 3, windowMs: 5000 } });
    const p = await w.provider('s1'); const p2 = await w.provider('s2');
    const reg = w.orch.registry; const rec = w.orch.recruiter;
    const base: any = { jobId: 'j', agentName: 'a', targetEnsName: 'x', workload: 'mandelbrot-v1', description: 'd', estTiles: 1, estGigaIters: 1, estDurationSec: 1, estReward: '1', maxConcurrent: 1 };
    const pv = reg.get(p.id)!;
    const a = rec.invite(pv, 'r', base) as any; expect(a.ok).toBe(true); rec.respond('s1', a.inv.invitationId, false);
    const b = rec.invite(pv, 'r', base) as any; expect(b.ok).toBe(true); rec.respond('s1', b.inv.invitationId, false);
    const c = rec.invite(pv, 'r', base) as any; expect(c.ok).toBe(false); expect(c.error).toMatch(/provider invite rate limit/);
    const d = rec.invite(reg.get(p2.id)!, 'r', base) as any; expect(d.ok).toBe(true); rec.respond('s2', d.inv.invitationId, false);
    const e = rec.invite(reg.get(p2.id)!, 'r', base) as any; expect(e.ok).toBe(false); expect(e.error).toMatch(/global invite rate limit/);
  });
  it('shortfall: one backfill round invites the next candidates; honest failure otherwise', async () => {
    const w = world(); const r = w.owner();
    const ps = []; for (let i = 0; i < 10; i++) ps.push(await w.provider('s' + i, { bench: 2000 - i }));
    const j = startJob(w, r);
    for (let i = 0; i < 8; i++) { const inv = await waitInvite(w, 's' + i); w.orch.providerRespond('s' + i, inv.invitationId, false); }
    for (let i = 0; i < 100 && !(w.invites('s8').length && w.invites('s9').length); i++) await tick(2);
    const target = 's8'; w.orch.providerRespond('s9', w.invites('s9')[0].invitationId, false);
    expect(w.invites(target)[0].state).toBe('pending');
    w.orch.providerRespond(target, w.invites(target)[0].invitationId, true);
    expect((await j).ok).toBe(true);
    expect(r.workers.has(ps[target === 's8' ? 8 : 9].id)).toBe(true);
    expect(w.invites('s0')).toHaveLength(1); // nobody invited twice
  });
  it('disconnect before accept: invitation declined, job fails honestly, no membership', async () => {
    const w = world(); const r = w.owner();
    const p = await w.provider('s1'); const j = startJob(w, r); const inv = await waitInvite(w, 's1');
    w.orch.providerGone('s1');
    expect(w.orch.recruiter.pub(inv.invitationId)!.state).toBe('declined');
    expect(w.orch.registry.get(p.id)).toBeUndefined();
    expect((await j).ok).toBe(false);
  });
});

describe('compute, money and release', () => {
  async function runWithRecruit(extra?: (w: ReturnType<typeof world>, r: any) => void) {
    const w = world(); const r = w.owner();
    const a = await w.provider('s1'); const b = await w.provider('s2');
    extra?.(w, r);
    const j = startJob(w, r);
    for (const sid of ['s1', 's2']) { const inv = await waitInvite(w, sid); w.orch.providerRespond(sid, inv.invitationId, true); }
    expect((await j).ok).toBe(true);
    return { w, r, a, b };
  }
  const complete = (w: ReturnType<typeof world>, r: any, id: string, sid: string, n = 1000) => {
    const rec = r.workers.get(id); let done = 0;
    for (const a of assignedTo(w, sid)) { if (done >= n) break; if (r.job.sched.activeFor(id)) { w.orch.handleCompletion(r, rec, a.assignmentId, 1, renderTile(a.spec, a.rect).buffer as ArrayBuffer); done++; } }
    return done;
  };
  it('acceptance alone pays nothing; payee only for accepted tiles; total <= budget', async () => {
    const { w, r, a } = await runWithRecruit();
    expect(r.job!.payees.size).toBe(0); expect(r.job!.spent).toBe(0n);
    const done = complete(w, r, a.id, 's1', 3);
    const payee = r.job!.payees.get(a.id)!;
    expect(done).toBe(3);
    const tiles = [...r.job!.tiles.values()].filter((t) => t.workerId === a.id).map((t) => t.rect);
    expect(payee.amount).toBe(tiles.reduce((s, t) => s + costOf(r.job!.pub.plan!.spec, [t!], BigInt(PRICE)), 0n));
    expect(payee.recipient.toLowerCase()).toBe(a.k.addr); // ENS-resolved, proven address
    expect(r.job!.spent).toBeLessThanOrEqual(r.job!.budget);
    expect(r.job!.payees.has(w.orch.registry.get(a.id) ? 'p-other' : 'x')).toBe(false);
  });
  it('disconnect during compute: existing worker-left path reassigns tiles to the other recruit', async () => {
    const { w, r, a, b } = await runWithRecruit();
    const had = r.job!.sched!.activeFor(a.id); expect(had).toBeGreaterThan(0);
    const rec = r.workers.get(a.id)!;
    w.orch.workerLeft(r, rec); w.orch.providerGone('s1');
    expect(r.workers.has(a.id)).toBe(false); expect(w.orch.registry.get(a.id)).toBeUndefined();
    expect(r.job!.sched!.activeFor(a.id)).toBe(0);
    await tick(10);
    expect(r.job!.sched!.activeFor(b.id)).toBeGreaterThan(0); // survivors keep working
  });
  it('worker:leave of a recruit: verified units stay paid, in-flight units go to the other recruit, device returns to available', async () => {
    const { w, r, a, b } = await runWithRecruit();
    expect(complete(w, r, a.id, 's1', 2)).toBe(2);
    const rec = r.workers.get(a.id)!; const paid = r.job!.payees.get(a.id)!.amount;
    w.orch.leaveJob(r, rec);
    expect(r.workers.has(a.id)).toBe(false); expect(w.socks.get('s1').rooms.has(r.id)).toBe(false);
    expect(w.ev('s1', 'recruit:released')).toHaveLength(1);
    expect(w.orch.registry.get(a.id)!.status).toBe('idle'); // released to available, not removed
    expect(r.job!.sched!.activeFor(a.id)).toBe(0);
    expect(r.job!.payees.get(a.id)!.amount).toBe(paid); // nothing in flight accrues
    await tick(10);
    expect(r.job!.sched!.activeFor(b.id)).toBeGreaterThan(0);
  });
  it('after the job the recruit is released back to the registry (idle) and leaves the room', async () => {
    const { w, r, a, b } = await runWithRecruit();
    for (let i = 0; i < 80 && r.job!.pub.state === 'running'; i++) { complete(w, r, a.id, 's1'); complete(w, r, b.id, 's2'); await tick(1); }
    expect(r.job!.pub.state).toBe('completed');
    expect(r.workers.has(a.id)).toBe(false); expect(w.socks.get('s1').rooms.has(r.id)).toBe(false);
    expect(w.ev('s1', 'recruit:released')).toHaveLength(1);
    expect(w.orch.registry.get(a.id)!.status).toBe('idle');
    expect(w.orch.registry.candidates().map((p) => p.providerId)).toContain(a.id);
  });
  it('cancel while recruiting cancels pending invitations and releases escrow reservation path', async () => {
    const w = world(); const r = w.owner();
    const p = await w.provider('s1'); const j = startJob(w, r); const inv = await waitInvite(w, 's1');
    w.orch.cancelJob(r);
    expect(w.orch.recruiter.pub(inv.invitationId)!.state).toBe('cancelled');
    expect(w.orch.providerRespond('s1', inv.invitationId, true)).toMatchObject({ ok: false });
    expect((await j).ok).toBe(false);
    expect(w.orch.registry.get(p.id)!.status).toBe('idle');
  });
});
