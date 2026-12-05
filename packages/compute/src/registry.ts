import { SUPPORTED_WORKLOADS } from '@swarmos/shared';
import type { WorkloadId, WorkloadSpec } from '@swarmos/shared';
import type { WorkloadKernel } from './kernel';
import { mandelbrotKernel } from './mandelbrotKernel';
import { imageFilterKernel } from './imageFilter';
import { matmulKernel } from './matmul';
import { monteCarloKernel } from './montecarlo';

const KERNELS = new Map<string, WorkloadKernel<any>>();
export function registerKernel(k: WorkloadKernel<any>) {
  if (!(SUPPORTED_WORKLOADS as readonly string[]).includes(k.id)) throw new Error(`kernel ${k.id} is not in SUPPORTED_WORKLOADS`);
  KERNELS.set(k.id, k);
}
registerKernel(mandelbrotKernel);
registerKernel(imageFilterKernel);
registerKernel(matmulKernel);
registerKernel(monteCarloKernel);

/** Registered workload ids (the only things a worker will ever execute). */
export const registeredWorkloads = (): WorkloadId[] => [...KERNELS.keys()] as WorkloadId[];
/** Kernel by workload id, or null. Unknown ids never fall back to another kernel. */
export function getKernel(id: unknown): WorkloadKernel<any> | null {
  return typeof id === 'string' ? KERNELS.get(id) ?? null : null;
}
export function kernelOf(spec: { workload: string }): WorkloadKernel<any> {
  const k = getKernel(spec.workload);
  if (!k) throw new Error(`unsupported workload: ${String(spec.workload).slice(0, 40)}`);
  return k;
}
/** Validate any spec through its kernel's schema. */
export function parseSpec(x: unknown): { ok: true; spec: WorkloadSpec } | { ok: false; error: string } {
  const k = getKernel((x as { workload?: unknown } | null)?.workload);
  if (!k) return { ok: false, error: `unsupported workload: ${String((x as { workload?: unknown } | null)?.workload).slice(0, 40)}` };
  try { return { ok: true, spec: k.parseSpec(x) }; } catch (e) { return { ok: false, error: (e as Error).message.slice(0, 200) }; }
}
