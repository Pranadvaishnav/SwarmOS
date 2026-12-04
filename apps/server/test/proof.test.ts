import { describe, expect, it, vi } from 'vitest';
import { schnorr } from '@noble/curves/secp256k1';
import { createHash } from 'node:crypto';
import { evmAddressFromPubKey } from '@tachibtc/tachi-sdk-ts';
import { workerProofMessage } from '@swarmos/shared';
import { Orchestrator } from '../src/orchestrator';
import { RoomManager } from '../src/rooms';
import { DeterministicPlanner } from '../src/planner';

const io: any = { to: () => ({ emit: () => {} }) };
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const mkKey = () => { const priv = schnorr.utils.randomPrivateKey(); const pub = hex(schnorr.getPublicKey(priv)); return { priv, pub, addr: evmAddressFromPubKey(pub).toLowerCase() as `0x${string}` }; };
const proofFor = (roomId: string, nonce: string, k: ReturnType<typeof mkKey>, addr: string = k.addr) => ({
  pubKey: k.pub, sig: hex(schnorr.sign(createHash('sha256').update(workerProofMessage(roomId, nonce, addr), 'utf8').digest(), k.priv)),
});
const ident = (name: string, addr: string) => ({ ensName: name, payoutAddress: addr, workloads: ['mandelbrot-v1'], price: '1000', endpoint: null, resolvedAt: 0, network: 'sepolia', eligible: true, records: {} });

function setup(records: Record<string, string> = {}) {
  const rooms = new RoomManager(); const room = rooms.create()!;
  const issued: string[] = [];
  const resolve = vi.fn(async (n: string) => records[n] ? ident(n, records[n]) : { ...ident(n, ''), payoutAddress: null, eligible: false, reason: 'no record' });
  const issue = vi.fn(async (_label: string, addr: string) => { const name = `dev-${issued.length}.swarmos.eth`; records[name] = addr; issued.push(name); return { name, txHash: '0xabc' }; });
  const identity: any = { enabled: true, canIssue: true, parent: 'swarmos.eth', issue, resolve, defaultPrice: '1000' };
  const orch = new Orchestrator(io, rooms, new DeterministicPlanner(), identity);
  const join = (sock: string) => { const w = rooms.addWorker(room, sock)!; w.nonce = 'n-' + sock + Math.random().toString(16).slice(2); w.identityEstablished = false; return w; };
  return { rooms, room, orch, issue, resolve, join, records };
}

