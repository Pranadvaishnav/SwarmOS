import type { CSSProperties } from 'react';

export type SwarmletTone = 'cyan' | 'amber';
/** work = a task travelling out; result = a verified tile coming back; coin = a confirmed payment. */
export type SwarmletCargo = 'work' | 'result' | 'coin';

/** Leg: hip (inner end) -> knee -> foot, in a 32x32 box. Left legs; right legs are mirrored. */
const LEGS: [number, number, number, number, number, number][] = [
  [12, 12, 6.5, 6.5, 4, 8], [11.4, 14.2, 5, 12, 2.4, 15.6], [11.6, 16.4, 5.4, 19.6, 3.4, 23], [12.6, 18.2, 8.4, 24, 7, 28],
];

/**
 * Swarmlet: a miniature rounded robot spider. Pure SVG + CSS (legs animate via .swarmlet CSS), ~1 KB.
 * `angle` rotates it so its eyes face the direction of travel.
 */
export function Swarmlet({ tone = 'cyan', cargo, size = 30, angle = 0, walking = true }: { tone?: SwarmletTone; cargo?: SwarmletCargo; size?: number; angle?: number; walking?: boolean }) {
  const c = tone === 'cyan' ? 'var(--accent)' : 'var(--amber)';
  const legs = [...LEGS.map((l, i) => ({ l, i, m: false })), ...LEGS.map((l, i) => ({ l, i, m: true }))];
  return (
    <svg className={'swarmlet ' + tone + (walking ? ' walking' : '')} width={size} height={size} viewBox="0 0 32 32" style={{ transform: `rotate(${angle + 90}deg)`, color: c } as CSSProperties} aria-hidden>
      <g fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
        {legs.map(({ l, i, m }) => (
          <polyline key={(m ? 'r' : 'l') + i} className={'sl-leg ' + ((i + (m ? 1 : 0)) % 2 ? 'b' : 'a')} style={{ transformOrigin: `${m ? 32 - l[0] : l[0]}px ${l[1]}px` }}
            points={[0, 2, 4].map((k) => `${m ? 32 - l[k] : l[k]},${l[k + 1]}`).join(' ')} />
        ))}
      </g>
      <ellipse cx="16" cy="15.5" rx="7.2" ry="6.6" fill="#0b0e11" stroke="currentColor" strokeWidth="1.5" />
      <ellipse cx="16" cy="13.6" rx="5.2" ry="3.2" fill="currentColor" opacity=".14" />
      <g className="sl-eyes">
        <circle cx="13.3" cy="12" r="1.7" fill="#edf1f5" /><circle cx="18.7" cy="12" r="1.7" fill="#edf1f5" />
        <circle cx="13.6" cy="11.5" r=".8" fill="#08090b" /><circle cx="19" cy="11.5" r=".8" fill="#08090b" />
      </g>
      {cargo === 'work' && <rect x="13.6" y="16.4" width="4.8" height="4.8" rx="1" transform="rotate(45 16 18.8)" fill="currentColor" />}
      {cargo === 'result' && <g fill="currentColor"><rect x="13.2" y="16.6" width="2.4" height="2.4" rx=".5" /><rect x="16.4" y="16.6" width="2.4" height="2.4" rx=".5" opacity=".6" /><rect x="13.2" y="19.8" width="2.4" height="2.4" rx=".5" opacity=".6" /><rect x="16.4" y="19.8" width="2.4" height="2.4" rx=".5" /></g>}
      {cargo === 'coin' && <g><circle cx="16" cy="19" r="3.1" fill="currentColor" /><path d="M16 17.2v3.6M14.8 18.2h2.4M14.8 19.8h2.4" stroke="#1b1200" strokeWidth=".7" strokeLinecap="round" /></g>}
    </svg>
  );
}
