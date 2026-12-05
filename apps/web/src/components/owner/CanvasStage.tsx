import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef } from 'react';
import { useReducedMotion } from 'motion/react';
import type { MandelbrotSpec, TileResult } from '@swarmos/shared';
import { colorize } from '@swarmos/compute';
import type { CanvasSink } from '../../lib/useOwnerRoom';

interface Reveal { x: number; y: number; w: number; h: number; img: ImageData; t0: number; rows: number }
const DUR = 420;

function toCounts(b: unknown): Uint16Array {
  if (b instanceof ArrayBuffer) return new Uint16Array(b);
  if (ArrayBuffer.isView(b)) { const v = b as ArrayBufferView; return new Uint16Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength)); }
  return new Uint16Array(0);
}

interface Props { spec: MandelbrotSpec | null; done: boolean }

/**
 * Output canvas. Tile pixels are painted imperatively; each accepted tile is revealed with a
 * scanline wipe driven by requestAnimationFrame (no React render per tile or per pixel).
 */
export const CanvasStage = forwardRef<CanvasSink, Props>(function CanvasStage({ spec, done }, ref) {
  const main = useRef<HTMLCanvasElement>(null);
  const over = useRef<HTMLCanvasElement>(null);
  const specRef = useRef<MandelbrotSpec | null>(null);
  const reveals = useRef<Reveal[]>([]);
  /** Every accepted tile's pixels, keyed by rect: the canvas is a pure function of these, so it can always be repainted. */
  const tiles = useRef(new Map<string, Reveal['img']>());
  const raf = useRef(0);
  const grid = useRef(true);
  const reduce = useReducedMotion();
  const reduceRef = useRef(!!reduce);
  reduceRef.current = !!reduce;

  const redraw = useCallback((now: number) => {
    const s = specRef.current, c = over.current, m = main.current;
    if (!s || !c || !m) return;
    const o = c.getContext('2d')!, g = m.getContext('2d')!;
    o.clearRect(0, 0, c.width, c.height);
    const lw = Math.max(1, s.width / 700);
    if (grid.current) {
      o.strokeStyle = 'rgba(94,242,255,0.07)'; o.lineWidth = lw; o.beginPath();
      for (let x = s.tileSize; x < s.width; x += s.tileSize) { o.moveTo(x, 0); o.lineTo(x, s.height); }
      for (let y = s.tileSize; y < s.height; y += s.tileSize) { o.moveTo(0, y); o.lineTo(s.width, y); }
      o.stroke();
    }
    const live: Reveal[] = [];
    for (const r of reveals.current) {
      const p = Math.min(1, (now - r.t0) / DUR);
      const rows = Math.ceil(p * r.h);
      if (rows > r.rows) { g.putImageData(r.img, r.x, r.y, 0, r.rows, r.w, rows - r.rows); r.rows = rows; }
      if (p < 1) {
        live.push(r);
        o.fillStyle = `rgba(94,242,255,${0.9 * (1 - p * 0.4)})`; o.fillRect(r.x, r.y + rows - lw, r.w, lw * 1.5);
        o.strokeStyle = `rgba(94,242,255,${0.85 * (1 - p)})`; o.lineWidth = lw * 1.5; o.strokeRect(r.x + lw, r.y + lw, r.w - 2 * lw, r.h - 2 * lw);
      }
    }
    reveals.current = live;
    raf.current = live.length ? requestAnimationFrame(redraw) : 0;
  }, []);

  /** Paint every accepted tile at full height (no wipe). Idempotent; restores anything a skipped frame or a cleared backing store lost. */
  const repaintAll = useCallback(() => {
    const m = main.current, s = specRef.current; if (!m || !s) return;
    const g = m.getContext('2d')!;
    for (const [k, img] of tiles.current) { const [x, y] = k.split(',').map(Number); g.putImageData(img, x, y); }
  }, []);

  const kick = useCallback(() => { if (!raf.current) raf.current = requestAnimationFrame(redraw); }, [redraw]);

  useImperativeHandle(ref, () => ({
    plan(s) {
      const prev = specRef.current, same = !!prev && JSON.stringify(prev) === JSON.stringify(s);
      specRef.current = s; grid.current = true;
      const m = main.current, o = over.current; if (!m || !o) return;
      if (same) { repaintAll(); redraw(performance.now()); return; } // a replay of the same plan must not wipe what is already painted
      reveals.current = []; tiles.current.clear();
      m.width = o.width = s.width; m.height = o.height = s.height;
      m.style.aspectRatio = o.style.aspectRatio = `${s.width} / ${s.height}`;
      const g = m.getContext('2d')!; g.fillStyle = '#0a0c0f'; g.fillRect(0, 0, s.width, s.height);
      redraw(performance.now());
    },
    tile(t: TileResult) {
      const s = specRef.current, m = main.current; if (!s || !m) return;
      if (!t.rect) return;
      const counts = toCounts(t.result);
      if (counts.length !== t.rect.w * t.rect.h) return;
      const img = new ImageData(colorize(counts, s.maxIter, s.palette), t.rect.w, t.rect.h);
      tiles.current.set(`${t.rect.x},${t.rect.y}`, img);
      if (reduceRef.current) { m.getContext('2d')!.putImageData(img, t.rect.x, t.rect.y); return; }
      reveals.current.push({ ...t.rect, img, t0: performance.now(), rows: 0 });
      kick();
    },
  }), [redraw, kick, repaintAll]);

  // Completion (every tile verified) is an event: make sure the finished image is fully painted, whatever the wipe state was.
  useEffect(() => { grid.current = !done; if (done) { repaintAll(); reveals.current = []; } if (specRef.current) redraw(performance.now()); }, [done, redraw, repaintAll]);
  useEffect(() => { const v = () => { if (!document.hidden) repaintAll(); }; document.addEventListener('visibilitychange', v); return () => document.removeEventListener('visibilitychange', v); }, [repaintAll]);
  useEffect(() => () => cancelAnimationFrame(raf.current), []);

  return (
    <div className="canvas-wrap" style={{ aspectRatio: spec ? `${spec.width} / ${spec.height}` : '16 / 9' }}>
      <canvas ref={main} width={16} height={9} aria-label="Rendered output, assembled from spot-checked tiles" role="img" />
      <canvas ref={over} width={16} height={9} className="canvas-over" aria-hidden />
      {!spec && <div className="canvas-empty"><strong>Output appears here</strong><span>Each accepted tile from a worker is painted in as it arrives.</span></div>}
    </div>
  );
});
