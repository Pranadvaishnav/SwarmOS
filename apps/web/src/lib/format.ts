import type { WorkerPublic } from '@swarmos/shared';

/** Test token (SwarmToken) uses 18 decimals; wire amounts are base-unit integer strings. */
const D = 10n ** 18n;

export function fmtToken(base: string | bigint | undefined, maxFrac = 4): string {
  let v: bigint;
  try { v = BigInt(base ?? 0); } catch { return '0'; }
  const neg = v < 0n; if (neg) v = -v;
  const whole = v / D;
  const frac = (v % D).toString().padStart(18, '0').slice(0, maxFrac).replace(/0+$/, '');
  if (whole === 0n && !frac && v > 0n) return `<0.${'0'.repeat(maxFrac - 1)}1`;
  return (neg ? '-' : '') + whole + (frac ? '.' + frac : '');
}

export function remaining(budget: string | undefined, spent: string | undefined): bigint {
  try { const r = BigInt(budget ?? 0) - BigInt(spent ?? 0); return r < 0n ? 0n : r; } catch { return 0n; }
}

export const shortHex = (h: string, head = 6, tail = 4) => (h.length > head + tail + 2 ? `${h.slice(0, head)}…${h.slice(-tail)}` : h);

export function fmtDuration(ms: number): string {
  if (!isFinite(ms) || ms < 0) ms = 0;
  const s = ms / 1000;
  if (s < 60) return s.toFixed(1) + ' s';
  return `${Math.floor(s / 60)}m ${Math.round(s % 60)}s`;
}

export type BadgeKind = 'verified' | 'pending' | 'failed' | 'ineligible' | 'none';

/** Map the server's identityStatus (+ eligibility) to a user-facing badge. */
export function identityBadge(w: Pick<WorkerPublic, 'identityStatus' | 'identity'>): { kind: BadgeKind; label: string } {
  switch (w.identityStatus) {
    case 'issuing': return { kind: 'pending', label: 'issuing' };
    case 'resolving': return { kind: 'pending', label: 'resolving' };
    case 'failed': return { kind: 'failed', label: 'failed' };
    case 'resolved': return w.identity && !w.identity.eligible ? { kind: 'ineligible', label: 'ineligible' } : { kind: 'verified', label: 'verified' };
    default: return { kind: 'none', label: 'no identity' };
  }
}

/** User-facing planner name. Gemini models are labelled as such; anything else non-deterministic is a generic LLM. */
export function plannerLabel(p: { kind: 'llm' | 'deterministic'; model: string | null }): string {
  if (p.kind !== 'llm') return 'Deterministic fallback';
  const m = p.model ?? '';
  return m.startsWith('gemini') ? `Gemini (${m})` : m ? `LLM (${m})` : 'LLM';
}

/** Adaptive operation count from estimated giga-iterations (1 GI = 1e9 ops): "4.7 M ops", "0.59 G ops". */
export function fmtOps(gigaIters: number): string {
  const v = gigaIters * 1e9;
  if (!isFinite(v) || v <= 0) return '0 ops';
  if (v >= 1e8) return (v / 1e9).toFixed(2) + ' G ops';
  if (v >= 1e6) return (v / 1e6).toFixed(1) + ' M ops';
  if (v >= 1e3) return (v / 1e3).toFixed(1) + ' K ops';
  return Math.round(v) + ' ops';
}
