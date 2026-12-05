/**
 * Read-only wallet helpers for the browser wallet panel + a signed-transaction relay. NO keys are involved anywhere:
 * the browser signs; this only reads chain state and forwards already-signed hex. (The Tachi RPC sends no CORS headers,
 * so browsers cannot call it directly.) Fees are paid by the sending wallet's own VTXOs, never by the coordinator.
 */
import type { Express, Request, Response } from 'express';
import express from 'express';
import { TachiClient, evmAddressFromPubKey } from '@tachibtc/tachi-sdk-ts';
import { TokenBucket } from './ratelimit';
import type { JournalEntry } from './journal';

const PUB = /^[0-9a-f]{64}$/;
const ADDR = /^0x[0-9a-fA-F]{40}$/;
const pad = (h: string) => h.replace(/^0x/, '').toLowerCase().padStart(64, '0');
export const balanceOfData = (addr: string) => '0x70a08231' + pad(addr);
export const transferData = (to: string, amount: bigint) => '0xa9059cbb' + pad(to) + amount.toString(16).padStart(64, '0');
export const isPubKey = (s: unknown): s is string => typeof s === 'string' && PUB.test(s);
export const isAddress = (s: unknown): s is string => typeof s === 'string' && ADDR.test(s);

export interface WalletApiDeps { rpcUrl: string; token: string | null; journal: () => Map<string, JournalEntry>; client?: Pick<TachiClient, 'evmCall' | 'getAddressVtxos' | 'getEvmNonce' | 'getEvmReceipt' | 'broadcastTxSync'> }

export function mountWalletApi(app: Express, d: WalletApiDeps) {
  const client = d.client ?? new TachiClient({ baseUrl: d.rpcUrl });
  const buckets = new Map<string, TokenBucket>();
  const limited = (req: Request, res: Response): boolean => {
    const ip = req.ip ?? 'x';
    let b = buckets.get(ip); if (!b) { if (buckets.size > 5000) buckets.clear(); b = new TokenBucket(20, 0.5); buckets.set(ip, b); }
    if (b.take()) return false;
    res.status(429).json({ ok: false, error: 'rate_limited' }); return true;
  };
  const noToken = (res: Response) => { res.status(503).json({ ok: false, error: 'settlement token not configured on this server' }); };
  const fail = (res: Response, e: unknown) => res.status(502).json({ ok: false, error: 'chain read failed' + (e instanceof Error ? ': ' + e.message.slice(0, 80) : '') });

  /** balance, fee funds (spendable VTXOs), nonce, and confirmed payouts this coordinator journaled for the address. */
  app.get('/api/wallet/:pubKey', async (req, res) => {
    if (limited(req, res)) return;
    const pub = String(req.params.pubKey).toLowerCase();
    if (!isPubKey(pub)) return res.status(400).json({ ok: false, error: 'pubKey must be 64 hex chars (x-only)' });
    if (!d.token) return noToken(res);
    const address = (evmAddressFromPubKey(pub) as string).toLowerCase();
    try {
      const [bal, vt, nonce] = await Promise.all([
        client.evmCall({ from: address, to: d.token, data: balanceOfData(address) }),
        client.getAddressVtxos(pub), client.getEvmNonce(pub),
      ]);
      if (bal.status !== 1) throw new Error('balanceOf reverted');
      const spendable = vt.vtxos.filter((v) => !v.spent && !v.locked).map((v) => ({ id: v.id, amount: Number(v.amount) })).sort((a, b) => b.amount - a.amount).slice(0, 20);
      const history = [...d.journal().values()]
        .filter((e) => e.state === 'confirmed' && e.txHash && e.recipient.toLowerCase() === address)
        .sort((a, b) => (b.ts ?? 0) - (a.ts ?? 0)).slice(0, 25)
        .map((e) => ({ direction: 'in' as const, txHash: e.txHash!, amount: e.amount, jobId: e.jobId, ts: e.ts ?? null }));
      res.json({ ok: true, address, token: d.token, balance: BigInt(bal.return_data ?? '0x0').toString(), spendable, feeSats: spendable.reduce((s, v) => s + v.amount, 0), nonce: nonce.toString(), history, historySource: 'confirmed payouts journaled by this coordinator (receipt-verified); your own sends are listed from this browser' });
    } catch (e) { fail(res, e); }
  });

  /** Simulates token.transfer(to, amount) from `pubKey`'s address: revert reason or gas used. */
  app.get('/api/wallet/:pubKey/estimate', async (req, res) => {
    if (limited(req, res)) return;
    const pub = String(req.params.pubKey).toLowerCase(); const to = String(req.query.to ?? ''); const amt = String(req.query.amount ?? '');
    if (!isPubKey(pub) || !isAddress(to) || !/^\d{1,40}$/.test(amt)) return res.status(400).json({ ok: false, error: 'bad parameters' });
    if (!d.token) return noToken(res);
    try {
      const from = evmAddressFromPubKey(pub) as string;
      const r = await client.evmCall({ from, to: d.token, data: transferData(to, BigInt(amt)) });
      res.json({ ok: true, wouldSucceed: r.status === 1, gasUsed: r.gas_used, error: r.status === 1 ? undefined : (r.error ?? 'transfer would revert (insufficient balance?)') });
    } catch (e) { fail(res, e); }
  });

  app.get('/api/receipt/:hash', async (req, res) => {
    if (limited(req, res)) return;
    const h = String(req.params.hash).replace(/^0x/, '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(h)) return res.status(400).json({ ok: false, error: 'bad hash' });
    try { const r = await client.getEvmReceipt(h); res.json({ ok: true, found: true, status: r.status }); }
    catch { res.json({ ok: true, found: false }); } // not applied yet
  });

  /** Forwards an already-signed EVM tx (hex). Bounded size; the fee comes from the signer's own VTXO input. */
  app.post('/api/wallet/relay', express.json({ limit: '24kb' }), async (req, res) => {
    if (limited(req, res)) return;
    const tx = (req.body as { tx?: unknown } | undefined)?.tx;
    if (typeof tx !== 'string' || !/^[0-9a-f]{20,16000}$/i.test(tx)) return res.status(400).json({ ok: false, error: 'tx must be hex' });
    try {
      const r = (await client.broadcastTxSync(tx)) as any;
      const code = r?.result?.code ?? r?.result?.response?.code ?? r?.code ?? 0;
      res.json({ ok: code === 0, code, log: String(r?.result?.log ?? r?.log ?? '').slice(0, 200) });
    } catch (e) { fail(res, e); }
  });
}
