/**
 * Workload kernel contract (V3). Every workload is a predefined, audited, bounded kernel registered here.
 * No user code, no eval: workers run ONLY kernels found in the registry.
 */
import type { TileRect, WorkloadId, WorkloadSpec, WorkUnit, UploadKind } from '@swarmos/shared';

export interface VerifyResult { ok: boolean; checked: number; mismatches: number; detail?: string }

export interface WorkloadKernel<S extends WorkloadSpec = WorkloadSpec> {
  id: WorkloadId;
  /** ENS capability a device must advertise in `swarmos.workloads` (= workload id). */
  capability: WorkloadId;
  /** Upload kind this workload consumes, and whether it is mandatory ('optional': e.g. matmul seeded vs uploaded). */
  upload: { kind: UploadKind; required: boolean } | null;
  /** Validate + normalise a spec (zod). Throws on invalid. */
  parseSpec(x: unknown): S;
  partition(spec: S): WorkUnit[];
  /** Server only: validate the owner upload for this spec and return the dataset the verifier/inputs derive from. */
  loadData(spec: S, upload: Uint8Array | null): Uint8Array | null;
  /** Server only: bytes shipped with the assignment (+ the input rect for image halos). */
  prepareInput(spec: S, unit: WorkUnit, data: Uint8Array | null): { input: Uint8Array | null; inputRect?: TileRect };
  /** Expected input / result byte lengths (worker checks the former, server the latter). */
  inputBytes(spec: S, unit: WorkUnit): number;
  resultBytes(spec: S, unit: WorkUnit): number;
  /** Null when the unit is valid for the spec (kind, bounds), else a reason. */
  checkUnit(spec: S, unit: WorkUnit): string | null;
  /** Worker side: run the unit. Input length must already be checked. */
  execute(spec: S, unit: WorkUnit, input: Uint8Array | null, onProgress?: (fraction: number) => void): ArrayBuffer;
  /** Server side: recompute a sample of the result. Sampled, NOT a proof of computation. */
  verify(spec: S, unit: WorkUnit, data: Uint8Array | null, result: ArrayBuffer, samples: number, seed: number): VerifyResult;
  /** Workload-defined operations in a unit (pricing basis: base units per 1e9 ops). */
  ops(spec: S, unit: WorkUnit): number;
  /** One-line human description of a spec (invitations, logs). */
  describe(spec: S): string;
}

export const asRect = (u: WorkUnit): TileRect | null => (u.kind === 'rect' ? { x: u.x, y: u.y, w: u.w, h: u.h } : null);
export const rectUnit = (r: TileRect): WorkUnit => ({ kind: 'rect', x: r.x, y: r.y, w: r.w, h: r.h });
/** Accepts a legacy V2 TileRect (no `kind`) or a WorkUnit. */
export const toUnit = (u: WorkUnit | TileRect): WorkUnit => ('kind' in u ? u : rectUnit(u));
