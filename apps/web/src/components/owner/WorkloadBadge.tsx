import type { V3WorkloadId } from '@swarmos/shared';

const LABEL: Record<V3WorkloadId, string> = {
  'mandelbrot-v1': 'Mandelbrot render',
  'image-filter-v1': 'Image filter',
  'matmul-v1': 'Matrix multiply',
  'montecarlo-pi-v1': 'Monte Carlo pi',
};

/** Which predefined workload the job runs. Workers never run anything outside this fixed set. */
export function WorkloadBadge({ id }: { id: V3WorkloadId }) {
  return <span className="wl-badge" title="A predefined workload. No remote code is ever sent to devices."><i aria-hidden /><b>{LABEL[id]}</b><span className="mono">{id}</span></span>;
}
