import { useEffect, useRef } from 'react';
import type { OutputState } from '../../worker/output';
import { heatmapRgba, rgbaToPngBlob } from '../../worker/output';
import { matrixToCsv } from '../../worker/matrixCsv';

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob); const a = document.createElement('a');
  a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function Pixels({ rgba, w, h, label }: { rgba: Uint8ClampedArray<ArrayBuffer>; w: number; h: number; label: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current; if (!c) return; c.width = w; c.height = h;
    c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(rgba), w, h), 0, 0);
  });
  return <canvas ref={ref} role="img" aria-label={label} style={{ maxWidth: '100%', imageRendering: w < 64 ? 'pixelated' : 'auto' }} />;
}

/** Assembled result of image-filter-v1 / matmul-v1 / montecarlo-pi-v1. Mandelbrot is drawn by CanvasStage. */
export function OutputView({ output }: { output: OutputState | null }) {
  if (!output) return null;
  const progress = <p className="note">{output.done}/{output.total} units verified{output.complete ? ' (complete)' : ''}. Units are spot-checked by recomputation, which is sampled verification, not proof of computation.</p>;
  if (output.image) {
    const { width, height, rgba } = output.image;
    return (
      <div>
        <Pixels rgba={rgba} w={width} h={height} label="Filtered image" />
        {progress}
        <button type="button" className="btn" disabled={!output.complete} onClick={() => void rgbaToPngBlob(rgba, width, height).then((b) => save(b, 'swarmos-filtered.png'))}>Download PNG</button>
      </div>
    );
  }
  if (output.matrix) {
    const { m, n, data } = output.matrix;
    return (
      <div>
        <Pixels rgba={heatmapRgba(data)} w={n} h={m} label={`Heatmap of the ${m} by ${n} product`} />
        {progress}
        <p className="note mono">C is {m}×{n}; blue = negative, orange = positive, scaled to the largest magnitude.</p>
        <button type="button" className="btn" disabled={!output.complete} onClick={() => save(new Blob([matrixToCsv(data, m, n)], { type: 'text/csv' }), 'swarmos-product.csv')}>Download CSV</button>
      </div>
    );
  }
  const pi = output.pi!;
  return (
    <div>
      <p className="mono big">π ≈ {pi.samples ? pi.estimate.toFixed(6) : '…'}{pi.samples ? <small> ± {pi.stdError.toFixed(6)} (1σ)</small> : null}</p>
      <p className="note">{pi.samples.toLocaleString('en-US')} of {pi.targetSamples.toLocaleString('en-US')} samples counted ({pi.hits.toLocaleString('en-US')} inside the circle); true π = {Math.PI.toFixed(6)}. Every batch is sanity-checked, and sampled batches are recomputed exactly.</p>
      {progress}
    </div>
  );
}
