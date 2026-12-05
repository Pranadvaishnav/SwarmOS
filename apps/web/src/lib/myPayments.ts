import type { PaymentEvent } from '@swarmos/shared';

/** Payments whose recipient is THIS device's payout address (lowercase compare). Other workers' payouts in the same room/job never appear. */
export function myPayments(payments: readonly PaymentEvent[], address: string): PaymentEvent[] {
  const a = address.toLowerCase();
  return payments.filter((p) => p.recipient?.toLowerCase() === a);
}
/** Sum of CONFIRMED payouts only (pending and failed never count as earned), base units. */
export function earnedTotal(payments: readonly PaymentEvent[]): bigint {
  let t = 0n;
  for (const p of payments) if (p.state === 'confirmed') { try { t += BigInt(p.amount); } catch { /* malformed amount: ignore */ } }
  return t;
}
