import { AnimatePresence, motion, useReducedMotion } from 'motion/react';

interface Props {
  name: string;
  /** true while the job is planning/running (real server state). */
  active: boolean;
  /** Increments on each real agent:log event; triggers a ripple. */
  ping?: number;
  size?: number;
  showLabel?: boolean;
}

export function AgentOrb({ name, active, ping = 0, size = 112, showLabel = true }: Props) {
  const reduce = useReducedMotion();
  return (
    <div className="orb-wrap">
      <div className={'orb' + (active ? ' active' : '')} style={{ width: size, height: size }} role="img" aria-label={`Agent ${name}${active ? ', working' : ', idle'}`}>
        <AnimatePresence>
          {!reduce && ping > 0 && (
            <motion.span key={ping} className="orb-ripple" initial={{ scale: 0.9, opacity: 0.55 }} animate={{ scale: 1.9, opacity: 0 }} exit={{ opacity: 0 }} transition={{ duration: 1.1, ease: 'easeOut' }} />
          )}
        </AnimatePresence>
        <span className="orb-ring" />
        <span className="orb-core" />
      </div>
      {showLabel && <div className="orb-label"><span className="eyebrow">orchestrator</span><span className="mono ens">{name}</span></div>}
    </div>
  );
}
