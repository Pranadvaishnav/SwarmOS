/**
 * Adversarial tests against the REAL running SwarmOS server (no mocks).
 *   node --import tsx tests/security/adversarial.mjs
 * Starts apps/server on :8795 with ENS_DISABLED=1 SETTLEMENT_DISABLED=1, no LLM keys, no private keys.
 * Every check prints PASS / FAIL / INFO with the observed evidence. Results also go to tests/security/results.json.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { io } from 'socket.io-client';
import { renderTile } from '@swarmos/compute';

const PORT = 8795;
const URL_ = `http://localhost:${PORT}`;
const here = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const socks = [];
let server;

function record(group, name, status, evidence) {
  results.push({ group, name, status, evidence });
  console.log(`${status.padEnd(4)} [${group}] ${name} :: ${evidence}`);
}
const check = (g, name, ok, ev) => record(g, name, ok ? 'PASS' : 'FAIL', ev);
const info = (g, name, ev) => record(g, name, 'INFO', ev);

async function until(fn, ms = 5000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (fn()) return true; await sleep(40); }
  return !!fn();
}
const healthy = async () => { try { return (await (await fetch(URL_ + '/healthz')).json()).ok === true; } catch { return false; } };
const ackP = (s, ev, ...a) => new Promise((res) => {
  const t = setTimeout(() => res({ timeout: true }), 3000);
  s.emit(ev, ...a, (r) => { clearTimeout(t); res(r); });
});
const toBuf = (u16) => u16.buffer.slice(u16.byteOffset, u16.byteOffset + u16.byteLength);
const honestBuf = (t) => toBuf(renderTile(t.spec, t.rect));

async function startServer() {
  server = spawn(process.execPath, ['--import', 'tsx', 'apps/server/src/index.ts'], {
    env: { ...process.env, PORT: String(PORT), ENS_DISABLED: '1', SETTLEMENT_DISABLED: '1', GEMINI_API_KEY: '', ANTHROPIC_API_KEY: '',
      SEPOLIA_DEPLOYER_PRIVATE_KEY: '', TACHI_COORDINATOR_PRIVATE_KEY: '', TACHI_DEMO_FUNDER_PRIVATE_KEY: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  server.stdout.on('data', (d) => (log += d)); server.stderr.on('data', (d) => (log += d));
  server.serverLog = () => log;
  for (let i = 0; i < 75; i++) { if (await healthy()) return; await sleep(200); }
  throw new Error('server did not start: ' + log);
}

function connect(opts = {}) {
  const s = io(URL_, { transports: ['websocket'], forceNew: true, reconnection: false, ...opts });
  const h = { s, events: [] };
  s.onAny((n, ...a) => h.events.push({ n, a, t: Date.now() }));
  socks.push(s);
  h.of = (n) => h.events.filter((e) => e.n === n).map((e) => e.a[0]);
  h.ready = new Promise((r) => s.on('connect', r));
  return h;
}

async function mkOwner() {
  const o = connect(); await o.ready;
  const r = await ackP(o.s, 'room:create');
  o.roomId = r.roomId; o.token = r.ownerToken;
  o.accepted = []; o.spec = null;
  o.s.on('job:planned', (p) => { o.spec = p.spec; });
  o.s.on('tile:accepted', (t) => o.accepted.push(t));
  o.job = () => o.of('job:updated').at(-1);
  o.completed = () => o.of('job:completed').length > 0;
  o.identical = () => {
    if (!o.spec) return false;
    const { width: W, height: H } = o.spec; const a = new Uint16Array(W * H);
    for (const t of o.accepted) {
      const b = t.result; const c = new Uint16Array(b instanceof ArrayBuffer ? b : b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
      for (let j = 0; j < t.rect.h; j++) a.set(c.subarray(j * t.rect.w, (j + 1) * t.rect.w), (t.rect.y + j) * W + t.rect.x);
    }
    const exp = renderTile(o.spec, { x: 0, y: 0, w: W, h: H });
    return exp.every((v, i) => v === a[i]);
  };
  return o;
}

async function mkWorker(roomId, { bench = 1000, maxConcurrent = 4, share = true, register = true, auto = false } = {}) {
  const w = connect(); await w.ready;
  w.tasks = [];
  w.s.on('task:assigned', (t) => { w.tasks.push(t); if (auto) w.s.emit('task:completed', { assignmentId: t.assignmentId, computeMs: 1 }, honestBuf(t)); });
  const j = await ackP(w.s, 'room:join', { roomId, role: 'worker' });
  w.workerId = j.workerId; w.join = j;
  if (register) await ackP(w.s, 'worker:register', { label: 'adv', capabilities: { cores: 4, userAgentClass: 'desktop', benchItersPerMs: bench, maxConcurrent } });
  if (share) await ackP(w.s, 'worker:availability', { sharing: true });
  w.complete = (t, buf) => w.s.emit('task:completed', { assignmentId: t.assignmentId, computeMs: 1 }, buf ?? honestBuf(t));
  w.rejects = () => w.of('task:rejected');
  return w;
}
const JOB = { prompt: '256x256 quick ember', budget: 5 }; // -> 4 tiles of 128x128
const startJob = (o) => ackP(o.s, 'job:create', JOB);

/* 1. authorization */
async function t1() {
  const G = '1-authz';
  const o = await mkOwner(); const w = await mkWorker(o.roomId, { share: false, register: false });
  const r1 = await ackP(w.s, 'job:create', JOB);
  check(G, 'worker socket cannot job:create', r1.ok === false && r1.error === 'owner only', JSON.stringify(r1));
  const r2 = await ackP(w.s, 'job:cancel', {});
  check(G, 'worker socket cannot job:cancel', r2.ok === false && r2.error === 'owner only', JSON.stringify(r2));
  const o2 = await mkOwner();
  const rejoin = connect(); await rejoin.ready;
  const st = await ackP(rejoin.s, 'room:join', { roomId: o.roomId, role: 'owner', ownerToken: o.token });
  check(G, 'worker attempts created no job (room.job null)', st.ok && st.state.job === null, `state.job=${JSON.stringify(st.state?.job)}`);
  const bad = [
    ['wrong ownerToken (same length)', { roomId: o.roomId, role: 'owner', ownerToken: 'x'.repeat(o.token.length) }],
    ['wrong ownerToken (short)', { roomId: o.roomId, role: 'owner', ownerToken: 'abc' }],
    ['missing ownerToken', { roomId: o.roomId, role: 'owner' }],
    ['other room\'s ownerToken', { roomId: o.roomId, role: 'owner', ownerToken: o2.token }],
    ['nonexistent room (valid regex)', { roomId: 'deadbeef00', role: 'owner', ownerToken: o.token }],
  ];
  for (const [n, p] of bad) {
    const s = connect(); await s.ready; const r = await ackP(s.s, 'room:join', p);
    check(G, `owner join rejected: ${n}`, r.ok === false, JSON.stringify({ ok: r.ok, error: r.error }));
  }
  const r3 = await ackP(w.s, 'room:join', { roomId: o.roomId, role: 'owner', ownerToken: o.token });
  check(G, 'joined worker socket cannot upgrade to owner (even with real token)', r3.ok === false, JSON.stringify(r3.error));
  const r4 = await ackP(w.s, 'job:create', JOB);
  check(G, 'worker still not owner after upgrade attempt', r4.error === 'owner only', JSON.stringify(r4));
  check(G, 'ownerToken not leaked to worker socket', !JSON.stringify(w.events).includes(o.token) && !JSON.stringify(w.join).includes(o.token), 'searched all worker-received events for the token');
}

