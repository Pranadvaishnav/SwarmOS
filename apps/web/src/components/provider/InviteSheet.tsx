import { useEffect, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import type { InvitationPublic } from '@swarmos/shared';
import { fmtOps, fmtToken } from '../../lib/format';
import { AgentOrb } from '../swarm/AgentOrb';

function useCountdown(until: number) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 250); return () => clearInterval(t); }, []);
  return Math.max(0, Math.ceil((until - now) / 1000));
}

/** AirDrop-style request sheet. Everything shown comes from the server's InvitationPublic. */
const WORKLOAD_LINE: Record<string, string> = {
  'mandelbrot-v1': 'Computes tiles of a Mandelbrot image.',
  'image-filter-v1': 'Processes tiles of an image the task owner uploaded.',
  'matmul-v1': 'Multiplies blocks of two matrices the task owner uploaded.',
  'montecarlo-pi-v1': 'Runs random-sample batches to estimate pi.',
};
/** Plain-language description of what the device will run; unknown ids never claim to be Mandelbrot. */
const workloadLine = (id: string) => WORKLOAD_LINE[id] ?? 'A built-in SwarmOS workload.';

export function InviteSheet({ inv, waiting, onRespond }: { inv: InvitationPublic; waiting: boolean; onRespond: (accept: boolean) => void }) {
  const reduce = useReducedMotion();
  const left = useCountdown(inv.expiresAt);
  return (
    <div className="sheet-scrim" role="presentation">
      <motion.div className="sheet" role="alertdialog" aria-modal="true" aria-labelledby="inv-h" aria-describedby="inv-d"
        initial={reduce ? { opacity: 0 } : { opacity: 0, y: 80, scale: 0.96 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={{ type: 'spring', stiffness: 240, damping: 24 }}>
        <div className="sheet-orb"><AgentOrb name={inv.agentName} active size={84} showLabel={false} /></div>
        <p className="eyebrow">agent request</p>
        <h2 id="inv-h" className="sheet-title"><span className="mono ens">{inv.agentName}</span> wants to use your device</h2>
        <p id="inv-d" className="sheet-desc">{inv.description}</p>
        <dl className="sheet-facts">
          <div><dt>Workload</dt><dd className="mono">{inv.workload}</dd></div>
          <div><dt>Tiles</dt><dd className="mono">{inv.estTiles}</dd></div>
          <div><dt>Compute</dt><dd className="mono">≈ {fmtOps(inv.estGigaIters)}</dd></div>
          <div><dt>Duration</dt><dd className="mono">{inv.estDurationSec != null ? `≈ ${inv.estDurationSec < 1 ? '<1' : Math.round(inv.estDurationSec)} s` : 'unknown'}</dd></div>
        </dl>
        <p className="sheet-reward">Estimated reward ≈ <b className="mono amber">{fmtToken(inv.estReward)} tSWARM</b> <span className="dim">(paid only for verified work)</span></p>
        <p className="note">{workloadLine(inv.workload)} Runs only in a Web Worker. Accepting authorizes this one job; you can stop anytime.</p>
        <div className="sheet-expiry mono" aria-live="off">{waiting ? 'Waiting for the agent…' : left > 0 ? `Expires in ${left}s` : 'Expiring…'}</div>
        <div className="sheet-bar" aria-hidden><i style={{ width: Math.min(100, (left / 20) * 100) + '%' }} /></div>
        <div className="sheet-actions">
          <button type="button" className="btn big" onClick={() => onRespond(false)} disabled={waiting}>Decline</button>
          <button type="button" className="btn primary big" onClick={() => onRespond(true)} disabled={waiting}>Accept</button>
        </div>
      </motion.div>
    </div>
  );
}
