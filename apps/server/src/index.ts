import { config as loadEnv } from 'dotenv';
import express from 'express';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Server, type Socket } from 'socket.io';
import {
  EV, JobCreateSchema, RoomJoinSchema, TaskCompletedSchema, TaskProgressSchema,
  WorkerAvailabilitySchema, WorkerLeaveSchema, WorkerRegisterSchema, ProviderSetSchema, RecruitRespondSchema,
} from '@swarmos/shared';
import { randomBytes } from 'node:crypto';
import { RoomManager, type Room, type WorkerRec } from './rooms';
import { Orchestrator } from './orchestrator';
import { createPlanner, LlmPlanner } from './planner';
import { IdentityService } from './identity';
import { SettlementService } from './settlement';
import { Journal } from './journal';
import { PacketLimiter } from './ratelimit';
import { mountWalletApi } from './walletApi';
import { mountUploadRoute } from './uploads';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../..');
loadEnv({ path: path.join(repoRoot, '.env') }); // root .env regardless of cwd (npm -w runs in apps/server)
// Accept mis-cased provider keys (e.g. Gemini_API_Key): Windows env is case-insensitive, Linux (Railway) is not.
for (const want of ['GEMINI_API_KEY', 'ANTHROPIC_API_KEY']) {
  if (process.env[want]) continue;
  const k = Object.keys(process.env).find((x) => x.toUpperCase() === want);
  if (k) process.env[want] = process.env[k];
}
const dist = path.resolve(here, '../../web/dist');

const PORT = Number(process.env.PORT ?? 8787);
const app = express();
app.disable('x-powered-by');
// Build provenance: deploy writes build-info.json ({commit, builtAt}) from `git rev-parse HEAD` before upload.
app.get('/api/version', (_q, r) => {
  try { const b = JSON.parse(fs.readFileSync(path.join(repoRoot, 'build-info.json'), 'utf8')); r.json({ commit: b.commit ?? null, builtAt: b.builtAt ?? null }); }
  catch { r.json({ commit: null }); }
});
app.get('/healthz', (_q, r) => r.json({ ok: true }));
if (fs.existsSync(dist)) {
  app.use(express.static(dist));
  // SPA fallback — never shadow API or Socket.IO paths.
  app.get(/^\/(?!api\/|socket\.io\/).*/, (_q, r) => r.sendFile(path.join(dist, 'index.html')));
}
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 2 * 1024 * 1024, cors: { origin: process.env.CORS_ORIGIN?.split(',') ?? false } });

const rooms = new RoomManager();
const planner = createPlanner();
const identity = new IdentityService();
const journal = new Journal();
const settlement = new SettlementService(repoRoot, journal);
if (settlement.enabled) {
  settlement.onResolved = (e) => orch.resolvePayment(e);
  setInterval(() => void settlement.recoverJournal((k, t) => console.log(`[journal:${k}]`, t)), 120_000).unref();
  void settlement.refreshCapacity();
  setInterval(() => void settlement.refreshCapacity(), 60_000).unref();
  settlement.recoverJournal((k, t) => console.log(`[journal:${k}]`, t)).then(
    (r) => { if (r.confirmed + r.failed) console.log('[journal] recovery', JSON.stringify(r)); },
    (e) => console.warn('[journal] recovery failed:', (e as Error).message),
  );
}
rooms.infra = () => ({
  ens: identity.publicInfo(true),
  settlement: { ...settlement.publicInfo(), network: 'tachi-signet' as const },
  planner: planner instanceof LlmPlanner
    ? { kind: 'llm' as const, model: (planner as unknown as { provider: { model: string } }).provider.model }
    : { kind: 'deterministic' as const, model: null },
});
console.log('[infra]', JSON.stringify(rooms.infra()));
const orch = new Orchestrator(io, rooms, planner, identity, settlement, { recruitWaitMs: 60_000 });
// Owner uploads (images / matrices): HTTP, owner-token auth, in-memory only (see uploads.ts). Mounted before the SPA fallback.
mountUploadRoute(app, rooms, orch.uploads);
// Room GC: evict rooms idle (no sockets, nothing in flight) for ROOM_IDLE_MS (default 15 min); never during a job or settlement.
setInterval(() => {
  const gone = rooms.sweep((id) => io.sockets.adapter.rooms.get(id)?.size ?? 0, (r) => orch.isBusy(r), Number(process.env.ROOM_IDLE_MS ?? 15 * 60_000));
  for (const r of gone) orch.forgetRoom(r);
}, 60_000).unref();
// Providers directory to owners: ProviderPublic only, throttled to <= 1 per second.
let dirTimer: ReturnType<typeof setTimeout> | null = null; let dirLast = 0;
const sendDirectory = (to: { emit: (ev: string, p: unknown) => void }) => { const providers = orch.registry.directory(); to.emit(EV.providersDirectory, { count: providers.length, providers }); };
orch.registry.onChange = () => {
  if (dirTimer) return;
  dirTimer = setTimeout(() => { dirTimer = null; dirLast = Date.now(); sendDirectory(io.to('owners')); }, Math.max(0, 1000 - (Date.now() - dirLast)));
  dirTimer.unref?.();
};
setInterval(() => orch.sweepProviders(), 5_000).unref();
mountWalletApi(app, { rpcUrl: process.env.TACHI_RPC_URL ?? 'https://rpc-signet.tachibtc.com', token: settlement.deployment?.token ?? null, journal: () => journal.load() });
app.get('/api/infra', (_q, r) => r.json(rooms.infra!()));