/* 2. malformed payloads */
async function t2() {
  const G = '2-malformed';
  const o = await mkOwner();
  const cases = [
    ['oversized prompt (501 chars)', { prompt: 'a'.repeat(501), budget: 1 }],
    ['oversized prompt (1.5MB)', { prompt: 'a'.repeat(1.5 * 1024 * 1024), budget: 1 }],
    ['empty prompt', { prompt: '', budget: 1 }],
    ['negative budget', { prompt: JOB.prompt, budget: -5 }],
    ['zero budget', { prompt: JOB.prompt, budget: 0 }],
    ['budget 26 (> DEMO_MAX_BUDGET 25)', { prompt: JOB.prompt, budget: 26 }],
    ['budget 25.01', { prompt: JOB.prompt, budget: 25.01 }],
    ['budget 1000 (schema max)', { prompt: JOB.prompt, budget: 1000 }],
    ['budget 1e9', { prompt: JOB.prompt, budget: 1e9 }],
    ['budget Infinity (->null in JSON)', { prompt: JOB.prompt, budget: Infinity }],
    ['budget NaN', { prompt: JOB.prompt, budget: NaN }],
    ['budget string', { prompt: JOB.prompt, budget: '5' }],
    ['prompt not string', { prompt: { $ne: 1 }, budget: 1 }],
    ['payload null', null], ['payload string', 'hello'], ['payload number', 42], ['payload array', [1, 2]], ['payload undefined', undefined],
  ];
  for (const [n, p] of cases) {
    const r = await ackP(o.s, 'job:create', p);
    check(G, `job:create rejected: ${n}`, r.ok === false, JSON.stringify(r).slice(0, 140));
  }
  const chk = connect(); await chk.ready;
  const st = await ackP(chk.s, 'room:join', { roomId: o.roomId, role: 'owner', ownerToken: o.token });
  check(G, 'no job exists after all rejected job:create', st.state?.job === null, 'room.job null on owner re-join');
  const roomIds = ['ABCD1234', '../etc/passwd', 'abc', 'a'.repeat(41), '', 'ab cd ef', 'abcd\n1234', '<script>alert(1)</script>', 12345, null, { $gt: '' }];
  for (const rid of roomIds) {
    const s = connect(); await s.ready; const r = await ackP(s.s, 'room:join', { roomId: rid, role: 'worker' });
    check(G, `room:join rejected: roomId=${JSON.stringify(rid).slice(0, 30)}`, r.ok === false, JSON.stringify(r));
  }
  for (const p of [null, 'x', 7, [], { roomId: o.roomId, role: 'admin' }, { roomId: o.roomId, role: 'worker', sessionToken: 'z'.repeat(129) }]) {
    const s = connect(); await s.ready; const r = await ackP(s.s, 'room:join', p);
    check(G, `room:join rejected: payload=${JSON.stringify(p)}`, r.ok === false, JSON.stringify(r));
  }
  const w = await mkWorker(o.roomId, { share: false, register: false });
  const caps = { cores: 4, userAgentClass: 'desktop', benchItersPerMs: 1, maxConcurrent: 1 };
  const regs = [
    ['huge label (100k)', { label: 'L'.repeat(100000), capabilities: caps }],
    ['empty label', { label: '', capabilities: caps }],
    ['maxConcurrent 99', { label: 'a', capabilities: { ...caps, maxConcurrent: 99 } }],
    ['bench 1e12', { label: 'a', capabilities: { ...caps, benchItersPerMs: 1e12 } }],
    ['bench negative', { label: 'a', capabilities: { ...caps, benchItersPerMs: -1 } }],
    ['cores 0', { label: 'a', capabilities: { ...caps, cores: 0 } }],
    ['bad payoutAddress', { label: 'a', capabilities: caps, payoutAddress: '0xZZ' }],
    ['null', null], ['string', 'x'],
  ];
  for (const [n, p] of regs) { const r = await ackP(w.s, 'worker:register', p); check(G, `worker:register rejected: ${n}`, r.ok === false, JSON.stringify(r)); }
  for (const p of [null, 'x', { sharing: 'yes' }, [], { sharing: 1 }]) { const r = await ackP(w.s, 'worker:availability', p); check(G, `worker:availability rejected: ${JSON.stringify(p)}`, r.ok === false, JSON.stringify(r)); }
  // extra fields: zod strips unknown keys (not rejected) - verify they have no effect
  const o3 = await mkOwner();
  const r = await ackP(o3.s, 'job:create', { ...JOB, budget: 1, recruit: false /* no providers here: skip the bounded recruit wait; this checks key stripping */, maxBudget: 1e9, workload: 'evil-v1', code: 'process.exit(1)', constructor: { prototype: { x: 1 } } });
  const specWorkload = (await until(() => o3.spec, 2000)) ? o3.spec.workload : null;
  info(G, 'job:create with extra fields (workload/code/maxBudget/constructor)', `ack=${JSON.stringify(r)} (unknown keys are stripped by zod, not rejected); plan workload=${specWorkload}`);
  check(G, 'extra fields have no effect (workload stays mandelbrot-v1)', specWorkload === 'mandelbrot-v1', `workload=${specWorkload}`);
  const r5 = await ackP(o3.s, 'job:create', { ...JOB, budget: 1 });
  check(G, 'second job:create while active rejected', r5.ok === false, JSON.stringify(r5));
  const w2 = await mkWorker(o3.roomId, { share: false, register: false });
  const rr = await ackP(w2.s, 'worker:register', JSON.parse('{"label":"p","capabilities":{"cores":2,"userAgentClass":"desktop","benchItersPerMs":5,"maxConcurrent":1},"__proto__":{"polluted":1},"workerId":"w-evil","earned":"999999"}'));
  await sleep(200);
  const wp = o3.of('worker:updated').filter((x) => x.label === 'p').at(-1);
  check(G, 'extra fields cannot overwrite workerId/earned; no prototype pollution', rr.ok && wp && wp.workerId === w2.workerId && wp.earned === '0' && ({}).polluted === undefined, `workerId=${wp?.workerId} earned=${wp?.earned}`);
  w.s.emit('task:completed', null, null); w.s.emit('task:completed', 'x', 'y'); w.s.emit('task:completed', { assignmentId: 'a'.repeat(65), computeMs: -1 }, new ArrayBuffer(4));
  w.s.emit('task:completed', { assignmentId: 'x', computeMs: 1e9 }, new ArrayBuffer(4)); w.s.emit('task:completed');
  w.s.emit('task:progress', { assignmentId: 1, fraction: 9 }); w.s.emit('worker:heartbeat', 'x'.repeat(1000));
  w.s.emit('no:such:event', { a: 1 });
  await sleep(500);
  check(G, 'garbage task:completed/progress/unknown events tolerated', w.s.connected && await healthy(), `worker socket connected=${w.s.connected}`);
  check(G, 'server answers /healthz after malformed-payload barrage', await healthy(), 'GET /healthz -> {"ok":true}');
  check(G, 'server process still alive', server.exitCode === null, `exitCode=${server.exitCode}`);
}

