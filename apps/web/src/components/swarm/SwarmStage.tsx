import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import type { JobPlan, JobState, PaymentEvent, ProviderPublic, RecruitmentSummary, WorkerPublic } from '@swarmos/shared';
import type { Pulse, Toast } from '../../lib/useOwnerRoom';
import { AgentOrb } from './AgentOrb';
import { WorkerNode } from './WorkerNode';
import { Swarmlet } from './Swarmlet';
import { PayBurst } from './PayBurst';
import type { SwarmletCargo, SwarmletTone } from './Swarmlet';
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
  /** Real payment events: only a newly `confirmed` one sends an amber Swarmlet to that worker. */
  payments?: PaymentEvent[];
  /** Real providers directory + recruitment invitations drive discovery / invitation / acceptance animation. */
  directory?: { count: number; providers: ProviderPublic[] } | null;
  recruitment?: RecruitmentSummary | null;
  completed?: boolean;
  /** Real job state; drives the empty-stage caption. */
  jobState?: JobState;
}

type Pt = { x: number; y: number };
/** A Swarmlet trip. Created only from a real event (pulse hook, invitation, confirmed payment). */
interface Trip { id: number; from: Pt; to: Pt; tone: SwarmletTone; cargo: SwarmletCargo }
/** At most this many Swarmlets are drawn at once. Extra visuals are dropped; events and data never are. */
const MAX_SWARMLETS = 12, MAX_TRIPS = 4;

