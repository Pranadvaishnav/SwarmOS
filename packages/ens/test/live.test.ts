// LIVE read-only test against Sepolia (needs SEPOLIA_RPC_URL in root .env). No writes.
import { config } from 'dotenv';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createEnsClient } from '../src/index.js';

config({ path: resolve(__dirname, '../../../.env') });
const rpcUrl = process.env.SEPOLIA_RPC_URL;

describe.skipIf(!rpcUrl)('[live] Sepolia read-only', () => {
  const c = createEnsClient({ rpcUrl: rpcUrl! });
  it('pinned pre-redeploy UniversalResolverV2 resolves our live name orchestrator.swarmos.eth with its records (ENS redeployed Sepolia v2 on 2026-12-07)', async () => {
    const r = await c.resolveAgent('orchestrator.swarmos.eth', { requiredWorkload: 'mandelbrot-v1', bypassCache: true });
    expect(r.eligible).toBe(true);
    expect(r.workloads).toContain('mandelbrot-v1');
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