/* 3. replay */
async function t3() {
  const G = '3-replay';
  const o = await mkOwner(); const a = await mkWorker(o.roomId);
  await startJob(o); await until(() => a.tasks.length === 4);
  a.complete(a.tasks[0]); await until(() => o.accepted.length === 1);
  const before = o.job().acceptedTiles;
  a.complete(a.tasks[0]);
  a.complete(a.tasks[0], new ArrayBuffer(8));
  await until(() => a.rejects().length >= 2, 3000);
  const rj = a.rejects();
  check(G, 'replayed assignmentId -> task:rejected(duplicate)', rj.length >= 2 && rj.every((x) => x.reason === 'duplicate' && x.assignmentId === a.tasks[0].assignmentId), JSON.stringify(rj.map((x) => x.reason)));
  await sleep(300);
  check(G, 'accepted count unchanged after replay', o.accepted.length === 1 && o.job().acceptedTiles === before, `tile:accepted events=${o.accepted.length}, job.acceptedTiles=${o.job().acceptedTiles}`);
  for (const t of a.tasks.slice(1)) a.complete(t);
  const ok = await until(() => o.completed(), 15000);
  a.complete(a.tasks[1]); await sleep(300);
  check(G, 'job completes with exactly 4 accepted tiles (no double-count)', ok && o.accepted.length === 4 && o.job().acceptedTiles === 4, `accepted=${o.accepted.length}`);
  check(G, 'assembled image identical to local render', o.identical(), 'byte-compare vs renderTile full frame');
  check(G, 'completion after job finished is still rejected (duplicate)', a.rejects().length >= 3, `rejections=${a.rejects().length}`);
}

