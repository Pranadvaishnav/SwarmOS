/**
 * SwarmOS wire protocol — single source of truth for client/server messages.
 * Owned by the principal architect. Change only with a DECISIONS.md entry.
 */
import { z } from 'zod';
import type { DeviceContribution, JobPhaseTimings, SettlementSummary } from './workloads';

import type { WorkloadSpec, WorkUnit } from './workloads';

export const WORKLOAD_MANDELBROT_V1 = 'mandelbrot-v1' as const;
export const WORKLOAD_IMAGE_FILTER_V1 = 'image-filter-v1' as const;
export const WORKLOAD_MATMUL_V1 = 'matmul-v1' as const;
export const WORKLOAD_MONTECARLO_PI_V1 = 'montecarlo-pi-v1' as const;
/** Workloads whose kernels are implemented and audited in @swarmos/compute (V3 engine). Anything else is refused everywhere. */
export const SUPPORTED_WORKLOADS = [WORKLOAD_MANDELBROT_V1, WORKLOAD_IMAGE_FILTER_V1, WORKLOAD_MATMUL_V1, WORKLOAD_MONTECARLO_PI_V1] as const;
export type WorkloadId = (typeof SUPPORTED_WORKLOADS)[number];
/** Alias kept for the V3 contract (workloads.ts). */
export const V3_WORKLOADS = SUPPORTED_WORKLOADS;
export type V3WorkloadId = WorkloadId;
/** Workloads a device consents to run. Sent with worker:register / provider:set; published to ENS `swarmos.workloads`. */
export const WorkloadConsentSchema = z.array(z.enum(SUPPORTED_WORKLOADS)).min(1).max(SUPPORTED_WORKLOADS.length);
export const UPLOAD_ID_RE = /^[a-f0-9]{16,64}$/;

/** Hard safety limits enforced by server AND worker. The LLM cannot change these. */
export const LIMITS = {
  maxWidth: 4096,
  maxHeight: 4096,
  maxPixels: 4096 * 4096,
  maxIter: 20000,
  minTile: 32,
  maxTile: 512,
  maxTilesPerJob: 4096,
  maxConcurrentTilesPerWorker: 4,
  assignmentTimeoutMs: 30_000,
  maxBudgetUnits: 25, // whole test tokens per job (public demo cap; DEMO_MAX_BUDGET may only lower it)
  maxPromptChars: 500,
} as const;

export const PALETTES = ['ember', 'ice', 'aurora', 'mono'] as const;
export type Palette = (typeof PALETTES)[number];

/** Immutable render specification. Iteration counts are computed in IEEE-754 float64 → deterministic across devices. */
export const MandelbrotSpecSchema = z.object({
  workload: z.literal(WORKLOAD_MANDELBROT_V1),
  width: z.number().int().min(64).max(LIMITS.maxWidth),
  height: z.number().int().min(64).max(LIMITS.maxHeight),
  centerRe: z.number().finite().min(-3).max(3),
  centerIm: z.number().finite().min(-3).max(3),
  /** Width of the view in complex-plane units. */
  span: z.number().finite().positive().min(1e-13).max(8),
  maxIter: z.number().int().min(16).max(LIMITS.maxIter),
  palette: z.enum(PALETTES),
  tileSize: z.number().int().min(LIMITS.minTile).max(LIMITS.maxTile),
});
export type MandelbrotSpec = z.infer<typeof MandelbrotSpecSchema>;

/** Rectangular pixel region of the job image. */
export interface TileRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type TaskState = 'pending' | 'assigned' | 'accepted' | 'rejected';
export type JobState = 'planning' | 'recruiting' | 'running' | 'settling' | 'completed' | 'failed' | 'cancelled';
export type PaymentState = 'pending' | 'confirmed' | 'failed';

/** Identity of a worker as resolved from ENS (authoritative) — never from client claims. */
export interface ResolvedIdentity {
  ensName: string;
  /** Payout address resolved from ENS (Tachi EVM address). */
  payoutAddress: string | null;
  workloads: string[];
  /** Price per megapixel-kiloiteration in test token base units, from ENS. */
  price: string | null;
  endpoint: string | null;
  resolvedAt: number;
  network: string; // e.g. 'sepolia'
  /** Why the worker is or isn't eligible. */
  eligible: boolean;
  reason?: string;
  records: Record<string, string>;
}

