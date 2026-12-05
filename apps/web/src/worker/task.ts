import { WorkUnitSchema, SUPPORTED_WORKLOADS } from '@swarmos/shared';
import type { TaskAssigned, WorkloadId, WorkloadSpec, WorkUnit } from '@swarmos/shared';
import { getKernel, parseSpec } from '@swarmos/compute';

export const DEFAULT_CONSENT: WorkloadId[] = ['mandelbrot-v1'];
const KEY = 'swarm:consent:v1';

/** Workloads this device consented to run (localStorage). Default: only the fractal render (no personal data). */
export function loadConsent(): WorkloadId[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (Array.isArray(v)) { const ok = v.filter((x): x is WorkloadId => (SUPPORTED_WORKLOADS as readonly string[]).includes(x)); if (ok.length) return ok; }
  } catch { /* fall through */ }
  return [...DEFAULT_CONSENT];
}
export function saveConsent(list: WorkloadId[]) {
  const ok = list.filter((x) => (SUPPORTED_WORKLOADS as readonly string[]).includes(x));
  localStorage.setItem(KEY, JSON.stringify(ok.length ? ok : DEFAULT_CONSENT));
}

export type Checked = { ok: true; spec: WorkloadSpec; unit: WorkUnit; input?: ArrayBuffer } | { ok: false; reason: string };

/**
 * Validate a server assignment BEFORE any compute: registered kernel only (unknown workload = refused), the device's own
 * consent, unit shape/bounds, exact input byte length. The worker thread repeats these checks.
 */
export function checkAssignment(t: TaskAssigned, consent: readonly WorkloadId[]): Checked {
  const spec = parseSpec(t.spec);
  if (!spec.ok) return { ok: false, reason: spec.error };
  if (!consent.includes(spec.spec.workload)) return { ok: false, reason: `not consented: ${spec.spec.workload}` };
  const unit = WorkUnitSchema.safeParse(t.unit);
  if (!unit.success) return { ok: false, reason: 'invalid unit' };
  const kernel = getKernel(spec.spec.workload)!;
  const bad = kernel.checkUnit(spec.spec, unit.data);
  if (bad) return { ok: false, reason: bad };
  const input = t.input instanceof ArrayBuffer ? t.input : t.input ? toAB(t.input) : undefined;
  if ((input?.byteLength ?? 0) !== kernel.inputBytes(spec.spec, unit.data)) return { ok: false, reason: 'bad input length' };
  return { ok: true, spec: spec.spec, unit: unit.data, input };
}
function toAB(v: unknown): ArrayBuffer | undefined {
  if (ArrayBuffer.isView(v)) return v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength) as ArrayBuffer;
  return undefined;
}
