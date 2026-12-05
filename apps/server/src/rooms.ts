import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { InfraStatus, AgentLogLine, DeviceCapabilities, JobPublic, PaymentEvent, RoomState, WorkerPublic, TileRect, WorkUnit } from '@swarmos/shared';
import type { Scheduler } from './scheduler';
import type { JobTelemetry } from './telemetry';

export interface StoredTile { taskId: string; unit: WorkUnit; rect?: TileRect; workerId: string; result: ArrayBuffer }
export interface JobRun {
  pub: JobPublic;
  sched: Scheduler | null;
  /** V3: reference dataset (upload copy / seeded matrices) the verifier uses; held in memory for this job only. */
  data?: Uint8Array | null;
  workload?: import('@swarmos/shared').WorkloadId;
  /** Upload facts (no bytes) kept for replans. */
  upload?: { uploadId: string; kind: import('@swarmos/shared').UploadKind; width?: number; height?: number; m?: number; k?: number; n?: number };
  tiles: Map<string, StoredTile>;
  perWorker: Record<string, { tiles: number; computeMs: number }>;
  /** Job budget in token base units (deterministic ceiling, mirrored on-chain). */
  budget: bigint;
  spent: bigint;
  /** Payout snapshot per worker, taken from ENS at first accepted tile; never redirected later. */
  /** Workers the plan recruited (only these receive tiles) and their relative weights. Replans may change both; never spec/budget. */
  recruited: Set<string>;
  weights: Map<string, number>;
  /** Eligible workers already considered by the latest plan (join detection). */
  known: Set<string>;
  replans: number;
  lastReplanAt: number;
  replanTimer?: ReturnType<typeof setTimeout>;
  replanning?: boolean;
  /** Measured timings/contributions for this job. */
  tel?: JobTelemetry;
  payees: Map<string, { workerId: string; ensName: string; recipient: `0x${string}`; pricePerGI: bigint; amount: bigint }>;
}
export interface WorkerRec { /** key-proof nonce bound to this socket session (issued in the join ack; new on every (re)join) */ nonce?: string; /** identity already established this session (later registers only update caps) */ identityEstablished?: boolean; /** payout address the worker proved control of; ENS re-verification must keep matching it */ provenAddress?: string; /** set when this worker was recruited from the provider registry (DECISIONS #13) */ providerId?: string; /** proof failed: never re-verified into eligibility by name alone */ proofDenied?: boolean; /** recruit just joined: no dispatch until its client signals readiness (worker:availability) or this time passes */ holdUntil?: number; pub: WorkerPublic; socketId: string | null; sessionToken: string; lastSeen: number }
export interface Room {
  id: string; ownerToken: string; createdAt: number;
  workers: Map<string, WorkerRec>;
  /** sessionToken -> last known public stats (restored on reconnect) */
  sessions: Map<string, WorkerPublic>;
  job: JobRun | null;
  log: AgentLogLine[];
  payments: PaymentEvent[];
  /** First time the room was observed with no sockets and no work in flight (GC clock). */
  idleSince?: number;
}

const MAX_ROOMS = 200;
const MAX_WORKERS_PER_ROOM = 200;
const MAX_LOG = 300;
/** Read lazily: modules load before index.ts calls loadEnv (ESM import hoisting). */
const orchestratorName = () => process.env.ORCHESTRATOR_NAME ?? 'swarmos-orchestrator';

export const defaultCaps = (): DeviceCapabilities => ({ cores: 1, userAgentClass: 'unknown', benchItersPerMs: 0, maxConcurrent: 1 });
const token = (n: number) => randomBytes(n).toString('hex');

export class RoomManager {
  private rooms = new Map<string, Room>();
  infra?: () => InfraStatus;

  create(): Room | null {
    if (this.rooms.size >= MAX_ROOMS) return null;
    const id = randomBytes(5).toString('hex'); // 10 chars [0-9a-f]
    const room: Room = { id, ownerToken: token(24), createdAt: Date.now(), workers: new Map(), sessions: new Map(), job: null, log: [], payments: [] };
    this.rooms.set(id, room);
    return room;
  }
  get(id: string) { return this.rooms.get(id); }
  all() { return this.rooms.values(); }