export interface DeviceCapabilities {
  cores: number; // navigator.hardwareConcurrency (clamped)
  userAgentClass: 'mobile' | 'desktop' | 'unknown';
  /** Measured benchmark: Mandelbrot iterations per millisecond in a Web Worker. */
  benchItersPerMs: number;
  maxConcurrent: number; // user-permitted concurrency (1..LIMITS.maxConcurrentTilesPerWorker)
  /** Extra units the client can queue locally beyond maxConcurrent (0/absent = none; the server never prefetches to a client that did not declare it). */
  prefetch?: number;
}

export interface WorkerPublic {
  workerId: string;
  label: string;
  sharing: boolean;
  capabilities: DeviceCapabilities;
  identity: ResolvedIdentity | null;
  identityStatus: 'none' | 'resolving' | 'resolved' | 'failed' | 'issuing';
  /** V3: workloads the device declared consent for this session (absent = legacy client: mandelbrot-v1 only). ENS remains authoritative for payment eligibility. */
  consent?: WorkloadId[];
  activeTasks: number;
  tilesCompleted: number;
  earned: string; // base units
}

export interface PlannedAllocation {
  workerId: string;
  ensName: string;
  weight: number; // relative share of tiles
  rationale: string;
}

export interface JobPlan {
  spec: WorkloadSpec;
  budget: string; // token base units (18 decimals), set by the coordinator — never by the LLM
  allocations: PlannedAllocation[];
  strategy: 'greedy-fastest' | 'cheapest-first' | 'balanced';
  summary: string;
  planner: 'llm' | 'deterministic';
  model?: string;
}

export interface JobPublic {
  jobId: string;
  /** V3: workload of the plan (absent on pre-plan states). */
  workload?: WorkloadId;
  state: JobState;
  prompt: string;
  plan: JobPlan | null;
  totalTiles: number;
  acceptedTiles: number;
  spent: string; // token base units (18 decimals)
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
  metrics?: JobMetrics;
  /** Present when the agent recruited discoverable devices for this job (DECISIONS #13). */
  recruitment?: RecruitmentSummary;
  /** Measured settlement facts (escrow, payouts, separate refund). Absent when settlement is offline. */
  settlement?: SettlementSummary;
}

export interface JobMetrics {
  wallMs: number;
  computeMsTotal: number;
  perWorker: Record<string, { tiles: number; computeMs: number }>;
  /** Coordinator-measured phase durations; a phase is absent when it was not measured. */
  phases?: JobPhaseTimings;
  /** Per-device accepted work + SELF-REPORTED compute time. */
  contributions?: DeviceContribution[];
}

/* ───────────── Client → Server payloads (validated with zod) ───────────── */

export const RoomJoinSchema = z.object({
  roomId: z.string().regex(/^[a-z0-9-]{4,40}$/),
  role: z.enum(['owner', 'worker']),
  /** Owner secret issued at room creation; required for role=owner. */
  ownerToken: z.string().max(128).optional(),
  /** Reconnect token previously issued by the server. */
  sessionToken: z.string().max(128).optional(),
});

export const WorkerRegisterSchema = z.object({
  label: z.string().min(1).max(32),
  capabilities: z.object({
    cores: z.number().int().min(1).max(64),
    userAgentClass: z.enum(['mobile', 'desktop', 'unknown']),
    benchItersPerMs: z.number().min(0).max(1e7),
    maxConcurrent: z.number().int().min(1).max(LIMITS.maxConcurrentTilesPerWorker),
    prefetch: z.number().int().min(0).max(4).optional(),
  }),
  /** Optional ENS name the worker claims; server verifies by resolution. */
  ensName: z.string().max(255).optional(),
  /** V3: workloads this device consents to run (published to ENS for new names; ENS stays authoritative). */
  workloads: WorkloadConsentSchema.optional(),
  /** Worker-held Tachi payout address (browser-generated key). Published to ENS by the issuer; ENS is then authoritative. */
  payoutAddress: z.string().regex(/^0x[0-9a-fA-F]{40}$/).optional(),
  /**
   * Key-ownership proof (DECISIONS #12): BIP-340 Schnorr signature by the worker's Tachi key over
   * sha256(utf8(workerProofMessage(roomId, nonce, payoutAddress))). `nonce` is the single-use value from
   * the room:join ack. Server checks evmAddressFromPubKey(pubKey) == payoutAddress (and, for a claimed
   * ensName, == the ENS-resolved payout address) before issuing a name or accepting a claimed one.
   */
  proof: z.object({
    pubKey: z.string().regex(/^[0-9a-f]{64}$/), // x-only, hex
    sig: z.string().regex(/^[0-9a-f]{128}$/),
  }).optional(),
});

