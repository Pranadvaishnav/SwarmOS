import { useRef, useState } from 'react';
import type { UploadInfo } from '@swarmos/shared';

interface Api {
  upload: UploadInfo | null; uploadBusy: boolean;
  uploadImage: (f: Blob) => Promise<UploadInfo>; uploadMatrices: (a: string, b: string) => Promise<UploadInfo>; clearUpload: () => void;
  shareConsent: boolean; setShareConsent: (v: boolean) => void;
}

/** Optional job inputs: an image (image filters) or two integer matrices (matrix product), plus the owner's data-sharing consent. */
export function WorkloadInputs({ api, disabled }: { api: Api; disabled?: boolean }) {
  const [err, setErr] = useState('');
  const [a, setA] = useState(''); const [b, setB] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const run = async (f: () => Promise<unknown>) => { setErr(''); try { await f(); } catch (e) { setErr((e as Error).message); } };
  const up = api.upload;
  return (
    <details className="more attach" open={!!up || undefined}>
      <summary>Attach data <small>(image or matrices)</small>{up && <span className="attach-flag mono">attached</span>}</summary>
      <div className="more-body">
        {!up ? (
          <>
            <label className="field"><span>Image (decoded and downscaled in your browser to at most 1024 px)</span>
              <input ref={file} type="file" accept="image/*" disabled={disabled || api.uploadBusy}
                onChange={(e) => { const f = e.target.files?.[0]; if (f) void run(() => api.uploadImage(f)); e.target.value = ''; }} /></label>
            <label className="field"><span>Matrix A (integers, rows on lines, up to 256×256, values within ±1000)</span>
              <textarea rows={3} value={a} onChange={(e) => setA(e.target.value)} placeholder={'1,2,3\n4,5,6'} className="mono" /></label>
            <label className="field"><span>Matrix B (rows must equal A's columns)</span>
              <textarea rows={3} value={b} onChange={(e) => setB(e.target.value)} placeholder={'1,0\n0,1\n2,2'} className="mono" /></label>
            <button type="button" className="btn" disabled={disabled || api.uploadBusy || !a.trim() || !b.trim()} onClick={() => void run(() => api.uploadMatrices(a, b))}>Upload matrices</button>
          </>
        ) : (
          <p className="note">
            Attached: {up.kind === 'image-rgba' ? `image ${up.width}×${up.height}` : `matrices ${up.m}×${up.k} · ${up.k}×${up.n}`} ({(up.bytes / 1024).toFixed(0)} KB, held in server memory for 30 minutes, never stored).{' '}
            <button type="button" className="btn" onClick={api.clearUpload} disabled={disabled}>Remove</button>
          </p>
        )}
        {up && (
          <label className="consent-row">
            <input type="checkbox" checked={api.shareConsent} onChange={(e) => api.setShareConsent(e.target.checked)} disabled={disabled} />
            <span>I agree that this data is sent to other people's devices that consented to process it. Parts of it will be visible to them while the job runs.</span>
          </label>
        )}
        {up && !api.shareConsent && <p className="note">Tick the box to run a job on this data.</p>}
        {err && <p className="err-line" role="alert">{err}</p>}
      </div>
    </details>
  );
}