/* 4. cross-worker injection */
async function t4() {
  const G = '4-cross-worker';
  const o = await mkOwner(); const a = await mkWorker(o.roomId); const b = await mkWorker(o.roomId);
  await startJob(o); await until(() => a.tasks.length + b.tasks.length === 4);
  info(G, 'tile split', `A=${a.tasks.length} B=${b.tasks.length}`);
  const stolen = a.tasks[0];
  b.complete(stolen);
  await until(() => b.rejects().length >= 1, 3000);
  const rj = b.rejects()[0];
  check(G, 'B submitting A\'s assignmentId (correct pixels) -> rejected wrong_worker', rj?.reason === 'wrong_worker', JSON.stringify(rj));
  await sleep(200);
  check(G, 'no tile accepted from injection', o.accepted.length === 0, `accepted=${o.accepted.length}`);
  a.complete(stolen); await until(() => o.accepted.length === 1);
  check(G, 'A\'s assignment not burned by B\'s attempt; A completes it, attributed to A', o.accepted[0]?.workerId === a.workerId, `workerId=${o.accepted[0]?.workerId} A=${a.workerId}`);
  for (const t of a.tasks.slice(1)) a.complete(t);
  for (const t of b.tasks) b.complete(t);
  check(G, 'job completes honestly', await until(() => o.completed(), 15000) && o.identical(), `accepted=${o.accepted.length}`);
}

