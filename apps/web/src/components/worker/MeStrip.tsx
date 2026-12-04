import type { WorkerPublic } from '@swarmos/shared';
import { fmtToken } from '../../lib/format';
import { IdentityBadge } from '../swarm/IdentityBadge';

/** Always-visible summary: your ENS name (from ENS, never self-declared) and what you have earned. */
export function MeStrip({ me, sharing }: { me: WorkerPublic | null; sharing: boolean }) {
  if (!me || (!sharing && me.identityStatus === 'none')) return null;
  const pending = me.identityStatus === 'issuing' || me.identityStatus === 'resolving';
  const name = me.identity?.ensName;
  return (
    <div className="me" aria-label="Your device">
      <div className="me-main">
        <span className="eyebrow">{sharing ? 'sharing as' : 'your swarm identity'}</span>
        <span className={'mono me-ens' + (pending ? ' pending' : '')} title={name}>{name ?? (pending ? (me.identityStatus === 'issuing' ? 'minting on ENS…' : 'resolving…') : 'no identity yet')}</span>
        <IdentityBadge w={me} />
      </div>
      <div className="me-earn">
        <span className="eyebrow">earned</span>
        <b className="mono amber">{fmtToken(me.earned)}</b>
        <small className="dim">tSWARM · {me.tilesCompleted} tiles</small>
      </div>
    </div>
  );
}
