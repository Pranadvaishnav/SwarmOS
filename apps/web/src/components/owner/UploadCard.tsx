import type { UploadInfo } from '@swarmos/shared';
import { shortHex } from '../../lib/format';

/** Presentational: describes an uploaded input (image or matrix pair). Unmounted until the upload data layer lands. */
export function UploadCard({ info }: { info: UploadInfo }) {
  const dim = info.kind === 'image-rgba' ? `${info.width}×${info.height} image` : `A ${info.m}×${info.k} · B ${info.k}×${info.n}`;
  return (
    <div className="upload-card">
      <span className="eyebrow">{info.kind === 'image-rgba' ? 'image input' : 'matrix input'}</span>
      <b>{dim}</b>
      <span className="mono dim">{(info.bytes / 1024).toFixed(1)} KB · sha256 {shortHex(info.sha256, 8, 6)} · held in memory only</span>
    </div>
  );
}
