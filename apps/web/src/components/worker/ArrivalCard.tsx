import { useEffect, useRef } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { AgentOrb } from '../swarm/AgentOrb';

export interface Preview { w: number; h: number; px: Uint8ClampedArray<ArrayBuffer> }
/** An in-flight assignment only. Finished tiles live in the `recent` strip. */
export interface Running { taskId: string; owner: string; fraction: number }

function Mini({ p, label }: { p: Preview; label: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current; if (!c) return;
    c.width = p.w; c.height = p.h;
    c.getContext('2d')!.putImageData(new ImageData(p.px, p.w, p.h), 0, 0);
  }, [p]);
  return <canvas ref={ref} className="mini" aria-label={label} role="img" />;
}

interface Props { jobs: Record<string, Running>; recent: Preview[]; rendered: number; owner: string; max: number }

/** The agent arrives while real assignments are in flight; when idle it departs and the card collapses to a summary. */
export function ArrivalCard({ jobs, recent, rendered, owner, max }: Props) {
  const reduce = useReducedMotion();
  const live = Object.entries(jobs).slice(0, Math.max(1, max));
  const name = live[0]?.[1].owner || owner;
  const working = live.length > 0;
  if (!working && rendered === 0) return null;
  return (
    <section className={'arrival' + (working ? '' : ' idle')} aria-live="polite">
      <AnimatePresence initial={false}>
        {working && (
          <motion.div key="orb" initial={reduce ? { opacity: 0 } : { opacity: 0, y: -50, scale: 0.6 }} animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={reduce ? { opacity: 0 } : { opacity: 0, y: -60, scale: 0.5 }} transition={{ type: 'spring', stiffness: 220, damping: 22 }}>
            <AgentOrb name={name} active size={72} showLabel={false} />
          </motion.div>
        )}
      </AnimatePresence>
      <div className="arrival-body">
        <span className="eyebrow">{working ? 'agent has arrived' : 'agent has left'}</span>
        {live.map(([id, j]) => {
          const pct = Math.round(Math.min(1, Math.max(0, j.fraction)) * 100);
          return (
            <div key={id} className="arrival-task">
              <div className="row">
                <span>Rendering tile <b className="mono">{j.taskId}</b> for <span className="mono ens">{j.owner}</span></span>
                <span className="spacer" /><span className="mono dim">{pct}%</span>
              </div>
              <div className="bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={`Tile ${j.taskId} progress`}><i style={{ width: pct + '%' }} /></div>
            </div>
          );
        })}
        {rendered > 0 && (
          <>
            <span className="dim">{rendered} tile{rendered === 1 ? '' : 's'} rendered for <span className="mono ens">{name}</span></span>
            <div className="thumbs">{recent.map((p, i) => <Mini key={i} p={p} label="Finished tile preview" />)}</div>
          </>
        )}
      </div>
    </section>
  );
}