/* 5. forged / wrong-length buffers */
async function t5() {
  const G = '5-forged';
  const o = await mkOwner(); const bad = await mkWorker(o.roomId); const good = await mkWorker(o.roomId, { auto: true });
  await startJob(o); await until(() => bad.tasks.length >= 2);
  info(G, 'tile split', `bad=${bad.tasks.length} honest=${good.tasks.length}`);
  const px = (t) => t.rect.w * t.rect.h * 2;
  bad.complete(bad.tasks[0], new ArrayBuffer(10));
  bad.complete(bad.tasks[1], new ArrayBuffer(px(bad.tasks[1])));
  if (bad.tasks[2]) bad.complete(bad.tasks[2], toBuf(new Uint16Array(randomBytes(px(bad.tasks[2])).buffer.slice(0))));
  if (bad.tasks[3]) bad.complete(bad.tasks[3], new ArrayBuffer(px(bad.tasks[3]) + 2));
  bad.s.emit('task:completed', { assignmentId: 'whatever', computeMs: 1 }, 'not-a-buffer');
  await until(() => bad.rejects().length >= Math.min(bad.tasks.length, 4), 4000);
  const rs = bad.rejects().map((x) => x.reason);
  check(G, 'wrong length -> bad_length', rs[0] === 'bad_length', JSON.stringify(rs));
  check(G, 'right-length all-zeros -> spot_check_failed', rs[1] === 'spot_check_failed', JSON.stringify(rs));
  if (bad.tasks[2]) check(G, 'right-length random bytes -> spot_check_failed', rs[2] === 'spot_check_failed', JSON.stringify(rs));
  check(G, 'non-binary buffer -> error event, no state change', await until(() => bad.of('error').some((e) => /invalid task:completed/.test(e?.error)), 2000), JSON.stringify(bad.of('error')));
  check(G, 'forged data never accepted so far', o.accepted.every((t) => t.workerId === good.workerId), `accepted workers=${[...new Set(o.accepted.map((t) => t.workerId))]}`);
  const done = await until(() => o.completed(), 20000);
  check(G, 'rejected tiles re-assigned to honest worker and job completes', done && o.accepted.length === 4 && o.accepted.every((t) => t.workerId === good.workerId), `accepted=${o.accepted.length}, all from honest=${o.accepted.every((t) => t.workerId === good.workerId)}`);
  check(G, 'assembled image identical to local render (forgeries absent)', o.identical(), 'byte-compare');
  check(G, 'forger not re-assigned the tiles it failed', good.tasks.length === 4, `honest worker received ${good.tasks.length}/4 tasks (own 2 + the forger's rejected tiles); forger received ${bad.tasks.length}`);
}

/* 6. stale assignment (waits ~32s) */
async function t6() {
  const G = '6-stale';
  const o = await mkOwner(); const s = await mkWorker(o.roomId, { bench: 1000 });
  await startJob(o); await until(() => s.tasks.length === 4);
  const h = await mkWorker(o.roomId, { bench: 5000, auto: true });
  const t0 = Date.now();
  const revoked = await until(() => o.of('task:reassigned').length >= 4, 45000);
  const waited = ((Date.now() - t0) / 1000).toFixed(1);
  check(G, 'tiles held past 30s deadline are revoked (task:reassigned reason=timeout)', revoked && o.of('task:reassigned').every((r) => r.reason === 'timeout'), `after ${waited}s: ${JSON.stringify(o.of('task:reassigned').map((r) => r.reason))}`);
  check(G, 'stale worker was notified', s.of('task:reassigned').length >= 4, `S got ${s.of('task:reassigned').length} task:reassigned`);
  await until(() => h.tasks.length >= 4, 5000);
  check(G, 'tiles reassigned to the other worker', h.tasks.length >= 4, `H received ${h.tasks.length} tasks`);
  for (const t of s.tasks) s.complete(t);
  await until(() => s.rejects().length >= 4, 4000);
  check(G, 'late completions with old assignmentIds rejected (stale)', s.rejects().length >= 4 && s.rejects().every((r) => r.reason === 'stale'), JSON.stringify(s.rejects().map((r) => r.reason)));
  const ok = await until(() => o.completed(), 20000);
  check(G, 'job completes via the other worker; all tiles credited to H', ok && o.accepted.length === 4 && o.accepted.every((t) => t.workerId === h.workerId) && o.identical(), `accepted=${o.accepted.length}`);
}