  /**
   * Evict rooms with no connected sockets and nothing in flight that have been idle > ttlMs.
   * `sockets(roomId)` = connected socket count; `busy(room)` = job/settlement in flight (never evicted).
   */
  sweep(sockets: (roomId: string) => number, busy: (room: Room) => boolean, ttlMs: number, now = Date.now()): Room[] {
    const out: Room[] = [];
    for (const room of [...this.rooms.values()]) {
      if (sockets(room.id) > 0 || busy(room)) { room.idleSince = undefined; continue; }
      room.idleSince ??= now;
      if (now - room.idleSince > ttlMs) { this.rooms.delete(room.id); out.push(room); }
    }
    return out;
  }

  verifyOwner(room: Room, ownerToken: string | undefined): boolean {
    if (!ownerToken) return false;
    const a = Buffer.from(ownerToken), b = Buffer.from(room.ownerToken);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  /** Add (or restore via sessionToken) a worker bound to a socket. Returns null if room is full. */
  addWorker(room: Room, socketId: string, sessionToken?: string): WorkerRec | null {
    const restored = sessionToken ? room.sessions.get(sessionToken) : undefined;
    if (restored) {
      const existing = room.workers.get(restored.workerId);
      if (existing) existing.socketId = socketId; // same worker re-bound
      else {
        // An in-flight resolve/issue died with the old socket; do not restore a status that would block re-registration forever.
        const st = restored.identityStatus;
        const identityStatus = st === 'resolving' || st === 'issuing' ? (restored.identity ? (restored.identity.eligible ? 'resolved' : 'failed') : 'none') : st;
        const rec = { pub: { ...restored, identityStatus, sharing: false, activeTasks: 0 }, socketId, sessionToken: sessionToken!, lastSeen: Date.now() };
        room.workers.set(rec.pub.workerId, rec);
        return rec;
      }
      return existing;
    }
    if (room.workers.size >= MAX_WORKERS_PER_ROOM) return null;
    const workerId = 'w-' + token(4);
    const rec: WorkerRec = {
      pub: {
        workerId, label: 'device-' + workerId.slice(2, 6), sharing: false, capabilities: defaultCaps(),
        identity: null, identityStatus: 'none', activeTasks: 0, tilesCompleted: 0, earned: '0',
      },
      socketId, sessionToken: token(24), lastSeen: Date.now(),
    };
    room.workers.set(workerId, rec);
    return rec;
  }

  /** Adopt a recruited provider record as a worker of this room (recruitment join). */
  adoptWorker(room: Room, rec: WorkerRec): boolean {
    if (room.workers.size >= MAX_WORKERS_PER_ROOM) return false;
    rec.sessionToken = token(24); rec.lastSeen = Date.now(); rec.providerId = rec.pub.workerId;
    room.workers.set(rec.pub.workerId, rec);
    return true;
  }

  /** Remove worker from the room, remembering stats for reconnect. */
  dropWorker(room: Room, workerId: string) {
    const rec = room.workers.get(workerId);
    if (!rec) return;
    room.sessions.set(rec.sessionToken, { ...rec.pub, sharing: false, activeTasks: 0 });
    room.workers.delete(workerId);
  }

  log(room: Room, kind: AgentLogLine['kind'], text: string): AgentLogLine {
    const line = { t: Date.now(), kind, text };
    room.log.push(line);
    if (room.log.length > MAX_LOG) room.log.shift();
    return line;
  }

  state(room: Room): RoomState {
    return {
      roomId: room.id, orchestrator: orchestratorName(),
      workers: [...room.workers.values()].map((w) => w.pub),
      job: room.job?.pub ?? null, payments: room.payments, log: room.log, infra: this.infra?.(),
    };
  }
}
