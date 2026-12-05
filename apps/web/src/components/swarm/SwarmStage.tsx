import { useEffect } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import type { JobPlan, WorkerPublic } from '@swarmos/shared';
import type { Pulse, Toast } from '../../lib/useOwnerRoom';
import { AgentOrb } from './AgentOrb';
import { WorkerNode } from './WorkerNode';
import type { Recruit } from './WorkerNode';

interface Props {
  orchestrator: string;
  workers: WorkerPublic[];
  active: boolean;
  ping: number;
  pulses: Pulse[];
  onPulseDone: (id: number) => void;
  plan: JobPlan | null;
  planKey: number;
  toasts: Toast[];
  arrivals: Record<string, number>;
}

function layout(n: number): { x: number; y: number }[] {
  const start = n === 1 ? -Math.PI / 4 : n === 2 ? Math.PI : -Math.PI / 2;
  const rx = n > 6 ? 39 : 37, ry = n > 6 ? 38 : 34;
  return Array.from({ length: n }, (_, i) => {
    const a = start + (2 * Math.PI * i) / n;
    return { x: 50 + Math.cos(a) * rx, y: 50 + Math.sin(a) * ry };
  });
}

/** Why a worker has no share, from what the server told us (never invented). */
function whyNot(w: WorkerPublic): string | undefined {
  if (!w.sharing) return 'not sharing';
  if (w.identity && !w.identity.eligible) return w.identity.reason ?? 'ineligible';
  if (w.identityStatus !== 'resolved') return 'identity ' + w.identityStatus;
  return undefined;
}

export function SwarmStage({ orchestrator, workers, active, ping, pulses, onPulseDone, plan, planKey, toasts, arrivals }: Props) {
  const reduce = useReducedMotion();
  const pts = layout(workers.length);
  const at = new Map(workers.map((w, i) => [w.workerId, pts[i]]));
  const compact = workers.length > 8;
  const alloc = new Map((plan?.allocations ?? []).filter((a) => a.weight > 0).map((a) => [a.workerId, a]));
  const recruit = (w: WorkerPublic): Recruit => {
    if (!plan || !active) return { state: 'none' };
    const a = alloc.get(w.workerId);
    return a ? { state: 'recruited', share: a.weight } : { state: 'not', why: whyNot(w) };
  };

  return (
    <div className={'stage' + (workers.length === 0 ? ' empty' : '')}>
      <svg className="stage-links" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
        <circle cx="50" cy="50" r="12" className="stage-halo" vectorEffect="non-scaling-stroke" />
        {workers.map((w, i) => {
          const r = recruit(w);
          return (
            <g key={w.workerId}>
              <line x1="50" y1="50" x2={pts[i].x} y2={pts[i].y} vectorEffect="non-scaling-stroke"
                className={'link' + (w.activeTasks > 0 ? ' live' : '') + (w.sharing ? '' : ' off') + (r.state === 'not' && w.activeTasks === 0 ? ' dim' : '')}
                style={r.state === 'recruited' ? { strokeWidth: 1.2 + (r.share ?? 0) * 3 } : undefined} />
              {r.state === 'recruited' && !reduce && (
                <line key={planKey} x1="50" y1="50" x2={pts[i].x} y2={pts[i].y} vectorEffect="non-scaling-stroke" pathLength={1} className="link-fan" />
              )}
            </g>
          );
        })}
      </svg>

      <div className="stage-agent"><AgentOrb name={orchestrator} active={active} ping={ping} /></div>

      <AnimatePresence>
        {workers.map((w, i) => <WorkerNode key={w.workerId} w={w} x={pts[i].x} y={pts[i].y} compact={compact} recruit={recruit(w)} arrival={arrivals[w.workerId] ?? 0} />)}
      </AnimatePresence>

      {!reduce && pulses.map((p) => {
        const t = at.get(p.workerId);
        if (!t) return null;
        const from = p.dir === 'out' ? { left: '50%', top: '50%' } : { left: t.x + '%', top: t.y + '%' };
        const to = p.dir === 'out' ? { left: t.x + '%', top: t.y + '%' } : { left: '50%', top: '50%' };
        return (
          <motion.span key={p.id} className={'pulse ' + p.dir} initial={{ ...from, opacity: 0, scale: 0.6 }}
            animate={{ ...to, opacity: [0, 1, 1, 0], scale: [0.6, 1.1, 1, 0.7] }} transition={{ duration: 0.8, ease: 'easeInOut' }}
            onAnimationComplete={() => onPulseDone(p.id)} aria-hidden />
        );
      })}
      {reduce && pulses.length > 0 && <PulseCleanup pulses={pulses} done={onPulseDone} />}

      <ul className="toasts" aria-live="polite" aria-label="Recent swarm events">
        <AnimatePresence initial={false}>
          {toasts.map((t) => (
            <motion.li key={t.id} className={'toast t-' + t.kind} layout={!reduce} initial={{ opacity: 0, x: -16 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.25 }}>
              <i aria-hidden />{t.text}
            </motion.li>
          ))}
        </AnimatePresence>
      </ul>

      {workers.length === 0 && (
        <div className="stage-empty">
          <strong>Waiting for devices</strong>
          <span>Devices that accept the agent&apos;s request appear here as nodes. You can also invite one directly.</span>
        </div>
      )}
    </div>
  );
}

function PulseCleanup({ pulses, done }: { pulses: Pulse[]; done: (id: number) => void }) {
  useEffect(() => { pulses.forEach((p) => done(p.id)); }, [pulses, done]);
  return null;
}