/* 7. disconnect mid-task */
async function t7() {
  const G = '7-disconnect';
  const o = await mkOwner(); const d = await mkWorker(o.roomId, { bench: 1000 });
  await startJob(o); await until(() => d.tasks.length === 4);
  const h = await mkWorker(o.roomId, { bench: 1000, auto: true });
  d.s.disconnect();
  const ok = await until(() => o.of('task:reassigned').length >= 4, 5000);
  check(G, 'owner sees task:reassigned (worker_left) for every held tile', ok && o.of('task:reassigned').every((r) => r.reason === 'worker_left' && r.fromWorkerId === d.workerId), JSON.stringify(o.of('task:reassigned').map((r) => r.reason)));
  check(G, 'owner sees worker:disconnect', o.of('worker:disconnect').some((x) => x.workerId === d.workerId), 'worker:disconnect observed');
  const done = await until(() => o.completed(), 20000);
  check(G, 'job still completes via remaining worker, image identical', done && o.accepted.length === 4 && o.identical(), `accepted=${o.accepted.length}, H tasks=${h.tasks.length}`);
}

/* 8. rate limiting */
async function t8() {
  const G = '8-ratelimit';
  const o = await mkOwner(); const f = await mkWorker(o.roomId, { share: false, register: false });
  const N = 2000; let acked = 0; let limitedAcks = 0;
  for (let i = 0; i < N; i++) f.s.emit('room:join', { roomId: o.roomId, role: 'worker' }, (r) => { if (r && r.error === 'rate_limited') limitedAcks++; else acked++; });
  const lat = [];
  for (let i = 0; i < 5; i++) { const t = Date.now(); const r = await ackP(o.s, 'job:cancel', {}); lat.push(r.timeout ? 99999 : Date.now() - t); await sleep(50); }
  await sleep(1500);
  const errs = f.events.filter((e) => e.n === 'error' || e.n === 'connect_error');
  check(G, 'other socket stays responsive during flood', Math.max(...lat) < 1500, `owner ack latencies ms=${lat.join(',')}`);
  check(G, `flooding socket throttled (acks ${acked}/${N})`, acked < N * 0.5, `acked=${acked} of ${N} sent (bucket 120 + 60/s)`);
  const limited = limitedAcks > 0 || f.events.some((e) => JSON.stringify(e.a).includes('rate_limited'));
  record(G, 'flooder receives explicit rate_limited error', limited ? 'PASS' : 'INFO', limited ? `rate_limited acks=${limitedAcks}, error events=${errs.length}` : `NOT observed client-side: socket.io packet-middleware errors surface on the server socket only; dropped events get no ack. client error events=${errs.length}`);
  check(G, 'server healthy after flood', await healthy(), `flooder connected=${f.s.connected}`);
  await sleep(2500);
  const r = await ackP(f.s, 'room:join', { roomId: o.roomId, role: 'worker' });
  check(G, 'flooder recovers after bucket refills', !r.timeout, JSON.stringify(r));
}

/* 9. payload cap */
async function t9() {
  const G = '9-payload-cap';
  const o = await mkOwner(); const w = await mkWorker(o.roomId);
  await startJob(o); await until(() => w.tasks.length === 4);
  let dc = null; w.s.on('disconnect', (r) => { dc = r; });
  w.s.emit('task:completed', { assignmentId: w.tasks[0].assignmentId, computeMs: 1 }, new Uint8Array(3 * 1024 * 1024).buffer);
  const dropped = await until(() => dc !== null, 5000);
  check(G, '3MB binary in task:completed -> connection dropped', dropped, `disconnect reason=${dc}`);
  check(G, 'no tile accepted from oversized payload', o.accepted.length === 0, `accepted=${o.accepted.length}`);
  check(G, 'server healthy after oversize payload', await healthy() && server.exitCode === null, '/healthz ok, process alive');
  check(G, 'dropped worker\'s tiles revoked (worker_left)', await until(() => o.of('task:reassigned').length === 4, 4000), `reassigned=${o.of('task:reassigned').length}`);
  const o2 = await mkOwner(); let dc2 = null; o2.s.on('disconnect', (r) => { dc2 = r; });
  o2.s.emit('job:create', { prompt: 'x'.repeat(3 * 1024 * 1024), budget: 1 }, () => {});
  check(G, '3MB JSON payload on job:create -> connection dropped', await until(() => dc2 !== null, 5000), `disconnect reason=${dc2}`);
}