/** Canonical message a worker signs to prove control of its payout key. */
export const workerProofMessage = (roomId: string, nonce: string, payoutAddress: string) =>
  `SwarmOS worker key proof v1\nroom:${roomId}\nnonce:${nonce}\npayout:${payoutAddress.toLowerCase()}`;

export const WorkerAvailabilitySchema = z.object({ sharing: z.boolean() });
export const WorkerLeaveSchema = z.object({ reason: z.string().max(80).optional() }).strict();

export const JobCreateSchema = z.object({
  prompt: z.string().min(1).max(LIMITS.maxPromptChars),
  budget: z.number().positive().max(LIMITS.maxBudgetUnits),
  /** Let the agent recruit discoverable devices (default true). Room (QR) workers are always included. */
  recruit: z.boolean().optional(),
  /** V3: id of an owner upload (POST /api/upload) to process. Requires shareDataConsent: true. */
  uploadId: z.string().regex(UPLOAD_ID_RE).optional(),
  /** V3: owner confirms the data will be sent to other people's devices (and consenting recruited devices). */
  shareDataConsent: z.boolean().optional(),
});

/* ───────────── Discoverable providers & recruitment (DECISIONS #13) ─────────────
 * Presence (Socket.IO, ephemeral) says a device is online and has opted in.
 * ENS (Sepolia, persistent) says who it is, what it runs, its price and where it is paid.
 * A provider is never assigned work without an accepted invitation AND a live ENS + key-proof check.
 */

/** Proof scope for a provider (no room yet): sign workerProofMessage(providerProofScope(providerId), nonce, payout). */
export const providerProofScope = (providerId: string) => `provider:${providerId}`;

export const ProviderSetSchema = z.object({
  available: z.boolean(),
  label: z.string().min(1).max(32),
  capabilities: WorkerRegisterSchema.shape.capabilities,
  payoutAddress: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  ensName: z.string().max(255).optional(),
  workloads: WorkloadConsentSchema.optional(),
  proof: WorkerRegisterSchema.shape.proof,
});

export const RecruitRespondSchema = z.object({
  invitationId: z.string().regex(/^[a-z0-9-]{6,64}$/),
  accept: z.boolean(),
});

/** idle = available & free; invited = one pending invitation; reserved = accepted, joining; busy = in a job. */
export type ProviderStatus = 'idle' | 'invited' | 'reserved' | 'busy';

/** What other parties may see about a provider. No IP, location, fingerprint or keys. */
export interface ProviderPublic {
  providerId: string;
  label: string;
  deviceClass: DeviceCapabilities['userAgentClass'];
  benchItersPerMs: number;
  maxConcurrent: number;
  ensName: string | null;
  identityStatus: WorkerPublic['identityStatus'];
  eligible: boolean;            // live ENS verdict for mandelbrot-v1 (+ key proof)
  price: string | null;         // from ENS, base units per GI — never client-supplied
  payoutAddress: string | null; // from ENS
  status: ProviderStatus;
  lastSeen: number;
}

export type InvitationState = 'pending' | 'accepted' | 'declined' | 'expired' | 'cancelled';

export interface InvitationPublic {
  invitationId: string;
  jobId: string;
  agentName: string;          // requesting agent's ENS name (orchestrator)
  providerId: string;
  targetEnsName: string;
  workload: WorkloadId;
  description: string;        // e.g. "1024×1024 Mandelbrot, aurora palette"
  estTiles: number;
  estGigaIters: number;       // upper bound of pixel-iterations for the planned share, in GI
  estDurationSec: number | null; // from the device's measured benchmark; null if unknown
  estReward: string;          // base units; ESTIMATE for the planned share (actual pay = accepted tiles × ENS price)
  maxConcurrent: number;
  expiresAt: number;          // epoch ms
  state: InvitationState;
  reason?: string;
}

export interface RecruitmentSummary {
  discovered: number;  // opted-in, online, eligible providers considered
  selected: number;    // chosen by the planner
  invited: number;
  accepted: number;
  declined: number;
  expired: number;
  cancelled: number;
  recruited: number;   // actually joined the swarm for this job
  windowEndsAt: number | null;
  invitations: InvitationPublic[];
}

export const TaskProgressSchema = z.object({
  assignmentId: z.string().max(64),
  fraction: z.number().min(0).max(1),
});

/** Iteration counts are sent as a raw Uint16 buffer (little-endian), length w*h. */
export const TaskCompletedSchema = z.object({
  assignmentId: z.string().max(64),
  computeMs: z.number().min(0).max(600_000),
});

