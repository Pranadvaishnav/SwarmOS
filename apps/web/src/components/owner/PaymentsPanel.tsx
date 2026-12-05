import type { InfraStatus, PaymentEvent } from '@swarmos/shared';
import { fmtToken } from '../../lib/format';
import { PaymentList } from '../swarm/PaymentList';

/** Group payouts by job: the current job first, then earlier jobs, newest first. */
function byJob(payments: PaymentEvent[], current?: string): { jobId: string; items: PaymentEvent[] }[] {
  const order: string[] = [];
  for (const p of payments) { const i = order.indexOf(p.jobId); if (i >= 0) order.splice(i, 1); order.push(p.jobId); } // most recently touched last
  const ids = order.reverse();
  if (current && ids.includes(current)) ids.splice(0, ids.length, current, ...ids.filter((x) => x !== current));
  return ids.map((jobId) => ({ jobId, items: payments.filter((p) => p.jobId === jobId) }));
}

export function PaymentsPanel({ payments, infra, currentJobId }: { payments: PaymentEvent[]; infra: InfraStatus | null; currentJobId?: string }) {
  const groups = byJob(payments, currentJobId);
  const confirmed = payments.filter((p) => p.state === 'confirmed');
  const pending = payments.filter((p) => p.state === 'pending').length;
  const paid = confirmed.reduce((a, p) => { try { return a + BigInt(p.amount); } catch { return a; } }, 0n);
  const off = infra && !infra.settlement.enabled;
  return (
    <section className="panel" aria-labelledby="h-pay">
      <h2 id="h-pay">Worker payments <small className="mono">Tachi signet</small></h2>
      {off && <p className="note warn">Payments unavailable{infra.settlement.reason ? `: ${infra.settlement.reason}` : ''}. Accepted work will not be paid.</p>}
      {payments.length > 0 && (
        <p className="note">
          <b className="amber mono">{fmtToken(paid)} tSWARM</b> confirmed on-chain across {confirmed.length} worker payment(s). Unused budget is refunded to the escrow funder as a separate transfer
          {pending > 0 ? <>, <span className="accent">{pending} pending receipt</span></> : null}
        </p>
      )}
      {groups.length <= 1 && <PaymentList payments={payments} empty={off ? 'No payouts: settlement is off' : 'Payouts appear here once tiles are accepted and settled'} />}
      {groups.length > 1 && groups.map((g, i) => (
        <div key={g.jobId} className="pay-group">
          <h3 className="eyebrow">{g.jobId === currentJobId ? 'This job' : i === 0 && !currentJobId ? 'Latest job' : 'Earlier job'} <span className="mono">{g.jobId.slice(0, 8)}</span></h3>
          <PaymentList payments={g.items} />
        </div>
      ))}
    </section>
  );
}
