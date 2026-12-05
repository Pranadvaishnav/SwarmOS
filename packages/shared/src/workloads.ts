/**
 * V3 multi-workload contract (DECISIONS #14). Architect-owned, like protocol.ts.
 *
 * Every workload is a predefined, audited, bounded kernel in @swarmos/compute. No user code, ever.
 * This file is ADDITIVE: protocol.ts still carries the V2 Mandelbrot-only types until the engine
 * workstream widens TaskAssigned/TileResult/JobPlan to WorkloadSpec + WorkUnit.
 *
 * Determinism: every kernel produces bit-identical output on any conforming JS engine (integer arithmetic,
 * or float64 with a fixed operation order), so the coordinator can spot-check by recomputation.
 * Spot-checks are sampled, NOT proof of computation.
 */
import { z } from 'zod';
import {
  MandelbrotSpecSchema, WORKLOAD_MANDELBROT_V1, WORKLOAD_IMAGE_FILTER_V1, WORKLOAD_MATMUL_V1, WORKLOAD_MONTECARLO_PI_V1, PALETTES, LIMITS,
} from './protocol';
// Workload id constants, V3_WORKLOADS and WorkloadConsentSchema live in protocol.ts (they are needed there at runtime; avoids an import cycle).

/** Hard limits for the V3 workloads. Server AND worker enforce them; the LLM cannot change them. */
export const WORKLOAD_LIMITS = {
  /** Uploaded images are decoded to RGBA in the owner's browser and uploaded raw (no server-side image decoder). */
  maxImageSide: 1024,
  maxImagePixels: 1024 * 1024,
  /** Image tiles stay small enough that tile + halo fits one Socket.IO message (default 1 MB buffer). */
  maxImageTile: 256,
  maxBlurRadius: 4,
  /** Matrices: integers in [-maxMatrixAbs, maxMatrixAbs]; |C[i][j]| ≤ dim·abs² < 2^31, so Int32 results are exact. */
  maxMatrixDim: 256,
  maxMatrixAbs: 1000,
  /** Monte Carlo: total samples and per-batch samples (server may recompute sampled batches in full). */
  maxMcSamples: 1_000_000_000,
  minMcBatch: 10_000,
  maxMcBatch: 5_000_000,
  maxUnitsPerJob: LIMITS.maxTilesPerJob,
  /** Uploads: raw bytes cap, in-memory only, per-room count and TTL. Never written to disk or logs. */
  maxUploadBytes: 1024 * 1024 * 4 + 64,
  maxUploadsPerRoom: 2,
  uploadTtlMs: 30 * 60_000,
} as const;

/* ───────────── Workload specs ───────────── */

export const IMAGE_OPS = ['grayscale', 'edge', 'blur', 'sharpen', 'adjust'] as const;
export type ImageOp = (typeof IMAGE_OPS)[number];

/**
 * Integer-only image filters on RGBA8, clamp-to-edge borders.
 * Halo (input border a tile needs beyond its output rect): blur = blurRadius, edge = 1, sharpen = 1, grayscale/adjust = 0.
 * Alpha is passed through unchanged.
 */
export const ImageFilterSpecSchema = z.object({
  workload: z.literal(WORKLOAD_IMAGE_FILTER_V1),
  uploadId: z.string().regex(/^[a-f0-9]{16,64}$/),
  width: z.number().int().min(1).max(WORKLOAD_LIMITS.maxImageSide),
  height: z.number().int().min(1).max(WORKLOAD_LIMITS.maxImageSide),
  op: z.enum(IMAGE_OPS),
  blurRadius: z.number().int().min(1).max(WORKLOAD_LIMITS.maxBlurRadius).default(2),
  /** adjust only: additive brightness and contrast percentage. */
  brightness: z.number().int().min(-100).max(100).default(0),
  contrast: z.number().int().min(-100).max(100).default(0),
  tileSize: z.number().int().min(LIMITS.minTile).max(WORKLOAD_LIMITS.maxImageTile),
}).refine((s) => s.width * s.height <= WORKLOAD_LIMITS.maxImagePixels, 'image too large');
export type ImageFilterSpec = z.infer<typeof ImageFilterSpecSchema>;

