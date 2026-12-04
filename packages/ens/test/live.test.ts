// LIVE read-only test against Sepolia (needs SEPOLIA_RPC_URL in root .env). No writes.
import { config } from 'dotenv';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createEnsClient } from '../src/index.js';

config({ path: resolve(__dirname, '../../../.env') });
const rpcUrl = process.env.SEPOLIA_RPC_URL;

describe.skipIf(!rpcUrl)('[live] Sepolia read-only', () => {
  const c = createEnsClient({ rpcUrl: rpcUrl! });
  it('UR v2 resolves ur.integration-tests.eth (official ENS test name) to 0x2222...', async () => {
    const a = await c.publicClient.getEnsAddress({ name: 'ur.integration-tests.eth' });
    expect(a?.toLowerCase()).toBe('0x' + '22'.repeat(20));
  }, 30_000);
  it('resolveAgent on a real name returns typed result (not a resolver error); not eligible as it has no SwarmOS records', async () => {
    const r = await c.resolveAgent('ur.integration-tests.eth', { requiredWorkload: 'mandelbrot-v1', bypassCache: true });
    expect(r.eligible).toBe(false);
    expect(r.reason).not.toMatch(/resolver error|does not resolve/);
  }, 30_000);
  it('unregistered name is typed ineligible', async () => {
    const r = await c.resolveAgent('swarmos-does-not-exist-zz9.eth', { requiredWorkload: 'mandelbrot-v1', bypassCache: true });
    expect(r.eligible).toBe(false);
  }, 30_000);
});