/* ───────────── Server → Client payloads ───────────── */

export interface TaskAssigned {
  jobId: string;
  taskId: string;
  assignmentId: string; // single-use token, binds this tile to this worker
  spec: WorkloadSpec;
  unit: WorkUnit;
  /** Convenience copy of unit when kind === 'rect' (V2 field). */
  rect?: TileRect;
  /** image-filter-v1: input rectangle (output rect + halo, clipped). */
  inputRect?: TileRect;
  /** Binary unit input (image RGBA tile, matmul A rows + B); absent for seeded kernels. */
  input?: ArrayBuffer;
  deadline: number; // epoch ms
  ownerAgent: string; // orchestrator ENS name, for the "agent arrives" animation
}

export interface TileResult {
  jobId: string;
  taskId: string;
  workerId: string;
  unit: WorkUnit;
  /** Convenience copy of unit when kind === 'rect'. */
  rect?: TileRect;
  /** Kernel result bytes (see workloads.ts encodings; mandelbrot-v1: Uint16 counts). */
  result: ArrayBuffer;
}

export interface PaymentEvent {
  paymentId: string;
  jobId: string;
  workerId: string;
  ensName: string;
  recipient: string;
  amount: string;
  state: PaymentState;
  txHash?: string;
  explorerUrl?: string;
  error?: string;
  network: 'tachi-signet';
}

/** Event names (C→S and S→C). */
export const EV = {
  // client → server
  roomCreate: 'room:create',
  roomJoin: 'room:join',
  workerRegister: 'worker:register',
  workerAvailability: 'worker:availability',
  workerHeartbeat: 'worker:heartbeat',
  jobCreate: 'job:create',
  jobCancel: 'job:cancel',
  taskAccepted: 'task:accepted',
  taskProgress: 'task:progress',
  taskCompleted: 'task:completed',
  workerLeave: 'worker:leave',           // WorkerLeaveSchema; ack {ok}: stop, revoke in-flight units, release a recruit
  providerHello: 'provider:hello',       // ack {ok, providerId, nonce}
  providerSet: 'provider:set',           // ProviderSetSchema; ack {ok, provider}
  recruitRespond: 'recruit:respond',     // RecruitRespondSchema; ack {ok, state}
  // server → client
  roomState: 'room:state',
  workerJoined: 'worker:joined',
  workerUpdated: 'worker:updated',
  workerLeft: 'worker:disconnect',
  jobPlanned: 'job:planned',
  jobUpdated: 'job:updated',
  taskAssigned: 'task:assigned',
  taskRejected: 'task:rejected',
  taskReassigned: 'task:reassigned',
  tileAccepted: 'tile:accepted',
  jobCompleted: 'job:completed',
  agentLog: 'agent:log',
  paymentPending: 'payment:pending',
  paymentConfirmed: 'payment:confirmed',
  paymentFailed: 'payment:failed',
  providerUpdated: 'provider:updated',   // → that provider: ProviderPublic
  providersDirectory: 'providers:directory', // → owners: { count, providers: ProviderPublic[] } (throttled)
  recruitInvite: 'recruit:invite',       // → target provider: InvitationPublic
  recruitClosed: 'recruit:closed',       // → target provider: { invitationId, state, reason? }
  recruitConfirmed: 'recruit:confirmed', // → provider: { invitationId, roomId, workerId, sessionToken, jobId, state: RoomState }
  recruitReleased: 'recruit:released',   // → provider: { roomId, jobId, reason } back to available
  recruitStatus: 'recruit:status',       // → owners: RecruitmentSummary for the job
  error: 'error',
} as const;

export interface AgentLogLine {
  t: number;
  kind: 'think' | 'discover' | 'identity' | 'plan' | 'assign' | 'verify' | 'pay' | 'warn' | 'done';
  text: string;
}

export interface InfraStatus {
  ens: { enabled: boolean; network: 'sepolia'; parent: string | null; issuing: boolean; reason: string | null };
  settlement: { enabled: boolean; network: 'tachi-signet'; settlement: string | null; token: string | null; reason: string | null; /** min(funder allowance to settlement, funder balance) in base units, less in-flight escrows. */ escrowCapacity?: string };
  planner: { kind: 'llm' | 'deterministic'; model: string | null };
}

export interface RoomState {
  roomId: string;
  orchestrator: string; // ENS name of the orchestrator agent
  infra?: InfraStatus;
  workers: WorkerPublic[];
  job: JobPublic | null;
  payments: PaymentEvent[];
  log: AgentLogLine[];
}
