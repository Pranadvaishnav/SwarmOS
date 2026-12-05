import { earnedTotal } from '../../lib/myPayments';
import type { PaymentEvent, WorkerPublic } from '@swarmos/shared';
import { fmtToken } from '../../lib/format';
import { PaymentList } from '../swarm/PaymentList';

export function Earnings({ me, rendered, rejected, payments }: { me: WorkerPublic | null; rendered: number; rejected: number; payments: PaymentEvent[] }) {
  return (
    <section className="panel" aria-labelledby="h-earn">
      <h2 id="h-earn">Earnings</h2>
      <dl className="stats">
        <div><dt>Tiles accepted</dt><dd className="mono">{me?.tilesCompleted ?? 0}</dd></div>
        <div><dt>Earned</dt><dd className="mono amber">{fmtToken(earnedTotal(payments))} <small>tSWARM</small></dd></div>
        <div><dt>Rendered here</dt><dd className="mono">{rendered}{rejected ? <small> · {rejected} rejected</small> : null}</dd></div>
      </dl>
      <PaymentList payments={payments} empty="No payouts yet" />
    </section>
  );
}