/* 10. sharing gate / revocation */
async function t10() {
  const G = '10-sharing';
  const o = await mkOwner(); const w = await mkWorker(o.roomId, { share: false, register: false });
  const r1 = await ackP(w.s, 'worker:availability', { sharing: true });
  check(G, 'share without registering/benchmark rejected', r1.ok === false, JSON.stringify(r1));
  const r2 = await ackP(w.s, 'worker:register', { label: 'zero', capabilities: { cores: 1, userAgentClass: 'unknown', benchItersPerMs: 0, maxConcurrent: 1 } });
  const r3 = await ackP(w.s, 'worker:availability', { sharing: true });
  check(G, 'share with benchItersPerMs=0 rejected', r2.ok && r3.ok === false, JSON.stringify(r3));
  await ackP(w.s, 'worker:register', { label: 'real', capabilities: { cores: 4, userAgentClass: 'desktop', benchItersPerMs: 500, maxConcurrent: 4 } });
  const r4 = await ackP(w.s, 'worker:availability', { sharing: true });
  check(G, 'share after valid benchmark accepted', r4.ok === true, JSON.stringify(r4));
  await startJob(o); await until(() => w.tasks.length === 4);
  const t0 = Date.now();
  await ackP(w.s, 'worker:availability', { sharing: false });
  const ok = await until(() => w.of('task:reassigned').length === 4 && o.of('task:reassigned').length === 4, 3000);
  check(G, 'stop sharing -> all assigned tiles revoked immediately (stopped_sharing)', ok && w.of('task:reassigned').every((r) => r.reason === 'stopped_sharing'), `${Date.now() - t0} ms, reasons=${JSON.stringify(w.of('task:reassigned').map((r) => r.reason))}`);
  const wu = o.of('worker:updated').filter((x) => x.workerId === w.workerId).at(-1);
  check(G, 'worker public state: sharing=false, activeTasks=0', wu && wu.sharing === false && wu.activeTasks === 0, JSON.stringify({ sharing: wu?.sharing, active: wu?.activeTasks }));
  w.complete(w.tasks[0]); await until(() => w.rejects().length >= 1, 3000);
  check(G, 'completion of revoked tile rejected (stale), nothing accepted', w.rejects()[0]?.reason === 'stale' && o.accepted.length === 0, JSON.stringify(w.rejects()[0]));
  await sleep(1000);
  check(G, 'no new tiles assigned to non-sharing worker', w.tasks.length === 4, `tasks received=${w.tasks.length}`);
}

/* 11. non-member sockets */
async function t11() {
  const G = '11-nonmember';
  const o = await mkOwner(); const w = await mkWorker(o.roomId);
  await startJob(o); await until(() => w.tasks.length === 4);
  const x = connect(); await x.ready;
  const stolen = w.tasks[0];
  x.s.emit('task:completed', { assignmentId: stolen.assignmentId, computeMs: 1 }, honestBuf(stolen));
  const av = await ackP(x.s, 'worker:availability', { sharing: true });
  const rg = await ackP(x.s, 'worker:register', { label: 'x', capabilities: { cores: 1, userAgentClass: 'unknown', benchItersPerMs: 1, maxConcurrent: 1 } });
  const jc = await ackP(x.s, 'job:create', JOB); const jx = await ackP(x.s, 'job:cancel', {});
  x.s.emit('worker:heartbeat'); x.s.emit('task:progress', { assignmentId: stolen.assignmentId, fraction: 1 });
  await sleep(500);
  check(G, 'non-member task:completed with a real assignmentId has no effect', o.accepted.length === 0 && w.rejects().length === 0, `accepted=${o.accepted.length}`);
  check(G, 'non-member worker:availability rejected', av.ok === false, JSON.stringify(av));
  check(G, 'non-member worker:register rejected', rg.ok === false, JSON.stringify(rg));
  check(G, 'non-member job:create / job:cancel rejected', jc.error === 'owner only' && jx.error === 'owner only', JSON.stringify([jc, jx]));
  check(G, 'non-member receives no room broadcasts', x.events.length === 0, `events received=${x.events.map((e) => e.n)}`);
  o.s.emit('task:completed', { assignmentId: stolen.assignmentId, computeMs: 1 }, honestBuf(stolen));
  const oa = await ackP(o.s, 'worker:availability', { sharing: true });
  await sleep(300);
  check(G, 'owner socket cannot act as worker (task:completed / availability)', oa.ok === false && o.accepted.length === 0, JSON.stringify(oa));
  const o2 = await mkOwner(); const w2 = await mkWorker(o2.roomId);
  w2.complete(stolen); await until(() => w2.rejects().length >= 1, 3000);
  check(G, 'worker in room B cannot complete room A assignment (cross-room)', w2.rejects()[0]?.reason === 'unknown_assignment' && o.accepted.length === 0, JSON.stringify(w2.rejects()[0]));
  check(G, 'worker never receives owner-only events (tile:accepted)', !w.events.some((e) => e.n === 'tile:accepted'), `worker events seen: ${[...new Set(w.events.map((e) => e.n))]}`);
  w.complete(stolen); check(G, 'legitimate worker still completes its tile', await until(() => o.accepted.length === 1, 3000), `accepted=${o.accepted.length}`);
}