/** C = A·B with A m×k, B k×n, integer entries. Source 'seeded' = deterministic mulberry32 from seed; 'upload' = owner-supplied. */
export const MatmulSpecSchema = z.object({
  workload: z.literal(WORKLOAD_MATMUL_V1),
  m: z.number().int().min(1).max(WORKLOAD_LIMITS.maxMatrixDim),
  k: z.number().int().min(1).max(WORKLOAD_LIMITS.maxMatrixDim),
  n: z.number().int().min(1).max(WORKLOAD_LIMITS.maxMatrixDim),
  source: z.enum(['seeded', 'upload']),
  seed: z.number().int().min(1).max(2 ** 31 - 1).default(1),
  uploadId: z.string().regex(/^[a-f0-9]{16,64}$/).optional(),
  rowsPerTask: z.number().int().min(1).max(WORKLOAD_LIMITS.maxMatrixDim),
}).refine((s) => s.source !== 'upload' || !!s.uploadId, 'upload source needs uploadId');
export type MatmulSpec = z.infer<typeof MatmulSpecSchema>;

/** Estimate π from seeded uniform points in the unit square; batch i uses a seed derived from (seed, i). */
export const MonteCarloPiSpecSchema = z.object({
  workload: z.literal(WORKLOAD_MONTECARLO_PI_V1),
  samples: z.number().int().min(WORKLOAD_LIMITS.minMcBatch).max(WORKLOAD_LIMITS.maxMcSamples),
  batchSamples: z.number().int().min(WORKLOAD_LIMITS.minMcBatch).max(WORKLOAD_LIMITS.maxMcBatch),
  seed: z.number().int().min(1).max(2 ** 31 - 1),
});
export type MonteCarloPiSpec = z.infer<typeof MonteCarloPiSpecSchema>;

export { MandelbrotSpecSchema, PALETTES };
export type WorkloadSpec = z.infer<typeof MandelbrotSpecSchema> | ImageFilterSpec | MatmulSpec | MonteCarloPiSpec;

/** Validate any V3 spec by its `workload` tag. Unknown tags fail (no fallback to Mandelbrot). */
export function parseWorkloadSpec(x: unknown): { ok: true; spec: WorkloadSpec } | { ok: false; error: string } {
  const w = (x as { workload?: unknown } | null)?.workload;
  const schema = w === WORKLOAD_MANDELBROT_V1 ? MandelbrotSpecSchema
    : w === WORKLOAD_IMAGE_FILTER_V1 ? ImageFilterSpecSchema
    : w === WORKLOAD_MATMUL_V1 ? MatmulSpecSchema
    : w === WORKLOAD_MONTECARLO_PI_V1 ? MonteCarloPiSpecSchema : null;
  if (!schema) return { ok: false, error: `unsupported workload: ${String(w).slice(0, 40)}` };
  const r = (schema as z.ZodTypeAny).safeParse(x);
  return r.success ? { ok: true, spec: r.data as WorkloadSpec } : { ok: false, error: r.error.issues.map((i) => i.message).join('; ').slice(0, 200) };
}

/* ───────────── Work units, inputs and results ───────────── */

/**
 * One schedulable piece of a job.
 *  rect  — mandelbrot-v1, image-filter-v1: output pixel rectangle.
 *  rows  — matmul-v1: rows [r0, r1) of C.
 *  batch — montecarlo-pi-v1: batch `index` with `samples` points.
 */
export type WorkUnit =
  | { kind: 'rect'; x: number; y: number; w: number; h: number }
  | { kind: 'rows'; r0: number; r1: number }
  | { kind: 'batch'; index: number; samples: number };