interface SockData { roomId?: string; role?: 'owner' | 'worker'; workerId?: string; bucket: PacketLimiter }
const dataOf = (s: Socket) => s.data as SockData;
const toArrayBuffer = (v: unknown): ArrayBuffer | null => {
  if (v instanceof ArrayBuffer) return v;
  if (ArrayBuffer.isView(v)) return v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength) as ArrayBuffer;
  return null;
};
type Ack = (r: unknown) => void;
const ackOf = (a: unknown): Ack => (typeof a === 'function' ? (a as Ack) : () => {});

io.on('connection', (socket) => {
  const d = dataOf(socket);
  d.bucket = new PacketLimiter();
  let lastLimitNotice = 0;
  socket.use((pkt, next) => {
    if (d.bucket.take(pkt[0])) return next();
    const ack = pkt[pkt.length - 1];
    if (typeof ack === 'function') (ack as Ack)({ ok: false, error: 'rate_limited' });
    else if (Date.now() - lastLimitNotice > 1000) { lastLimitNotice = Date.now(); socket.emit(EV.error, { error: 'rate_limited' }); }
    // drop the packet without passing an Error (socket.io would only emit it locally)
  });
  socket.on('error', () => {});

  const room = (): Room | undefined => (d.roomId ? rooms.get(d.roomId) : undefined);
  const ownerRoom = (): Room | undefined => (d.role === 'owner' ? room() : undefined);
  const workerRec = (): { room: Room; w: WorkerRec } | undefined => {
    const r = room(); const w = d.workerId ? r?.workers.get(d.workerId) : undefined;
    return r && w && d.role === 'worker' && w.socketId === socket.id ? { room: r, w } : undefined;
  };

  socket.on(EV.roomCreate, (ack?: Ack) => {
    const a = ackOf(ack);
    if (orch.registry.bySocket(socket.id)) return a({ ok: false, error: 'already a provider' }); // a provider socket must not also own/join a room
    const r = rooms.create();
    if (!r) return a({ ok: false, error: 'server full' });
    d.roomId = r.id; d.role = 'owner';
    socket.join([r.id, r.id + ':owner', 'owners']);
    rooms.log(r, 'think', 'swarm created; waiting for workers to join');
    a({ ok: true, roomId: r.id, ownerToken: r.ownerToken, state: rooms.state(r) });
    sendDirectory(socket);
  });

  socket.on(EV.roomJoin, (payload: unknown, ack?: Ack) => {
    const a = ackOf(ack);
    const p = RoomJoinSchema.safeParse(payload);
    if (!p.success) return a({ ok: false, error: 'invalid payload' });
    const r = rooms.get(p.data.roomId);
    if (!r) return a({ ok: false, error: 'room not found' });
    if (orch.registry.bySocket(socket.id)) return a({ ok: false, error: 'already a provider' }); // else one socket could be a worker in two rooms
    if (d.roomId && !(d.roomId === r.id && d.role === 'owner' && p.data.role === 'owner')) return a({ ok: false, error: 'already joined' });
    if (p.data.role === 'owner') {
      if (!rooms.verifyOwner(r, p.data.ownerToken)) return a({ ok: false, error: 'bad owner token' });
      d.roomId = r.id; d.role = 'owner';
      socket.join([r.id, r.id + ':owner', 'owners']);
      a({ ok: true, state: rooms.state(r) });
      sendDirectory(socket);
      orch.replayTiles(r, socket.id);
      return;
    }
    const rec = rooms.addWorker(r, socket.id, p.data.sessionToken);
    if (!rec) return a({ ok: false, error: 'room full' });
    d.roomId = r.id; d.role = 'worker'; d.workerId = rec.pub.workerId;
    socket.join(r.id);
    rec.nonce = randomBytes(16).toString('hex'); rec.identityEstablished = false; // fresh session-bound key-proof nonce on every (re)join
    a({ ok: true, workerId: rec.pub.workerId, sessionToken: rec.sessionToken, nonce: rec.nonce, state: { ...rooms.state(r), log: [] } });
    orch.log(r, 'discover', `worker ${rec.pub.label} joined the room`);
    io.to(r.id).emit(EV.workerJoined, rec.pub);
  });

  socket.on(EV.workerRegister, (payload: unknown, ack?: Ack) => {
    const a = ackOf(ack);
    const x = workerRec(); if (!x) return a({ ok: false, error: 'not a worker in a room' });
    const p = WorkerRegisterSchema.safeParse(payload);
    if (!p.success) return a({ ok: false, error: 'invalid payload' });
    x.w.pub.label = p.data.label; x.w.pub.capabilities = p.data.capabilities;
    if (p.data.workloads) x.w.pub.consent = [...new Set(p.data.workloads)]; // device consent, applied before scheduling sees it
    orch.log(x.room, 'discover', `discovered worker ${p.data.label}: ${p.data.capabilities.cores} cores, ${p.data.capabilities.benchItersPerMs.toFixed(0)} iters/ms, max ${p.data.capabilities.maxConcurrent} concurrent`);
    orch.syncWorker(x.room, x.w);
    a({ ok: true });
    void orch.registerIdentity(x.room, x.w, { ensName: p.data.ensName, payoutAddress: p.data.payoutAddress, proof: p.data.proof, workloads: p.data.workloads });
  });

  socket.on(EV.workerAvailability, (payload: unknown, ack?: Ack) => {
    const a = ackOf(ack);
    const x = workerRec(); if (!x) return a({ ok: false, error: 'not a worker in a room' });
    const p = WorkerAvailabilitySchema.safeParse(payload);
    if (!p.success) return a({ ok: false, error: 'invalid payload' });
    if (p.data.sharing && x.w.pub.capabilities.benchItersPerMs <= 0) return a({ ok: false, error: 'register with a benchmark first' });
    x.w.pub.sharing = p.data.sharing;
    x.w.holdUntil = undefined; // client is mounted and listening
    orch.log(x.room, 'discover', `${x.w.pub.label} ${p.data.sharing ? 'is now sharing compute' : 'stopped sharing compute'}`);
    orch.syncWorker(x.room, x.w);
    a({ ok: true });
  });

  socket.on(EV.workerLeave, (payload: unknown, ack?: Ack) => {
    const a = ackOf(ack);
    const x = workerRec(); if (!x) return a({ ok: false, error: 'not a worker in a room' });
    if (!WorkerLeaveSchema.safeParse(payload ?? {}).success) return a({ ok: false, error: 'invalid payload' });
    orch.leaveJob(x.room, x.w);
    a({ ok: true });
  });

  socket.on(EV.workerHeartbeat, () => { const x = workerRec(); if (x) x.w.lastSeen = Date.now(); orch.registry.touch(socket.id); });

  // ── discoverable providers (DECISIONS #13): sockets with no room
  socket.on(EV.providerHello, (_p: unknown, ack?: Ack) => {
    if (d.roomId) return ackOf(ack)({ ok: false, error: 'already in a room' });
    ackOf(ack)(orch.providerHello(socket.id));
  });
  socket.on(EV.providerSet, (payload: unknown, ack?: Ack) => {
    const a = ackOf(ack);
    const p = ProviderSetSchema.safeParse(payload);
    if (!p.success) return a({ ok: false, error: 'invalid payload' });
    a(orch.providerSet(socket.id, p.data));
  });
  socket.on(EV.recruitRespond, (payload: unknown, ack?: Ack) => {
    const a = ackOf(ack);
    const p = RecruitRespondSchema.safeParse(payload);
    if (!p.success) return a({ ok: false, error: 'invalid payload' });
    a(orch.providerRespond(socket.id, p.data.invitationId, p.data.accept));
  });

  socket.on(EV.taskAccepted, () => { /* worker ack of receipt; server state already 'assigned' until verified */ });
  socket.on(EV.taskProgress, (payload: unknown) => {
    if (!workerRec() || !TaskProgressSchema.safeParse(payload).success) return;
  });

  socket.on(EV.taskCompleted, (meta: unknown, buffer: unknown) => {
    const x = workerRec(); if (!x) return;
    const p = TaskCompletedSchema.safeParse(meta);
    const buf = toArrayBuffer(buffer);
    if (!p.success || !buf) return socket.emit(EV.error, { error: 'invalid task:completed payload' });
    orch.handleCompletion(x.room, x.w, p.data.assignmentId, p.data.computeMs, buf);
  });

  socket.on(EV.jobCreate, async (payload: unknown, ack?: Ack) => {
    const a = ackOf(ack);
    const r = ownerRoom(); if (!r) return a({ ok: false, error: 'owner only' });
    const p = JobCreateSchema.safeParse(payload);
    if (!p.success) return a({ ok: false, error: 'invalid payload' });
    a(await orch.createJob(r, p.data.prompt, p.data.budget, p.data.recruit, { uploadId: p.data.uploadId, shareDataConsent: p.data.shareDataConsent }));
  });

  socket.on(EV.jobCancel, (_p: unknown, ack?: Ack) => {
    const r = ownerRoom(); if (!r) return ackOf(ack)({ ok: false, error: 'owner only' });
    orch.cancelJob(r); ackOf(ack)({ ok: true });
  });

  socket.on('disconnect', () => {
    const x = workerRec();
    if (x) orch.workerLeft(x.room, x.w);
    orch.providerGone(socket.id);
  });
});

setInterval(() => { for (const r of rooms.all()) orch.tick(r); }, 1000).unref();

server.listen(PORT, () => console.log(`SwarmOS server on :${PORT}${fs.existsSync(dist) ? ' (serving web/dist)' : ''}`));
