import { motion } from 'motion/react';
import type { WorkerPublic } from '@swarmos/shared';
import { fmtToken, shortHex } from '../../lib/format';
import { DeviceIcon } from './icons';
import { IdentityBadge } from './IdentityBadge';

export interface Recruit { state: 'none' | 'recruited' | 'not'; share?: number; why?: string }

const STEPS = ['issuing', 'resolving', 'resolved'] as const;

/** Real identityStatus rendered as three steps; nothing advances unless the server says so. */
function IdSteps({ status }: { status: WorkerPublic['identityStatus'] }) {
  if (status === 'none') return null;
  const at = status === 'failed' ? -1 : STEPS.indexOf(status);
  return (
    <ol className="idsteps" aria-label={`ENS identity: ${status}`}>
      {STEPS.map((s, i) => <li key={s} className={status === 'failed' ? 'bad' : i < at ? 'done' : i === at ? (s === 'resolved' ? 'done' : 'now') : ''}><i aria-hidden />{s}</li>)}
    </ol>
  );
}

export function WorkerNode({ w, x, y, compact, recruit, arrival }: { w: WorkerPublic; x: number; y: number; compact: boolean; recruit: Recruit; arrival: number }) {
  const busy = w.activeTasks > 0;
  const ens = w.identity?.ensName;
  const id = w.identity;
  const notRecruited = recruit.state === 'not' && !busy;
  return (
    <motion.div
      className={'wnode' + (busy ? ' busy' : '') + (w.sharing ? '' : ' idle') + (compact ? ' compact' : '') + (recruit.state === 'recruited' ? ' recruited' : '') + (notRecruited ? ' unrecruited' : '')}
      style={{ left: x + '%', top: y + '%', x: '-50%', y: '-50%' }}
      initial={{ opacity: 0, scale: 0.4 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.6 }}
      transition={{ type: 'spring', stiffness: 260, damping: 20 }}
    >
      {arrival > 0 && <span key={arrival} className="arrive-ring" aria-hidden />}
      <div className="wnode-head">
        <span className="wnode-icon"><DeviceIcon kind={w.capabilities.userAgentClass} /></span>
        <span className="wnode-label">{w.label}</span>
        {recruit.state === 'recruited' && recruit.share != null && <span className="share-chip mono" title="Share of tiles in the agent's plan">{Math.round(recruit.share * 100)}%</span>}
      </div>
      {!compact && (
        <>
          <div className="wnode-ens mono" title={ens ?? 'No ENS identity yet'}>{ens ?? '—'}</div>
          {w.identityStatus === 'issuing' || w.identityStatus === 'resolving' || w.identityStatus === 'failed' ? <IdSteps status={w.identityStatus} /> : (
            <div className="wnode-meta"><IdentityBadge w={w} /></div>
          )}
          {id?.eligible && id.payoutAddress && (
            <div className="wnode-pay mono" title={`Payout (from ENS): ${id.payoutAddress}`}>{shortHex(id.payoutAddress, 6, 4)}{id.price ? <> · {fmtToken(id.price)}/GI</> : null}</div>
          )}
          {id && !id.eligible && <div className="wnode-why" title={id.reason}>{id.reason ?? 'not eligible'}</div>}
          {notRecruited && <div className="wnode-why dim" title={recruit.why}>not recruited{recruit.why ? `: ${recruit.why}` : ''}</div>}
          <div className="wnode-stats mono" aria-label={`${w.activeTasks} active, ${w.tilesCompleted} tiles done`}>
            <span className={busy ? 'accent' : ''}>{w.activeTasks} active</span><span>·</span><span key={w.tilesCompleted} className="tick">{w.tilesCompleted} done</span>
          </div>
        </>
      )}
      {compact && <div className="wnode-stats mono"><span className={busy ? 'accent' : ''}>{w.activeTasks}</span>/<span key={w.tilesCompleted} className="tick">{w.tilesCompleted}</span>{notRecruited && <span className="dim" title={recruit.why}> idle</span>}</div>}
    </motion.div>
  );
}
