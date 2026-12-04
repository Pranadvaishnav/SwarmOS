import { useEffect, useRef, useState } from 'react';

interface Sentinel { release(): Promise<void>; addEventListener(t: 'release', cb: () => void): void }
type WL = { request(type: 'screen'): Promise<Sentinel> };

/** Holds a screen wake lock while `on` is true (user-consented). Re-acquires when the tab becomes visible again. */
export function useWakeLock(on: boolean) {
  const wl = (navigator as unknown as { wakeLock?: WL }).wakeLock;
  const supported = !!wl;
  const [held, setHeld] = useState(false);
  const sentinel = useRef<Sentinel | null>(null);

  useEffect(() => {
    if (!wl || !on) return;
    let cancelled = false;
    const acquire = async () => {
      if (document.visibilityState !== 'visible' || sentinel.current) return;
      try {
        const s = await wl.request('screen');
        if (cancelled) { void s.release(); return; }
        sentinel.current = s; setHeld(true);
        s.addEventListener('release', () => { sentinel.current = null; setHeld(false); });
      } catch { setHeld(false); }
    };
    void acquire();
    const vis = () => { void acquire(); };
    document.addEventListener('visibilitychange', vis);
    return () => {
      cancelled = true; document.removeEventListener('visibilitychange', vis);
      void sentinel.current?.release(); sentinel.current = null; setHeld(false);
    };
  }, [on, wl]);

  return { supported, held };
}
