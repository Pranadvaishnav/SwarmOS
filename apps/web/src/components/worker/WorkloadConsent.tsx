import { useState } from 'react';
import { SUPPORTED_WORKLOADS } from '@swarmos/shared';
import type { WorkloadId } from '@swarmos/shared';
import { loadConsent, saveConsent } from '../../worker/task';

/** What each workload means for the device owner, in plain words. Image consent is explicit about receiving someone else's image. */
export const WORKLOAD_CONSENT_TEXT: Record<WorkloadId, { name: string; text: string }> = {
  'mandelbrot-v1': { name: 'Fractal rendering', text: 'Computes tiles of a Mandelbrot image from numbers only. No personal data is involved.' },
  'image-filter-v1': { name: 'Image filtering', text: 'This device will receive parts of someone else\'s image (pixels of an owner\'s upload) and apply a filter such as blur or edge detection. Only pixel tiles are sent, only while a job runs, and nothing is stored.' },
  'matmul-v1': { name: 'Matrix multiplication', text: 'Multiplies integer matrices. Matrices may be random or an owner\'s own numbers; this device receives rows of those numbers.' },
  'montecarlo-pi-v1': { name: 'Monte Carlo estimate of pi', text: 'Counts seeded random points. Numbers only.' },
};

/**
 * Device-side consent: which audited workloads this device agrees to run. Stored locally, sent with worker:register /
 * provider:set, enforced again before any assignment is executed, and published by the server to ENS (`swarmos.workloads`).
 * Pass `value`/`onSet` to control it (provider flow), or omit them to use local storage (room worker flow).
 */
export function WorkloadConsent({ value, onSet, onChange }: { value?: WorkloadId[]; onSet?: (v: WorkloadId[]) => void; onChange?: (v: WorkloadId[]) => void }) {
  const [local, setLocal] = useState<WorkloadId[]>(loadConsent);
  const cur = value ?? local;
  const toggle = (w: WorkloadId) => {
    const next = cur.includes(w) ? cur.filter((x) => x !== w) : [...cur, w];
    if (!next.length) return; // at least one workload
    if (onSet) onSet(next); else { saveConsent(next); setLocal(next); }
    onChange?.(next);
  };
  return (
    <fieldset className="panel flat consent-set">
      <legend>What this device may run</legend>
      {SUPPORTED_WORKLOADS.map((w) => (
        <label key={w} className="consent-row">
          <input type="checkbox" checked={cur.includes(w)} onChange={() => toggle(w)} />
          <span><strong>{WORKLOAD_CONSENT_TEXT[w].name}</strong> <span className="mono">{w}</span><br /><small>{WORKLOAD_CONSENT_TEXT[w].text}</small></span>
        </label>
      ))}
    </fieldset>
  );
}