/** Discovered-but-not-joined devices sit on an outer arc; stable position from providerId. */
function ghostPos(i: number, n: number): Pt {
  const a = -Math.PI / 2 + Math.PI / n + (2 * Math.PI * i) / Math.max(n, 1);
  return { x: 50 + Math.cos(a) * 43, y: 50 + Math.sin(a) * 43 };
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

export function SwarmStage({ orchestrator, workers, active, ping, pulses, onPulseDone, plan, planKey, toasts, arrivals, payments, directory, recruitment, completed, jobState }: Props) {
  const reduce = useReducedMotion();
  const box = useRef<HTMLDivElement>(null);
  const [dim, setDim] = useState({ w: 600, h: 360 });
  useLayoutEffect(() => {
    const el = box.current; if (!el) return;
    const ro = new ResizeObserver(() => setDim({ w: el.clientWidth || 600, h: el.clientHeight || 360 }));
    ro.observe(el); return () => ro.disconnect();
  }, []);
  const ghosts = (directory?.providers ?? []).filter((p) => !workers.some((w) => (w.identity?.ensName && w.identity.ensName === p.ensName) || w.label === p.label)).slice(0, 12);
  const ghostAt = new Map(ghosts.map((g, i) => [g.providerId, ghostPos(i, ghosts.length)]));
  const pts = layout(workers.length);
  const at = new Map(workers.map((w, i) => [w.workerId, pts[i]]));
  const ens = new Map(workers.map((w, i) => [w.identity?.ensName ?? '', pts[i]]));

  // Local trips from real events. Seeded once so a page reload never replays history.
  const [trips, setTrips] = useState<Trip[]>([]);
  const [bursts, setBursts] = useState<{ id: number; at: Pt }[]>([]);
  const [lit, setLit] = useState<Record<string, number>>({});
  const tripId = useRef(0);
  const seen = useRef<{ inv: Map<string, string>; paid: Set<string>; ready: boolean }>({ inv: new Map(), paid: new Set(), ready: false });
  const posRef = useRef({ at, ens, ghostAt });
  posRef.current = { at, ens, ghostAt };
  const addTrip = useCallback((t: Omit<Trip, 'id'>) => { if (!reduce) setTrips((ts) => [...ts.slice(-(MAX_TRIPS - 1)), { ...t, id: ++tripId.current }]); }, [reduce]);
  const dropTrip = useCallback((id: number) => setTrips((ts) => ts.filter((t) => t.id !== id)), []);
  const CENTER: Pt = { x: 50, y: 50 };
  useEffect(() => {
    const sn = seen.current, pos = posRef.current;
    const first = !sn.ready;
    for (const i of recruitment?.invitations ?? []) {
      const prev = sn.inv.get(i.invitationId);
      if (prev === i.state) continue;
      sn.inv.set(i.invitationId, i.state);
      if (first) continue;
      if (!prev) { // invitation (recruit:invite) -> pulse toward that device
        const to = pos.ghostAt.get(i.providerId) ?? pos.ens.get(i.targetEnsName);
        if (to) addTrip({ from: CENTER, to, tone: 'cyan', cargo: 'work' });
      }
      if (i.state === 'accepted') setLit((l) => ({ ...l, [i.targetEnsName]: (l[i.targetEnsName] ?? 0) + 1 }));
    }
    for (const p of payments ?? []) {
      if (p.state !== 'confirmed' || sn.paid.has(p.paymentId)) continue;
      sn.paid.add(p.paymentId);
      const to = pos.at.get(p.workerId);
      // confirmed payment: an amber ripple + coin at that worker (not a walking Swarmlet; payment is not computation)
      if (!first && to && !reduce) setBursts((b) => [...b.slice(-5), { id: ++tripId.current, at: to }]);
    }
    sn.ready = true;
  }, [recruitment, payments, addTrip, reduce]);
  // Pulses beyond the Swarmlet cap are dropped (their data already arrived); they are never queued for later.
  const room = Math.max(0, MAX_SWARMLETS - trips.length);
  const shown = pulses.slice(-room);
  useEffect(() => { if (pulses.length > room) pulses.slice(0, pulses.length - room).forEach((p) => onPulseDone(p.id)); }, [pulses, room, onPulseDone]);
  const heading = (a: Pt, b: Pt) => Math.atan2((b.y - a.y) * dim.h, (b.x - a.x) * dim.w) * 180 / Math.PI;
  const compact = workers.length > 8;
  const alloc = new Map((plan?.allocations ?? []).filter((a) => a.weight > 0).map((a) => [a.workerId, a]));
  const recruit = (w: WorkerPublic): Recruit => {
    if (!plan || !active) return { state: 'none' };
    const a = alloc.get(w.workerId);
    return a ? { state: 'recruited', share: a.weight } : { state: 'not', why: whyNot(w) };
  };

  return (
    <div ref={box} className={'stage' + (workers.length === 0 ? ' empty' : '') + (completed ? ' completed' : '')}>
      <svg className="stage-links" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
        <circle cx="50" cy="50" r="12" className="stage-halo" vectorEffect="non-scaling-stroke" />
        {workers.map((w, i) => {
          const r = recruit(w);
          return (
            <g key={w.workerId}>
              <line x1="50" y1="50" x2={pts[i].x} y2={pts[i].y} vectorEffect="non-scaling-stroke"
                className={'link' + (w.activeTasks > 0 ? ' live' : '') + (w.sharing ? '' : ' off') + (r.state === 'not' && w.activeTasks === 0 ? ' dim' : '')}
                style={r.state === 'recruited' ? { strokeWidth: 1.2 + (r.share ?? 0) * 3 } : undefined} />
              {w.identity?.ensName && lit[w.identity.ensName] > 0 && !reduce && (
                <line key={'lit' + lit[w.identity.ensName]} x1="50" y1="50" x2={pts[i].x} y2={pts[i].y} vectorEffect="non-scaling-stroke" pathLength={1} className="link-lit" />
              )}
              {r.state === 'recruited' && !reduce && (
                <line key={planKey} x1="50" y1="50" x2={pts[i].x} y2={pts[i].y} vectorEffect="non-scaling-stroke" pathLength={1} className="link-fan" />
              )}
            </g>
          );
        })}
      </svg>

      <div className="stage-agent"><AgentOrb name={orchestrator} active={active} ping={ping} /></div>

      <AnimatePresence>
        {ghosts.map((g) => {
          const p = ghostAt.get(g.providerId)!;
          return (
            <motion.span key={g.providerId} className="disc-node" style={{ left: p.x + '%', top: p.y + '%' }} initial={{ opacity: 0, scale: 0.2 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.3 }} transition={{ type: 'spring', stiffness: 220, damping: 18 }} title={`${g.ensName ?? g.label}: discovered, not joined`}>
              <i /><em>{g.label}</em>
            </motion.span>
          );
        })}
      </AnimatePresence>

      <AnimatePresence>
        {workers.map((w, i) => <WorkerNode key={w.workerId} w={w} x={pts[i].x} y={pts[i].y} compact={compact} recruit={recruit(w)} arrival={arrivals[w.workerId] ?? 0} />)}
      </AnimatePresence>

      {!reduce && shown.map((p) => {
        const t = at.get(p.workerId);
        if (!t) return null;
        // out = a task going to the device (cyan); in = a verified tile coming back (cyan, work travelling).
        const from = p.dir === 'out' ? CENTER : t, to = p.dir === 'out' ? t : CENTER;
        return <Travel key={'p' + p.id} from={from} to={to} tone="cyan" cargo={p.dir === 'out' ? 'work' : 'result'} angle={heading(from, to)} onDone={() => onPulseDone(p.id)} />;
      })}
      {bursts.map((b) => <PayBurst key={b.id} at={b.at} onDone={() => setBursts((x) => x.filter((y) => y.id !== b.id))} />)}
      {!reduce && trips.map((t) => <Travel key={'t' + t.id} from={t.from} to={t.to} tone={t.tone} cargo={t.cargo} angle={heading(t.from, t.to)} onDone={() => dropTrip(t.id)} />)}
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
          {jobState === 'completed' ? <><strong>Job complete · devices released</strong><span>The devices that contributed were released after settlement.</span></>
            : jobState === 'recruiting' ? <><strong>Inviting devices…</strong><span>Each device sees the request and chooses to accept or decline.</span></>
            : <><strong>Waiting for devices</strong><span>Devices that accept the agent&apos;s request appear here as nodes. You can also invite one directly.</span></>}
        </div>
      )}
    </div>
  );
}

function PulseCleanup({ pulses, done }: { pulses: Pulse[]; done: (id: number) => void }) {
  useEffect(() => { pulses.forEach((p) => done(p.id)); }, [pulses, done]);
  return null;
}

/** One Swarmlet walking a real path. Same 0.8 s path/timing the old pulse dot used. */
function Travel({ from, to, tone, cargo, angle, onDone }: { from: Pt; to: Pt; tone: SwarmletTone; cargo: SwarmletCargo; angle: number; onDone: () => void }) {
  return (
    <motion.span className="pulse swarm" initial={{ left: from.x + '%', top: from.y + '%', opacity: 0, scale: 0.6 }}
      animate={{ left: to.x + '%', top: to.y + '%', opacity: [0, 1, 1, 0], scale: [0.6, 1.1, 1, 0.7] }} transition={{ duration: 0.8, ease: 'easeInOut' }}
      onAnimationComplete={onDone} aria-hidden>
      <Swarmlet cargo={cargo} angle={angle} />
    </motion.span>
  );
}
