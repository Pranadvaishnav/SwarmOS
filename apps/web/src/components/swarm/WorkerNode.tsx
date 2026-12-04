import { motion } from 'motion/react';
import type { WorkerPublic } from '@swarmos/shared';
import { DeviceIcon } from './icons';
import { IdentityBadge } from './IdentityBadge';

export function WorkerNode({ w, x, y, compact }: { w: WorkerPublic; x: number; y: number; compact: boolean }) {
  const busy = w.activeTasks > 0;
  const ens = w.identity?.ensName;
  return (
    <motion.div
      className={'wnode' + (busy ? ' busy' : '') + (w.sharing ? '' : ' idle') + (compact ? ' compact' : '')}
      style={{ left: x + '%', top: y + '%' }}
      initial={{ opacity: 0, scale: 0.6 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.6 }}
      transition={{ type: 'spring', stiffness: 260, damping: 24 }}
    >
      <div className="wnode-head">
        <span className="wnode-icon"><DeviceIcon kind={w.capabilities.userAgentClass} /></span>
        <span className="wnode-label">{w.label}</span>
      </div>
      {!compact && (
        <>
          <div className="wnode-ens mono" title={ens ?? 'No ENS identity yet'}>{ens ?? '—'}</div>
          <div className="wnode-meta">
            <IdentityBadge w={w} />
          </div>
          <div className="wnode-stats mono" aria-label={`${w.activeTasks} active, ${w.tilesCompleted} tiles done`}>
            <span className={busy ? 'accent' : ''}>{w.activeTasks} active</span><span>·</span><span>{w.tilesCompleted} done</span>
          </div>
        </>
      )}
      {compact && <div className="wnode-stats mono"><span className={busy ? 'accent' : ''}>{w.activeTasks}</span>/<span>{w.tilesCompleted}</span></div>}
    </motion.div>
  );
}