describe('worker key-ownership proof (DECISIONS #12)', () => {
  it('valid proof, unclaimed -> name issued to the proven address and eligible', async () => {
    const { room, orch, issue, join } = setup(); const k = mkKey(); const w = join('a');
    await orch.registerIdentity(room, w, { payoutAddress: k.addr, proof: proofFor(room.id, w.nonce!, k) });
    expect(issue).toHaveBeenCalledWith(expect.any(String), k.addr);
    expect(w.pub.identity?.eligible).toBe(true); expect(w.pub.identity?.payoutAddress).toBe(k.addr);
  });
  it('missing proof -> no issuance, ineligible with an honest reason', async () => {
    const { room, orch, issue, join } = setup(); const k = mkKey(); const w = join('a');
    await orch.registerIdentity(room, w, { payoutAddress: k.addr });
    expect(issue).not.toHaveBeenCalled(); expect(w.pub.identity?.eligible).toBe(false);
    expect(w.pub.identity?.reason).toBe('payout key proof missing/invalid');
  });
  it('wrong key (signature by another key, or address not derived from the proving key) -> denied, no mint', async () => {
    const { room, orch, issue, join } = setup(); const victim = mkKey(); const attacker = mkKey(); const w = join('a');
    await orch.registerIdentity(room, w, { payoutAddress: victim.addr, proof: proofFor(room.id, w.nonce!, attacker, victim.addr) });
    expect(issue).not.toHaveBeenCalled(); expect(w.pub.identity?.reason).toBe('payout key proof missing/invalid');
    const w2 = join('b'); // signature by `attacker` but pubKey claims victim's key
    await orch.registerIdentity(room, w2, { payoutAddress: victim.addr, proof: { pubKey: victim.pub, sig: proofFor(room.id, w2.nonce!, attacker, victim.addr).sig } });
    expect(issue).not.toHaveBeenCalled(); expect(w2.pub.identity?.eligible).toBe(false);
  });
  it('replayed proof from another session/room/payout is rejected (nonce, room and payout are in the signed message)', async () => {
    const { room, orch, issue, join, rooms } = setup(); const k = mkKey(); const a = join('a'); const b = join('b');
    const stolen = proofFor(room.id, a.nonce!, k);
    await orch.registerIdentity(room, b, { payoutAddress: k.addr, proof: stolen });
    expect(issue).not.toHaveBeenCalled(); expect(b.pub.identity?.eligible).toBe(false);
    const other = rooms.create()!; const c = rooms.addWorker(other, 'c')!; c.nonce = a.nonce; // same nonce, different room
    await orch.registerIdentity(other, c, { payoutAddress: k.addr, proof: stolen });
    expect(issue).not.toHaveBeenCalled();
    const d = join('d'); // proof over a different payout than submitted
    await orch.registerIdentity(room, d, { payoutAddress: mkKey().addr, proof: proofFor(room.id, d.nonce!, k) });
    expect(issue).not.toHaveBeenCalled();
  });
  it('reconnect gets a new nonce: the old session proof no longer verifies', async () => {
    const { room, orch, issue, join } = setup(); const k = mkKey(); const w = join('a');
    const old = proofFor(room.id, w.nonce!, k);
    w.nonce = 'fresh-nonce'; w.identityEstablished = false; // what room:join does on every (re)join
    await orch.registerIdentity(room, w, { payoutAddress: k.addr, proof: old });
    expect(issue).not.toHaveBeenCalled();
    await orch.registerIdentity(room, w, { payoutAddress: k.addr, proof: proofFor(room.id, 'fresh-nonce', k) });
    expect(issue).toHaveBeenCalledTimes(1);
  });
  it('mismatched payout: claimed name resolves to a different address -> "ENS ownership proof failed", no mint', async () => {
    const victim = mkKey(); const attacker = mkKey();
    const { room, orch, issue, join } = setup({ 'victim.swarmos.eth': victim.addr }); const w = join('a');
    await orch.registerIdentity(room, w, { ensName: 'victim.swarmos.eth', payoutAddress: attacker.addr, proof: proofFor(room.id, w.nonce!, attacker) });
    expect(issue).not.toHaveBeenCalled();
    expect(w.pub.identity?.eligible).toBe(false); expect(w.pub.identity?.reason).toBe('ENS ownership proof failed');
  });
  it('claimed name owned by someone else stays excluded through the job-start ENS re-verification', async () => {
    const victim = mkKey(); const attacker = mkKey();
    const { room, orch, join } = setup({ 'victim.swarmos.eth': victim.addr }); const w = join('a');
    w.pub.sharing = true; w.pub.capabilities = { cores: 2, userAgentClass: 'desktop', benchItersPerMs: 100, maxConcurrent: 2 };
    await orch.registerIdentity(room, w, { ensName: 'victim.swarmos.eth', payoutAddress: attacker.addr, proof: proofFor(room.id, w.nonce!, attacker) });
    await orch.createJob(room, 'small', 1);
    expect(w.pub.identity?.eligible).toBe(false); expect(room.job!.recruited.has(w.pub.workerId)).toBe(false);
  });
  it('returning worker re-claims its own issued name with a proof: re-verified, no new mint', async () => {
    const k = mkKey(); const { room, orch, issue, join, resolve } = setup({ 'me.swarmos.eth': k.addr }); const w = join('a');
    await orch.registerIdentity(room, w, { ensName: 'me.swarmos.eth', payoutAddress: k.addr, proof: proofFor(room.id, w.nonce!, k) });
    expect(issue).not.toHaveBeenCalled(); expect(resolve).toHaveBeenCalledWith('me.swarmos.eth', true);
    expect(w.pub.identity?.eligible).toBe(true);
    expect(room.log.some((l) => l.text.includes('re-verified returning worker me.swarmos.eth (key proof ok)'))).toBe(true);
  });
  it('concurrency re-register on the same session keeps identity eligible and does not re-issue or re-resolve', async () => {
    const { room, orch, issue, resolve, join } = setup(); const k = mkKey(); const w = join('a');
    await orch.registerIdentity(room, w, { payoutAddress: k.addr, proof: proofFor(room.id, w.nonce!, k) });
    const resolves = resolve.mock.calls.length;
    await orch.registerIdentity(room, w, { ensName: w.pub.identity!.ensName, payoutAddress: k.addr, proof: proofFor(room.id, w.nonce!, k) });
    await orch.registerIdentity(room, w, { payoutAddress: k.addr }); // even a proofless/garbled re-register must not downgrade
    expect(issue).toHaveBeenCalledTimes(1); expect(resolve.mock.calls.length).toBe(resolves);
    expect(w.pub.identity?.eligible).toBe(true); expect(w.pub.identityStatus).toBe('resolved');
  });
});
