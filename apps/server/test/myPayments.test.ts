import { describe, expect, it } from 'vitest';
import type { PaymentEvent } from '@swarmos/shared';
import { earnedTotal, myPayments } from '../../web/src/lib/myPayments';

const A = '0xAAaa' + 'a'.repeat(36), B = '0x' + 'b'.repeat(40);
const pay = (id: string, recipient: string, amount: string, state: PaymentEvent['state'], jobId = 'j1'): PaymentEvent =>
  ({ paymentId: id, jobId, workerId: 'w', ensName: 'n', recipient: recipient as `0x${string}`, amount, state, network: 'tachi-signet' });

describe('myPayments / earnedTotal', () => {
  it('two workers in one job: each device sees only its own payout', () => {
    const all = [pay('1', A, '10', 'confirmed'), pay('2', B, '8', 'confirmed')];
    expect(myPayments(all, A).map((p) => p.paymentId)).toEqual(['1']);
    expect(earnedTotal(myPayments(all, A))).toBe(10n);
    expect(earnedTotal(myPayments(all, B))).toBe(8n);
  });
  it('repeated jobs sum only this device\'s confirmed payouts', () => {
    const all = [pay('1', A, '10', 'confirmed', 'j1'), pay('2', B, '5', 'confirmed', 'j1'), pay('3', A, '7', 'confirmed', 'j2'), pay('4', B, '9', 'confirmed', 'j2')];
    expect(earnedTotal(myPayments(all, A))).toBe(17n);
  });
  it('mixed-case addresses match', () => {
    expect(myPayments([pay('1', A.toLowerCase(), '1', 'confirmed')], A.toUpperCase().replace('0X', '0x'))).toHaveLength(1);
  });
  it('pending and failed are listed but never counted as earned', () => {
    const mine = myPayments([pay('1', A, '10', 'confirmed'), pay('2', A, '5', 'pending'), pay('3', A, '3', 'failed')], A);
    expect(mine).toHaveLength(3); expect(earnedTotal(mine)).toBe(10n);
  });
  it('unknown address gets nothing; malformed amount ignored', () => {
    expect(myPayments([pay('1', A, '10', 'confirmed')], '0x' + 'c'.repeat(40))).toEqual([]);
    expect(earnedTotal([pay('1', A, 'x', 'confirmed')])).toBe(0n);
  });
});