/** Strict wire validation of a unit (shape only; kernels check bounds against their spec). */
const Int = z.number().int().min(0).max(1_000_000_000);
export const WorkUnitSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('rect'), x: Int, y: Int, w: z.number().int().min(1).max(LIMITS.maxTile), h: z.number().int().min(1).max(LIMITS.maxTile) }).strict(),
  z.object({ kind: z.literal('rows'), r0: Int, r1: Int }).strict(),
  z.object({ kind: z.literal('batch'), index: Int, samples: z.number().int().min(1).max(WORKLOAD_LIMITS.maxMcBatch) }).strict(),
]).refine((u) => u.kind !== 'rows' || (u.r1 > u.r0 && u.r1 - u.r0 <= WORKLOAD_LIMITS.maxMatrixDim), 'bad row range');

/**
 * Binary encodings (little-endian). Input travels with the assignment; result returns with the completion.
 *  mandelbrot-v1     input: none.                                   result: Uint16 counts, w·h.
 *  image-filter-v1   input: RGBA8 of `inputRect` (= rect + halo, clipped to the image).  result: RGBA8, w·h·4.
 *  matmul-v1         input: Int16 A[r0:r1, :] ((r1-r0)·k) then Int16 B (k·n).          result: Int32, (r1-r0)·n.
 *  montecarlo-pi-v1  input: none.                                   result: Uint32 [hits].
 */
export interface UnitInputMeta { inputRect?: { x: number; y: number; w: number; h: number } }

/* ───────────── Uploads (owner → server, HTTP, in-memory only) ───────────── */

export type UploadKind = 'image-rgba' | 'matrix-pair';
export interface UploadInfo {
  uploadId: string;
  kind: UploadKind;
  bytes: number;
  sha256: string;
  /** image-rgba */ width?: number; height?: number;
  /** matrix-pair: A is m×k, B is k×n, Int16 row-major, A then B */ m?: number; k?: number; n?: number;
  expiresAt: number;
}

/* ───────────── Consent ───────────── */


/* ───────────── Telemetry (measured, never invented) ───────────── */

/** Wall-clock phase durations measured by the coordinator, ms. Absent = not measured for this job. */
export interface JobPhaseTimings {
  planMs?: number;        // LLM/deterministic planning
  recruitMs?: number;     // invitations out → last accepted provider joined (includes recruitWindowMs and the join-time ENS re-verification)
  recruitWindowMs?: number; // invitation sent → every invited device answered or the window closed
  escrowReserveMs?: number; // allowance/balance read to reserve escrow capacity, before planning
  dispatchMs?: number;    // job running → first assignment emitted (readiness hold, scheduler)
  ensVerifyMs?: number;   // total time spent in live ENS resolution for this job
  escrowMs?: number;      // escrow tx submit → receipt
  computeMs?: number;     // first assignment → last accepted unit
  verifyMs?: number;      // total coordinator time verifying results (spot-check), summed over units
  settleMs?: number;      // payouts + finalize, submit → receipts
  totalMs?: number;       // job:create → completed
}

/** Per-device contribution. `computeMs` is SELF-REPORTED by the device; `verifiedUnits/verifiedOps` are coordinator-accepted. */
export interface DeviceContribution {
  workerId: string;
  ensName: string | null;
  verifiedUnits: number;
  verifiedOps: number;          // workload-defined operations in accepted units (pricing basis)
  selfReportedComputeMs: number;
  /** Coordinator-measured assignment → accepted result, minus self-reported compute: network + queueing. */
  overheadMs: number;
  earned: string;               // base units, confirmed payouts only
}

/** Settlement facts for the completed-job summary. Payouts and the refund are separate on-chain transfers. */
export interface SettlementSummary {
  escrowAmount?: string; escrowTx?: string;
  paidTotal?: string;
  refundAmount?: string; refundTx?: string;
  state: 'none' | 'escrowed' | 'settling' | 'settled' | 'failed';
}
