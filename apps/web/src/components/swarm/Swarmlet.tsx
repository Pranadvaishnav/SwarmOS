import type { CSSProperties } from 'react';

export type SwarmletTone = 'cyan' | 'amber';
/** work = a task travelling out; result = a verified tile coming back. (Payment is NOT a Swarmlet: see PayBurst.) */
export type SwarmletCargo = 'work' | 'result';

const GOLD = '#ffbf47';
/** Short rounded legs: hip -> knee -> foot in a 32x32 box (left side; right side is mirrored). */
const LEGS: [number, number, number, number, number, number][] = [
  [11.6, 12.4, 7.6, 9.2, 5.6, 11.4], [11, 14.6, 6.4, 13.6, 4.2, 15.6], [11, 16.8, 6.6, 18, 4.6, 20.2], [11.8, 18.8, 8.6, 22.4, 7.2, 25],
];

/**
 * Swarmlet: a miniature rounded robot. Graphite body with steel outline, warm golden accents (back plate, feet),
 * two small digital eyes whose glow stays cyan (work/results). Pure SVG + CSS, ~1 KB.
 * `angle` turns it so the eyes face the direction of travel.
 */
export function Swarmlet({ cargo, size = 30, angle = 0, walking = true }: { tone?: SwarmletTone; cargo?: SwarmletCargo; size?: number; angle?: number; walking?: boolean }) {
  const legs = [...LEGS.map((l, i) => ({ l, i, m: false })), ...LEGS.map((l, i) => ({ l, i, m: true }))];
  return (
    <svg className={'swarmlet' + (walking ? ' walking' : '')} width={size} height={size} viewBox="0 0 32 32" style={{ transform: `rotate(${angle + 90}deg)` } as CSSProperties} aria-hidden>
      <g fill="none" stroke="#9aa7b4" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        {legs.map(({ l, i, m }) => (
          <polyline key={(m ? 'r' : 'l') + i} className={'sl-leg ' + ((i + (m ? 1 : 0)) % 2 ? 'b' : 'a')} style={{ transformOrigin: `${m ? 32 - l[0] : l[0]}px ${l[1]}px` }}
            points={[0, 2, 4].map((k) => `${m ? 32 - l[k] : l[k]},${l[k + 1]}`).join(' ')} />
        ))}
      </g>
      <g fill={GOLD}>{[LEGS[0], LEGS[1], LEGS[2], LEGS[3]].map((l, i) => <g key={i}><circle cx={l[4]} cy={l[5]} r="1.05" /><circle cx={32 - l[4]} cy={l[5]} r="1.05" /></g>)}</g>
      <rect x="9.4" y="8.6" width="13.2" height="14.4" rx="6" fill="#10141a" stroke="#c8d2dc" strokeWidth="1.3" />
      <rect x="12.4" y="16.2" width="7.2" height="4" rx="2" fill={GOLD} />
      <rect x="14.2" y="21.2" width="3.6" height="1.2" rx=".6" fill={GOLD} opacity=".8" />
      <rect x="11.1" y="10.2" width="9.8" height="4.6" rx="2.3" fill="#05070a" />
      <g className="sl-eyes">
        <rect x="12.4" y="11" width="2.5" height="3" rx="1.2" fill="#53e8f2" />
        <rect x="17.1" y="11" width="2.5" height="3" rx="1.2" fill="#53e8f2" />
      </g>
      {cargo === 'work' && <rect x="14" y="17" width="4" height="4" rx="1" transform="rotate(45 16 19)" fill="#53e8f2" />}
      {cargo === 'result' && <g fill="#53e8f2"><rect x="13.3" y="16.7" width="2.5" height="2.5" rx=".6" /><rect x="16.2" y="16.7" width="2.5" height="2.5" rx=".6" opacity=".6" /><rect x="13.3" y="19.6" width="2.5" height="2.5" rx=".6" opacity=".6" /><rect x="16.2" y="19.6" width="2.5" height="2.5" rx=".6" /></g>}
    </svg>
  );
}
