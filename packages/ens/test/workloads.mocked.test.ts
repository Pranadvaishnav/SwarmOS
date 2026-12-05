// MOCKED: no network, no transactions.
import { describe, expect, it } from 'vitest';
import type { PublicClient } from 'viem';
import { KEYS, buildRecordCalls, createEnsClient, toTextRecords } from '../src/index.js';

const PAYOUT = '0x1111111111111111111111111111111111111111';

describe('[mocked] swarmos.workloads for V3 workloads', () => {
  it('accepts every audited workload id and rejects anything else', () => {
    expect(toTextRecords({ workloads: ['mandelbrot-v1', 'image-filter-v1', 'matmul-v1', 'montecarlo-pi-v1'] })[KEYS.workloads]).toBe('mandelbrot-v1,image-filter-v1,matmul-v1,montecarlo-pi-v1');
    expect(() => toTextRecords({ workloads: ['python-v1'] })).toThrow(/unsupported/);
  });
  it('a workloads-only update encodes exactly ONE setText call: no payout address, price or name change', () => {
    const calls = buildRecordCalls('dev.swarmos.eth', { workloads: ['image-filter-v1'] });
    expect(calls).toHaveLength(1);
    expect(calls.some((c) => c.startsWith('0x8b95dd71'))).toBe(false); // setAddress(bytes,uint256,bytes) selector must be absent
    expect(buildRecordCalls('dev.swarmos.eth', { workloads: ['image-filter-v1'], payoutAddress: PAYOUT })).toHaveLength(2); // sanity: payout WOULD add a call
  });
  it('updateWorkerRecords validates input before any write; without an issuer key it cannot send a transaction', async () => {
    const pc = { getEnsResolver: async () => '0x2222222222222222222222222222222222222222' } as unknown as PublicClient;
    const c = createEnsClient({ rpcUrl: 'http://x', publicClient: pc });
    await expect(c.updateWorkerRecords('dev.swarmos.eth', [])).rejects.toThrow(/at least one/);
    await expect(c.updateWorkerRecords('dev.swarmos.eth', ['evil-v1'])).rejects.toThrow(/unsupported/);
    await expect(c.updateWorkerRecords('dev.swarmos.eth', ['image-filter-v1'])).rejects.toThrow(/privateKey required/);
  });
});
