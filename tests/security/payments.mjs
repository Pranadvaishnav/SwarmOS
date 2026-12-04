/**
 * Live leak test for the ENS / settlement boundary (real server, real sockets, NO chain access, NO real keys).
 *   node --import tsx tests/security/payments.mjs
 * Starts apps/server on :8796 with ENS and settlement ENABLED but pointed at unreachable RPCs whose URLs carry
 * canary secrets, plus dummy private keys. Everything the server emits (HTTP + every socket event in every room,
 * owner and worker views) is scanned for the canaries. Failure paths (ENS resolve, ENS issue, escrow) are forced.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { io } from 'socket.io-client';
import { createHash } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1';
import { evmAddressFromPubKey } from '@tachibtc/tachi-sdk-ts';
import { workerProofMessage } from '@swarmos/shared';

const PORT = 8796;
const URL_ = `http://localhost:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CANARY = { rpc: 'CANARYRPCKEY7731', tachi: 'CANARYTACHIKEY5519', dep: '0x' + 'ab'.repeat(32), coord: '0x' + 'cd'.repeat(32) };
let pass = 0, fail = 0;
const check = (name, ok, ev = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ev ? ' :: ' + ev : ''}`); };

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'swpay-live-'));
const server = spawn(process.execPath, ['--import', 'tsx', 'apps/server/src/index.ts'], {
  env: { ...process.env, PORT: String(PORT), DATA_DIR: dataDir, GEMINI_API_KEY: '', ANTHROPIC_API_KEY: '', ENS_DISABLED: '', SETTLEMENT_DISABLED: '',
    SEPOLIA_RPC_URL: `http://127.0.0.1:9/v3/${CANARY.rpc}`, ENS_PARENT_NAME: 'swarmos.eth', SEPOLIA_DEPLOYER_PRIVATE_KEY: CANARY.dep,
    TACHI_RPC_URL: `http://127.0.0.1:9/${CANARY.tachi}`, TACHI_COORDINATOR_PRIVATE_KEY: CANARY.coord },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let slog = ''; server.stdout.on('data', (d) => (slog += d)); server.stderr.on('data', (d) => (slog += d));
const seen = []; // everything observable by clients
const socks = [];
const ackP = (s, ev, ...a) => new Promise((res) => { const t = setTimeout(() => res({ timeout: true }), 5000); s.emit(ev, ...a, (r) => { clearTimeout(t); res(r); }); });
const conn = (label) => { const s = io(URL_, { transports: ['websocket'], forceNew: true, reconnection: false }); s.onAny((n, ...a) => seen.push({ label, n, body: JSON.stringify(a.map((x) => (x && x.byteLength !== undefined ? 'bin' : x))) })); socks.push(s); return new Promise((r) => s.on('connect', () => r(s))); };
const secretsIn = (text) => Object.entries(CANARY).filter(([, v]) => text.includes(v)).map(([k]) => k);

try {
  for (let i = 0; i < 100; i++) { try { if ((await (await fetch(URL_ + '/healthz')).json()).ok) break; } catch { /* wait */ } await sleep(200); }
  const http = { infra: await (await fetch(URL_ + '/api/infra')).text(), version: await (await fetch(URL_ + '/api/version')).text() };
  check('GET /api/infra has no canary secrets / keys', secretsIn(http.infra).length === 0, http.infra.slice(0, 200));
  check('GET /api/version has no canary secrets', secretsIn(http.version).length === 0, http.version);
  check('/api/infra shape is only enabled/network/parent/issuing/reason/capacity/addresses', !/(private|secret|rpc|http:\/\/|https:\/\/)/i.test(http.infra), '');

  const A = await conn('ownerA'); const ra = await ackP(A, 'room:create');
  const B = await conn('ownerB'); const rb = await ackP(B, 'room:create');
  check('owner tokens differ per room', ra.ownerToken !== rb.ownerToken);
  const W1 = await conn('worker1'); const j1 = await ackP(W1, 'room:join', { roomId: ra.roomId, role: 'worker' });
  const W2 = await conn('worker2'); const j2 = await ackP(W2, 'room:join', { roomId: ra.roomId, role: 'worker' });
  const caps = { cores: 4, userAgentClass: 'desktop', benchItersPerMs: 500, maxConcurrent: 4 };
  await ackP(W1, 'worker:register', { label: 'claimer', capabilities: caps, ensName: 'victim.swarmos.eth', payoutAddress: '0x' + 'e'.repeat(40) });
  // DECISIONS #12: issuance requires a key-ownership proof, so sign one (random throwaway key) to reach the issue -> RPC failure path.
  const pk = schnorr.utils.randomPrivateKey(); const pub = Buffer.from(schnorr.getPublicKey(pk)).toString('hex'); const addr = evmAddressFromPubKey(pub).toLowerCase();
  const sig = Buffer.from(schnorr.sign(createHash('sha256').update(workerProofMessage(ra.roomId, j2.nonce, addr), 'utf8').digest(), pk)).toString('hex');
  await ackP(W2, 'worker:register', { label: 'minter', capabilities: caps, payoutAddress: addr, proof: { pubKey: pub, sig } }); // forces ENS issue -> RPC failure
  await sleep(15000); // resolution / issue / retry timeouts
  const state = (await ackP(await conn('ownerA2'), 'room:join', { roomId: ra.roomId, role: 'owner', ownerToken: ra.ownerToken }));
  check('owner rejoin works with token', state.ok === true);
  const logs = JSON.stringify(state.state.log);
  check('identity failures are logged (path exercised)', /identity|ENS|resolv|issu/i.test(logs), logs.slice(-300));
  check('workers never ineligible-paid: no tiles/payments before any job', state.state.payments.length === 0);

  await ackP(W1, 'worker:availability', { sharing: true });
  const jr = await ackP(A, 'job:create', { prompt: '256x256 quick', budget: 1 });
  await sleep(1500);
  await ackP(A, 'job:cancel', {});
  await sleep(8000); // settlement/escrow failure path
  const state2 = await ackP(await conn('ownerA3'), 'room:join', { roomId: ra.roomId, role: 'owner', ownerToken: ra.ownerToken });
  check('ENS-unresolved workers received no tiles (job has 0 accepted, no payments)', (state2.state.job?.acceptedTiles ?? 0) === 0 && state2.state.payments.length === 0, JSON.stringify(jr));

  const all = seen.map((e) => e.body).join('\n') + JSON.stringify(state2) + JSON.stringify(state);
  check('no canary RPC key / private key in ANY socket event, state or log (all roles)', secretsIn(all).length === 0, secretsIn(all).join(',') || 'clean');
  const workerView = seen.filter((e) => e.label.startsWith('worker')).map((e) => e.body).join('\n') + JSON.stringify([j1, j2]);
  check('workers never see ownerToken (own room or other room)', !workerView.includes(ra.ownerToken) && !workerView.includes(rb.ownerToken));
  check('room B owner never receives room A data', !seen.filter((e) => e.label === 'ownerB').map((e) => e.body).join('').includes(ra.roomId));
  check('server stdout/stderr contains no canary secrets or private keys', secretsIn(slog).length === 0, secretsIn(slog).join(',') || 'clean');
  console.log(`\nRESULT ${pass} PASS / ${fail} FAIL`);
} finally {
  socks.forEach((s) => s.close()); server.kill();
  fs.rmSync(dataDir, { recursive: true, force: true });
}
process.exit(fail ? 1 : 0);