/* 12. CORS / origin */
async function t12() {
  const G = '12-cors';
  const req = (method, extra) => new Promise((res) => {
    const r = http.request({ host: 'localhost', port: PORT, path: '/socket.io/?EIO=4&transport=polling', method, headers: extra }, (resp) => { resp.resume(); resp.on('end', () => res({ status: resp.statusCode, acao: resp.headers['access-control-allow-origin'], acac: resp.headers['access-control-allow-credentials'] })); });
    r.on('error', (e) => res({ error: e.message })); r.end();
  });
  const evil = { Origin: 'http://evil.example' };
  info(G, 'polling GET from Origin evil.example', JSON.stringify(await req('GET', evil)));
  info(G, 'preflight OPTIONS from Origin evil.example', JSON.stringify(await req('OPTIONS', { ...evil, 'Access-Control-Request-Method': 'GET' })));
  const r = await req('GET', evil);
  check(G, 'no Access-Control-Allow-Origin header emitted for foreign origin (browser would block XHR polling)', r.acao === undefined, `ACAO=${r.acao}`);
  const s = io(URL_, { transports: ['websocket'], forceNew: true, reconnection: false, extraHeaders: evil }); socks.push(s);
  const res = await new Promise((rs) => { s.on('connect', () => rs('connected')); s.on('connect_error', (e) => rs('connect_error: ' + e.message)); setTimeout(() => rs('timeout'), 4000); });
  info(G, 'raw WebSocket handshake with foreign Origin header', `${res} (WebSocket is not governed by CORS; any non-browser client can set Origin. Authorization relies on ownerToken/assignmentId, not Origin.)`);
  const ev = await ackP(s, 'job:create', JOB);
  check(G, 'foreign-origin socket still gets no privileges (job:create -> owner only)', ev.error === 'owner only', JSON.stringify(ev));
}

const groups = [t1, t2, t3, t4, t5, t7, t8, t9, t10, t11, t12];
async function main() {
  await startServer();
  console.log('server up on', PORT);
  const slow = t6().catch((e) => record('6-stale', 'test crashed', 'FAIL', e.stack)); // ~35s, own room, concurrent
  for (const g of groups) { try { await g(); } catch (e) { record(g.name, 'test crashed', 'FAIL', e.stack?.split('\n').slice(0, 3).join(' | ')); } }
  await slow;
  check('final', 'server healthy and alive at end of run', await healthy() && server.exitCode === null, `exitCode=${server.exitCode}`);
  const crash = /uncaught|unhandled|TypeError|ReferenceError/i.test(server.serverLog());
  check('final', 'server log contains no uncaught exceptions', !crash, crash ? server.serverLog().slice(-400) : 'scanned server stdout/stderr');
  const c = (s) => results.filter((r) => r.status === s).length;
  console.log(`\nSUMMARY: ${c('PASS')} PASS, ${c('FAIL')} FAIL, ${c('INFO')} INFO`);
  writeFileSync(path.join(here, 'results.json'), JSON.stringify({ ranAt: new Date().toISOString(), results }, null, 2));
  for (const s of socks) try { s.disconnect(); } catch {}
  server.kill();
  process.exit(c('FAIL') ? 1 : 0);
}
process.on('exit', () => { try { server?.kill(); } catch {} });
main().catch((e) => { console.error(e); try { server?.kill(); } catch {} process.exit(2); });
