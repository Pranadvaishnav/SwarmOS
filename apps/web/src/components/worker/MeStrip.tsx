import type { PaymentEvent, WorkerPublic } from '@swarmos/shared';
import { fmtToken } from '../../lib/format';
import { earnedTotal } from '../../lib/myPayments';
import { IdentityBadge } from '../swarm/IdentityBadge';

/** Always-visible summary: your ENS name (from ENS, never self-declared) and what you have earned. */
export function MeStrip({ me, sharing, payments, welcomeBack }: { me: WorkerPublic | null; sharing: boolean; payments: PaymentEvent[]; welcomeBack: boolean }) {
  if (!me || (!sharing && me.identityStatus === 'none')) return null;
  const pending = me.identityStatus === 'issuing' || me.identityStatus === 'resolving';
  const total = earnedTotal(payments); const earned = total > 0n;
  const name = me.identity?.ensName;
  return (
    <div className="me" aria-label="Your device">
      <div className="me-main">
        <span className="eyebrow">{welcomeBack ? 'welcome back' : sharing ? 'sharing as' : 'your swarm identity'}</span>
        <span className={'mono me-ens' + (pending ? ' pending' : '')} title={name}>{name ?? (pending ? (me.identityStatus === 'issuing' ? 'minting on ENS…' : 'resolving…') : 'no identity yet')}</span>
        <IdentityBadge w={me} />
      </div>
      <div className="me-earn">
        <span className="eyebrow">earned</span>
        {earned ? <b className="mono amber">{fmtToken(total)}</b> : <b className="mono dim">—</b>}
        <small className="dim">{earned ? `tSWARM · ${me.tilesCompleted} tiles` : `${me.tilesCompleted} tiles · paid on Tachi when the job settles`}</small>
        {payments.some((p) => p.state === 'pending') && <small className="accent">payment pending…</small>}
      </div>
    </div>
  );
}
