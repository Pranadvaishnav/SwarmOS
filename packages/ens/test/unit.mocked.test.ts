// MOCKED tests: no network. Reads are faked via the publicClient test seam.
import { describe, expect, it, vi } from 'vitest';
import type { PublicClient } from 'viem';
import { KEYS, TACHI_COIN_TYPE, TACHI_CHAIN_ID, evmCoinType, createEnsClient, evaluateIdentity, buildRecordCalls, toTextRecords } from '../src/index.js';

const PAYOUT = '0x1111111111111111111111111111111111111111';
const good = { payout: PAYOUT, texts: { [KEYS.workloads]: 'mandelbrot-v1', [KEYS.price]: '5' } };

describe('[mocked] ENSIP-11 coinType', () => {
  it('ORs 0x80000000 with the Tachi chainId', () => {
    expect(TACHI_CHAIN_ID).toBe(0x54434849);
    expect(TACHI_COIN_TYPE).toBe(0xd4434849n);
    expect(evmCoinType(61)).toBe(2147483709n); // ENSIP-11 spec example
  });
  it('rejects chain ids that do not fit', () => {
    expect(() => evmCoinType(0x80000000)).toThrow();
    expect(() => evmCoinType(0)).toThrow();
  });
});

describe('[mocked] eligibility', () => {
  const ev = (raw: any, w = 'mandelbrot-v1') => evaluateIdentity('w.swarmos.eth', raw, w, 'sepolia', 1);
  it('eligible when payout, workload and price present', () => expect(ev(good).eligible).toBe(true));
  it('missing payout', () => expect(ev({ ...good, payout: null })).toMatchObject({ eligible: false, payoutAddress: null }));
  it('zero payout address', () => expect(ev({ ...good, payout: '0x' + '0'.repeat(40) }).eligible).toBe(false));
  it('workload not advertised', () => expect(ev(good, 'other-v1').reason).toMatch(/not advertised/));
  it('bad price', () => expect(ev({ ...good, texts: { ...good.texts, [KEYS.price]: '1.5' } }).reason).toMatch(/price/));
  it('endpoint from ENSIP-26 agent-endpoint[web]', () =>
    expect(ev({ ...good, texts: { ...good.texts, [KEYS.agentEndpointWeb]: 'https://x.example' } }).endpoint).toBe('https://x.example'));
});

describe('[mocked] record encoding', () => {
  it('rejects unsupported workloads and bad prices', () => {
    expect(() => toTextRecords({ workloads: ['evil-v1'] })).toThrow();
    expect(() => toTextRecords({ price: 'abc' })).toThrow();
  });
  it('batches texts + payout into calls', () => {
    expect(buildRecordCalls('a.swarmos.eth', { workloads: ['mandelbrot-v1'], price: '5', payoutAddress: PAYOUT })).toHaveLength(3);
  });
});

describe('[mocked] resolveAgent', () => {
  const mk = (over: Partial<Record<string, any>>) => {
    const pc = {
      getEnsResolver: vi.fn(async () => '0x2222222222222222222222222222222222222222'),
      getEnsAddress: vi.fn(async () => PAYOUT),
      getEnsText: vi.fn(async ({ key }: any) => ({ [KEYS.workloads]: 'mandelbrot-v1', [KEYS.price]: '5' } as any)[key] ?? null),
      ...over,
    };
    return { pc, c: createEnsClient({ rpcUrl: 'http://x', publicClient: pc as unknown as PublicClient }) };
  };
  const opts = { requiredWorkload: 'mandelbrot-v1' };
  it('eligible + cached within TTL, bypass refetches', async () => {
    const { pc, c } = mk({});
    expect((await c.resolveAgent('W.SwarmOS.eth', opts)).eligible).toBe(true);
    await c.resolveAgent('w.swarmos.eth', opts);
    expect(pc.getEnsAddress).toHaveBeenCalledTimes(1);
    await c.resolveAgent('w.swarmos.eth', { ...opts, bypassCache: true });
    expect(pc.getEnsAddress).toHaveBeenCalledTimes(2);
  });
  it('removing a workload flips eligibility after bypass', async () => {
    const { pc, c } = mk({});
    await c.resolveAgent('w.swarmos.eth', opts);
    pc.getEnsText.mockImplementation(async ({ key }: any) => (key === KEYS.price ? '5' : null));
    const r = await c.resolveAgent('w.swarmos.eth', { ...opts, bypassCache: true });
    expect(r.eligible).toBe(false);
  });
  it('no resolver -> typed ineligible, no throw', async () => {
    const { c } = mk({ getEnsResolver: vi.fn(async () => { throw new Error('none'); }) });
    expect(await c.resolveAgent('nope.eth', opts)).toMatchObject({ eligible: false, reason: expect.stringMatching(/does not resolve/) });
  });
  it('resolver error is typed and not cached', async () => {
    const { pc, c } = mk({ getEnsAddress: vi.fn(async () => { throw new Error('boom'); }) });
    expect(await c.resolveAgent('w.swarmos.eth', opts)).toMatchObject({ eligible: false, reason: expect.stringMatching(/resolver error/) });
    pc.getEnsAddress.mockResolvedValue(PAYOUT);
    expect((await c.resolveAgent('w.swarmos.eth', opts)).eligible).toBe(true);
  });
  it('invalid name (ENSIP-15) -> ineligible', async () => {
    const { c } = mk({});
    expect((await c.resolveAgent('bad..name', opts)).eligible).toBe(false);
  });
  it('timeout -> typed failure', async () => {
    const { c } = mk({ getEnsResolver: vi.fn(() => new Promise(() => {})) });
    expect((await c.resolveAgent('w.swarmos.eth', { ...opts, timeoutMs: 50 })).reason).toMatch(/timed out/);
  });
});
