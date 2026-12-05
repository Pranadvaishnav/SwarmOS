/**
 * Live adversarial checks for AirDrop-style recruitment (real server + sockets, ENS/settlement disabled, no keys).
 *   node --import tsx tests/security/recruit.mjs
 * Protocol-level only (identity/money paths are covered by apps/server/test/recruit-adv.test.ts).
 */
import { spawn } from 'node:child_process';
import { io } from 'socket.io-client';

const PORT = 8797; const URL_ = `http://localhost:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (n, ok, ev = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${n}${ev ? ' :: ' + ev : ''}`); };
const server = spawn(process.execPath, ['--import', 'tsx', 'apps/server/src/index.ts'], {
  env: { ...process.env, PORT: String(PORT), ENS_DISABLED: '1', SETTLEMENT_DISABLED: '1', GEMINI_API_KEY: '', ANTHROPIC_API_KEY: '', SEPOLIA_DEPLOYER_PRIVATE_KEY: '', TACHI_COORDINATOR_PRIVATE_KEY: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
const socks = [];
const ack = (s, ev, ...a) => new Promise((res) => { const t = setTimeout(() => res({ timeout: true }), ev === 'job:create' ? 60000 : 3000); s.emit(ev, ...a, (r) => { clearTimeout(t); res(r); }); });
const conn = () => new Promise((r) => { const s = io(URL_, { transports: ['websocket'], forceNew: true, reconnection: false }); s.log = []; s.onAny((n, ...a) => s.log.push({ n, a })); socks.push(s); s.on('connect', () => r(s)); });
const caps = { cores: 4, userAgentClass: 'desktop', benchItersPerMs: 500, maxConcurrent: 4 };
async function provider() {
  const s = await conn(); const h = await ack(s, 'provider:hello', {});
  s.providerId = h.providerId;
  const r = await ack(s, 'provider:set', { available: true, label: 'adv', capabilities: caps, payoutAddress: '0x' + 'd'.repeat(40) });
  return { s, h, r };
}
const lastOf = (s, n) => s.log.filter((e) => e.n === n).at(-1)?.a[0];
const until = async (f, ms = 4000) => { const t = Date.now(); while (Date.now() - t < ms) { if (f()) return true; await sleep(40); } return !!f(); };

try {
  for (let i = 0; i < 100; i++) { try { if ((await (await fetch(URL_ + '/healthz')).json()).ok) break; } catch { /* wait */ } await sleep(200); }
  const A = await conn(); const ra = await ack(A, 'room:create'); const B = await conn(); const rb = await ack(B, 'room:create');
  const P1 = await provider(); const P2 = await provider();

  // directory leak check
  await sleep(1300);
  const dir = lastOf(A, 'providers:directory');
  const dirText = JSON.stringify(dir);
  check('owner sees provider directory (opted-in)', dir?.count >= 2, `count=${dir?.count}`);
  check('directory has no socket id / nonce / session token / proof / ip', !dirText.includes(P1.s.id) && !dirText.includes(P1.h.nonce) && !/nonce|sessionToken|sig|pubKey|socketId|ip"/i.test(dirText), Object.keys(dir.providers[0]).join(','));
  check('hello returned providerId + nonce', !!P1.h.providerId && !!P1.h.nonce && P1.h.nonce.length >= 16);

  // start a job in room A; both providers invited
  const jobP = ack(A, 'job:create', { prompt: '128x128 quick', budget: 1 });
  await until(() => lastOf(P1.s, 'recruit:invite') && lastOf(P2.s, 'recruit:invite'));
  const inv1 = lastOf(P1.s, 'recruit:invite'); const inv2 = lastOf(P2.s, 'recruit:invite');
  check('both opted-in providers invited', !!inv1 && !!inv2);
  check('invitation contains no roomId / ownerToken', !('roomId' in inv1) && !JSON.stringify(inv1).includes(ra.ownerToken), Object.keys(inv1).join(','));

  // spoofed acceptance
  const w = await conn(); const jw = await ack(w, 'room:join', { roomId: ra.roomId, role: 'worker' });
  for (const [who, s] of [['other provider', P2.s], ['owner A', A], ['owner B', B], ['room worker', w]]) {
    const r = await ack(s, 'recruit:respond', { invitationId: inv1.invitationId, accept: true });
    check(`spoofed accept by ${who} rejected`, r.ok === false, JSON.stringify(r));
  }
  const spy = await conn();
  check('unconnected-to-room socket cannot accept', (await ack(spy, 'recruit:respond', { invitationId: inv1.invitationId, accept: true })).ok === false);
  check('malformed invitationId rejected', (await ack(P1.s, 'recruit:respond', { invitationId: '../../x', accept: true })).ok === false);
  check('invitation still pending after spoof attempts (P1 not joined)', !lastOf(P1.s, 'recruit:confirmed') && lastOf(P1.s, 'recruit:closed') === undefined);

  // dual role: provider socket must not create/join rooms
  const j1 = await ack(P2.s, 'room:join', { roomId: rb.roomId, role: 'worker' });
  check('provider socket cannot also join a room as worker', j1.ok === false, JSON.stringify(j1));
  const c1 = await ack(P2.s, 'room:create');
  check('provider socket cannot also create a room', c1.ok === false, JSON.stringify(c1));
  const hello2 = await ack(w, 'provider:hello', {});
  check('room worker socket cannot become a provider', hello2.ok === false, JSON.stringify(hello2));
  const hello3 = await ack(A, 'provider:hello', {});
  check('owner socket cannot become a provider', hello3.ok === false, JSON.stringify(hello3));

  // P1 accepts with extra fields trying to steer room/job
  const acc = await ack(P1.s, 'recruit:respond', { invitationId: inv1.invitationId, accept: true, roomId: rb.roomId, jobId: 'x', workerId: 'w-evil' });
  check('legit accept ok; extra roomId/jobId fields ignored', acc.ok === true, JSON.stringify(acc));
  const rep = await ack(P1.s, 'recruit:respond', { invitationId: inv1.invitationId, accept: true });
  check('replayed accept rejected', rep.ok === false, JSON.stringify(rep));
  await ack(P2.s, 'recruit:respond', { invitationId: inv2.invitationId, accept: false });
  const jr = await jobP;
  const conf = lastOf(P1.s, 'recruit:confirmed');
  check('job started with the recruit', jr.ok === true, JSON.stringify(jr));
  check('recruit joined the INVITING room only (A), not B', conf?.roomId === ra.roomId && conf.roomId !== rb.roomId);
  check('room B room-scoped events (excluding the global directory) do not contain the provider', !JSON.stringify(B.log.filter((e) => !['providers:directory', 'provider:updated'].includes(e.n))).includes(P1.s.providerId));
  check('P2 (declined) not in any room', !lastOf(P2.s, 'recruit:confirmed'));
  const j3 = await ack(P1.s, 'provider:hello', {});
  check('recruited provider cannot re-hello (already in a room)', j3.ok === false, JSON.stringify(j3));

  // late accept after cancel
  await ack(A, 'job:cancel', {});
  await until(() => lastOf(P1.s, 'recruit:released'));
  check('recruit released after cancel', !!lastOf(P1.s, 'recruit:released'));
  const late = await ack(P1.s, 'recruit:respond', { invitationId: inv1.invitationId, accept: true });
  check('accept after job end rejected', late.ok === false, JSON.stringify(late));
  const stale = await ack(P1.s, 'room:join', { roomId: ra.roomId, role: 'worker', sessionToken: conf.sessionToken });
  check('stale recruit sessionToken cannot re-enter the room', stale.ok === false || stale.workerId !== P1.s.providerId, JSON.stringify({ ok: stale.ok, w: stale.workerId }));
  console.log(`\nRESULT ${pass} PASS / ${fail} FAIL`);
} finally { socks.forEach((s) => s.close()); server.kill(); }
process.exit(fail ? 1 : 0);
