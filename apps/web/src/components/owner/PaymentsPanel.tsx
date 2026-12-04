import type { PaymentEvent } from '@swarmos/shared';
import { fmtToken } from '../../lib/format';
import { PaymentList } from '../swarm/PaymentList';

export function PaymentsPanel({ payments }: { payments: PaymentEvent[] }) {
  const paid = payments.filter((p) => p.state === 'confirmed').reduce((a, p) => { try { return a + BigInt(p.amount); } catch { return a; } }, 0n);
  return (
    <section className="panel" aria-labelledby="h-pay">
      <h2 id="h-pay">Payouts <small className="mono">Tachi signet</small></h2>
      {payments.length > 0 && <p className="note"><b className="amber mono">{fmtToken(paid)} tSWARM</b> confirmed on-chain across {payments.filter((p) => p.state === 'confirmed').length} payout(s)</p>}
      <PaymentList payments={payments} />
    </section>
  );
}
