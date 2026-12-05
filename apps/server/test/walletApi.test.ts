import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import { evmAddressFromPubKey } from '@tachibtc/tachi-sdk-ts';
import { schnorr } from '@noble/curves/secp256k1';
import { mountWalletApi, balanceOfData, transferData, isAddress, isPubKey } from '../src/walletApi';

const pub = Buffer.from(schnorr.getPublicKey(schnorr.utils.randomPrivateKey())).toString('hex');
const addr = (evmAddressFromPubKey(pub) as string).toLowerCase();
const TOKEN = '0x' + '5'.repeat(40);
async function boot(over: any = {}) {
  const client: any = {
    evmCall: vi.fn(async () => ({ status: 1, gas_used: 40000, return_data: '0x' + (5n * 10n ** 18n).toString(16).padStart(64, '0'), logs: [] })),
    getAddressVtxos: vi.fn(async () => ({ vtxos: [{ id: 'a', amount: 900, spent: false, locked: false }, { id: 'b', amount: 5000, spent: true, locked: false }, { id: 'c', amount: 700, spent: false, locked: true }] })),
    getEvmNonce: vi.fn(async () => 3n), getEvmReceipt: vi.fn(async () => ({ status: 1 })), broadcastTxSync: vi.fn(async () => ({ result: { code: 0 } })), ...over,
  };
  const app = express();
  mountWalletApi(app, { rpcUrl: 'x', token: TOKEN, client, journal: () => new Map([
    ['r1', { jobId: 'j', receiptId: 'r1', workerId: 'w', ensName: 'n', recipient: addr, amount: '7', budget: '9', state: 'confirmed', txHash: '0xabc', ts: 5 }],
    ['r2', { jobId: 'j', receiptId: 'r2', workerId: 'w', ensName: 'n', recipient: addr, amount: '8', budget: '9', state: 'intent', ts: 6 }],
    ['r3', { jobId: 'j', receiptId: 'r3', workerId: 'w', ensName: 'n', recipient: '0x' + '9'.repeat(40), amount: '8', budget: '9', state: 'confirmed', txHash: '0xdef', ts: 6 }],
  ] as any) });
  const srv = http.createServer(app); await new Promise<void>((r) => srv.listen(0, r));
  const base = `http://127.0.0.1:${(srv.address() as any).port}`;
  return { base, client, close: () => srv.close() };
}

describe('wallet api', () => {
  it('validators and calldata', () => {
    expect(isPubKey(pub)).toBe(true); expect(isPubKey('zz')).toBe(false); expect(isAddress(addr)).toBe(true); expect(isAddress('0x12')).toBe(false);
    expect(balanceOfData(addr)).toBe('0x70a08231' + '0'.repeat(24) + addr.slice(2));
    expect(transferData(addr, 255n)).toBe('0xa9059cbb' + '0'.repeat(24) + addr.slice(2) + '0'.repeat(62) + 'ff');
  });
  it('returns balance, spendable fee VTXOs only, and only confirmed journaled payouts to this address', async () => {
    const s = await boot();
    const j = await (await fetch(`${s.base}/api/wallet/${pub}`)).json();
    expect(j).toMatchObject({ ok: true, address: addr, balance: (5n * 10n ** 18n).toString(), feeSats: 900, nonce: '3' });
    expect(j.spendable).toEqual([{ id: 'a', amount: 900 }]);
    expect(j.history.map((h: any) => h.txHash)).toEqual(['0xabc']);
    s.close();
  });
  it('rejects bad inputs and never contacts the chain for them', async () => {
    const s = await boot();
    expect((await fetch(`${s.base}/api/wallet/nothex`)).status).toBe(400);
    expect((await fetch(`${s.base}/api/wallet/${pub}/estimate?to=0x1&amount=5`)).status).toBe(400);
    expect((await fetch(`${s.base}/api/wallet/${pub}/estimate?to=${addr}&amount=-1`)).status).toBe(400);
    expect((await fetch(`${s.base}/api/receipt/xyz`)).status).toBe(400);
    expect((await fetch(`${s.base}/api/wallet/relay`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tx: 'not hex!' }) })).status).toBe(400);
    expect(s.client.evmCall).not.toHaveBeenCalled(); expect(s.client.broadcastTxSync).not.toHaveBeenCalled();
    s.close();
  });
  it('estimate reports a revert; relay forwards signed hex only; rate limit kicks in', async () => {
    const s = await boot({ evmCall: vi.fn(async () => ({ status: 0, gas_used: 0, error: 'insufficient balance' })) });
    const e = await (await fetch(`${s.base}/api/wallet/${pub}/estimate?to=${addr}&amount=5`)).json();
    expect(e).toMatchObject({ ok: true, wouldSucceed: false, error: 'insufficient balance' });
    const r = await (await fetch(`${s.base}/api/wallet/relay`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tx: 'ab'.repeat(50) }) })).json();
    expect(r.ok).toBe(true); expect(s.client.broadcastTxSync).toHaveBeenCalledWith('ab'.repeat(50));
    let limited = 0; for (let i = 0; i < 40; i++) if ((await fetch(`${s.base}/api/receipt/${'a'.repeat(64)}`)).status === 429) limited++;
    expect(limited).toBeGreaterThan(0);
    s.close();
  });
});
