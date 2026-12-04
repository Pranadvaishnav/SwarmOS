import 'dotenv/config';
import express from 'express';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Server, type Socket } from 'socket.io';
import {
  EV, JobCreateSchema, RoomJoinSchema, TaskCompletedSchema, TaskProgressSchema,
  WorkerAvailabilitySchema, WorkerRegisterSchema,
} from '@swarmos/shared';
import { RoomManager, type Room, type WorkerRec } from './rooms';
import { Orchestrator } from './orchestrator';
import { DeterministicPlanner } from './planner';
import { TokenBucket } from './ratelimit';
import { onWorkerRegistered } from './hooks';

const PORT = Number(process.env.PORT ?? 8787);
const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(here, '../../web/dist');

const app = express();
app.disable('x-powered-by');
app.get('/healthz', (_q, r) => r.json({ ok: true }));
if (fs.existsSync(dist)) {
  app.use(express.static(dist));
  app.get('*', (_q, r) => r.sendFile(path.join(dist, 'index.html')));
}
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 2 * 1024 * 1024, cors: { origin: process.env.CORS_ORIGIN?.split(',') ?? false } });

const rooms = new RoomManager();
const orch = new Orchestrator(io, rooms, new DeterministicPlanner());

interface SockData { roomId?: string; role?: 'owner' | 'worker'; workerId?: string; bucket: TokenBucket }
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
  d.bucket = new TokenBucket();
  socket.use((_pkt, next) => {
    if (d.bucket.take()) next(); else next(new Error('rate_limited'));
  });
  socket.on('error', () => {});

  const room = (): Room | undefined => (d.roomId ? rooms.get(d.roomId) : undefined);
  const ownerRoom = (): Room | undefined => (d.role === 'owner' ? room() : undefined);
  const workerRec = (): { room: Room; w: WorkerRec } | undefined => {
    const r = room(); const w = d.workerId ? r?.workers.get(d.workerId) : undefined;
    return r && w && d.role === 'worker' && w.socketId === socket.id ? { room: r, w } : undefined;
  };

  socket.on(EV.roomCreate, (ack?: Ack) => {
    const r = rooms.create();
    const a = ackOf(ack);
    if (!r) return a({ ok: false, error: 'server full' });
    d.roomId = r.id; d.role = 'owner';
    socket.join([r.id, r.id + ':owner']);
    rooms.log(r, 'think', 'swarm created; waiting for workers to join');
    a({ ok: true, roomId: r.id, ownerToken: r.ownerToken, state: rooms.state(r) });
  });

  socket.on(EV.roomJoin, (payload: unknown, ack?: Ack) => {
    const a = ackOf(ack);
    const p = RoomJoinSchema.safeParse(payload);
    if (!p.success) return a({ ok: false, error: 'invalid payload' });
    const r = rooms.get(p.data.roomId);
    if (!r) return a({ ok: false, error: 'room not found' });
    if (d.roomId && !(d.roomId === r.id && d.role === 'owner' && p.data.role === 'owner')) return a({ ok: false, error: 'already joined' });
    if (p.data.role === 'owner') {
      if (!rooms.verifyOwner(r, p.data.ownerToken)) return a({ ok: false, error: 'bad owner token' });
      d.roomId = r.id; d.role = 'owner';
      socket.join([r.id, r.id + ':owner']);
      a({ ok: true, state: rooms.state(r) });
      orch.replayTiles(r, socket.id);
      return;
    }
    const rec = rooms.addWorker(r, socket.id, p.data.sessionToken);
    if (!rec) return a({ ok: false, error: 'room full' });
    d.roomId = r.id; d.role = 'worker'; d.workerId = rec.pub.workerId;
    socket.join(r.id);
    a({ ok: true, workerId: rec.pub.workerId, sessionToken: rec.sessionToken, state: { ...rooms.state(r), log: [] } });
    orch.log(r, 'discover', `worker ${rec.pub.label} joined the room`);
    io.to(r.id).emit(EV.workerJoined, rec.pub);
  });

  socket.on(EV.workerRegister, (payload: unknown, ack?: Ack) => {
    const a = ackOf(ack);
    const x = workerRec(); if (!x) return a({ ok: false, error: 'not a worker in a room' });
    const p = WorkerRegisterSchema.safeParse(payload);
    if (!p.success) return a({ ok: false, error: 'invalid payload' });
    x.w.pub.label = p.data.label; x.w.pub.capabilities = p.data.capabilities;
    orch.log(x.room, 'discover', `discovered worker ${p.data.label}: ${p.data.capabilities.cores} cores, ${p.data.capabilities.benchItersPerMs.toFixed(0)} iters/ms, max ${p.data.capabilities.maxConcurrent} concurrent`);
    onWorkerRegistered(x.w.pub);
    orch.syncWorker(x.room, x.w);
    a({ ok: true });
  });

  socket.on(EV.workerAvailability, (payload: unknown, ack?: Ack) => {
    const a = ackOf(ack);
    const x = workerRec(); if (!x) return a({ ok: false, error: 'not a worker in a room' });
    const p = WorkerAvailabilitySchema.safeParse(payload);
    if (!p.success) return a({ ok: false, error: 'invalid payload' });
    if (p.data.sharing && x.w.pub.capabilities.benchItersPerMs <= 0) return a({ ok: false, error: 'register with a benchmark first' });
    x.w.pub.sharing = p.data.sharing;
    orch.log(x.room, 'discover', `${x.w.pub.label} ${p.data.sharing ? 'is now sharing compute' : 'stopped sharing compute'}`);
    orch.syncWorker(x.room, x.w);
    a({ ok: true });
  });

  socket.on(EV.workerHeartbeat, () => { const x = workerRec(); if (x) x.w.lastSeen = Date.now(); });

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
    a(await orch.createJob(r, p.data.prompt, p.data.budget));
  });

  socket.on(EV.jobCancel, (_p: unknown, ack?: Ack) => {
    const r = ownerRoom(); if (!r) return ackOf(ack)({ ok: false, error: 'owner only' });
    orch.cancelJob(r); ackOf(ack)({ ok: true });
  });

  socket.on('disconnect', () => {
    const x = workerRec();
    if (x) orch.workerLeft(x.room, x.w);
  });
});

setInterval(() => { for (const r of rooms.all()) orch.tick(r); }, 1000).unref();

server.listen(PORT, () => console.log(`SwarmOS server on :${PORT}${fs.existsSync(dist) ? ' (serving web/dist)' : ''}`));
