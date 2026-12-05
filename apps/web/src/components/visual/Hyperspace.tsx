import { useEffect, useRef } from 'react';

/** Fired by the landing page when the visitor starts something; the tunnel accelerates briefly. */
export const WARP_EVENT = 'swarmos:warp';
export const warp = () => window.dispatchEvent(new Event(WARP_EVENT));

interface Star { x: number; y: number; z: number; pz: number; hue: 0 | 1 | 2 }

const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Decorative hyperspace tunnel, Canvas 2D. White/silver streaks with a few cyan ones.
 * Not tied to runtime data (it is the homepage backdrop). Pauses when hidden, static under reduced motion.
 */
export function Hyperspace() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = ref.current!;
    const ctx = cv.getContext('2d', { alpha: false });
    if (!ctx) return; // canvas unsupported: the page works without the backdrop
    let w = 0, h = 0, dpr = 1, raf = 0, last = 0, boost = 0, boostUntil = 0, running = false, clock = 0;
    let stars: Star[] = [];
    const still = reduced();
    const spawn = (s: Partial<Star> = {}): Star => {
      const a = Math.random() * Math.PI * 2, r = 0.04 + Math.pow(Math.random(), 0.6) * 1.1;
      const z = s.z ?? 0.15 + Math.random() * 0.95;
      return { x: Math.cos(a) * r, y: Math.sin(a) * r, z, pz: z, hue: Math.random() < 0.13 ? 1 : Math.random() < 0.4 ? 2 : 0 };
    };
    const resize = () => {
      const small = innerWidth < 700;
      dpr = Math.min(devicePixelRatio || 1, small ? 1.25 : 1.75);
      w = innerWidth; h = innerHeight;
      cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
      const n = Math.round(Math.min(small ? 210 : 340, Math.max(90, (w * h) / (small ? 1900 : 5200))));
      stars = Array.from({ length: n }, () => spawn());
      if (still) frame(0);
    };
    const col = ['237,241,245', '83,232,242', '132,145,158'];
    const frame = (dt: number) => {
      const now = performance.now();
      const b = now < boostUntil ? 1 : 0;
      boost += (b - boost) * Math.min(1, dt * (b ? 5 : 3));
      const speed = 0.11 + boost * 1.7;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      // translucent clear leaves short motion trails
      ctx.fillStyle = still ? '#08090b' : `rgba(8,9,11,${0.2 - boost * 0.08})`;
      ctx.fillRect(0, 0, w, h);
      // vanishing point drifts very slowly (perspective drift); fixed when motion is reduced
      clock += dt;
      const cx = w * 0.5 + (still ? 0 : Math.sin(clock * 0.21) * w * 0.012), cy = h * 0.46 + (still ? 0 : Math.cos(clock * 0.17) * h * 0.01), f = Math.max(w, h) * 0.62;
      for (const s of stars) {
        s.pz = s.z; s.z -= speed * dt;
        if (s.z <= 0.02) Object.assign(s, spawn({ z: 1.05 }));
        const sx = cx + (s.x / s.z) * f * 0.5, sy = cy + (s.y / s.z) * f * 0.5;
        const px = cx + (s.x / s.pz) * f * 0.5, py = cy + (s.y / s.pz) * f * 0.5;
        if (sx < -50 || sx > w + 50 || sy < -50 || sy > h + 50) { Object.assign(s, spawn({ z: 1.05 })); continue; }
        const depth = 1 - s.z;
        const a = Math.min(1, 0.25 + depth * 1.1) * (s.hue === 1 ? 0.95 : s.hue === 2 ? 0.7 : 0.9);
        ctx.strokeStyle = `rgba(${col[s.hue]},${a.toFixed(3)})`;
        ctx.lineWidth = 0.7 + depth * 1.8;
        ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(still ? sx - (sx - cx) * 0.03 : sx + (px - sx) * 2.4, still ? sy - (sy - cy) * 0.03 : sy + (py - sy) * 2.4); ctx.lineTo(sx, sy); ctx.stroke();
      }
    };
    const loop = (t: number) => {
      const dt = Math.min(0.05, (t - last) / 1000 || 0.016); last = t;
      frame(dt);
      raf = requestAnimationFrame(loop);
    };
    const start = () => { if (still || running || document.hidden) return; running = true; last = performance.now(); raf = requestAnimationFrame(loop); };
    const stop = () => { running = false; cancelAnimationFrame(raf); };
    const vis = () => (document.hidden ? stop() : start());
    const onWarp = () => { if (!still) boostUntil = performance.now() + 520; };
    ctx.fillStyle = '#08090b'; resize(); ctx.fillRect(0, 0, w, h);
    if (still) frame(0);
    start();
    addEventListener('resize', resize); document.addEventListener('visibilitychange', vis); window.addEventListener(WARP_EVENT, onWarp);
    return () => { stop(); removeEventListener('resize', resize); document.removeEventListener('visibilitychange', vis); window.removeEventListener(WARP_EVENT, onWarp); };
  }, []);
  return <canvas ref={ref} className="hyperspace" aria-hidden />;
}
