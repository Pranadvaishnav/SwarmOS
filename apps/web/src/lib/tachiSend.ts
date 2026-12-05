/**
 * Wallet reads + send. The browser signs with the stored key (wallet.ts) and the SDK; the coordinator only relays signed hex
 * and answers read-only chain queries (the Tachi RPC has no CORS). Fees are paid from THIS wallet's own VTXOs; the coordinator never funds them.
 */
import { buildCallTx, evmTxHash, evmTxHex, maxGasFeeSats, signEVMTx } from '@tachibtc/tachi-sdk-ts';
import { signDigest } from '../wallet';

export interface WalletInfo {
  address: string; token: string; balance: string; feeSats: number; nonce: string;
  spendable: { id: string; amount: number }[];
  history: { direction: 'in'; txHash: string; amount: string; jobId: string; ts: number | null }[];
  historySource: string;
}
const pad = (h: string) => h.replace(/^0x/, '').toLowerCase().padStart(64, '0');
export const transferData = (to: string, amount: bigint) => '0xa9059cbb' + pad(to) + amount.toString(16).padStart(64, '0');
export const isAddress = (s: string) => /^0x[0-9a-fA-F]{40}$/.test(s);
export const explorerTx = (h: string) => `https://signet.tachibtcscan.com/tx/${h.replace(/^0x/, '')}`;

/** "1.25" -> 1250000000000000000n; null when malformed or more than 18 decimals. */
export function parseAmount(s: string): bigint | null {
  const m = s.trim().match(/^(\d{1,20})(?:\.(\d{1,18}))?$/); if (!m) return null;
  return BigInt(m[1]) * 10n ** 18n + BigInt((m[2] ?? '').padEnd(18, '0'));
}

export async function fetchWallet(pubKey: string): Promise<WalletInfo> {
  const r = await fetch(`/api/wallet/${pubKey}`); const j = await r.json();
  if (!j.ok) throw new Error(j.error ?? 'wallet read failed');
  return j as WalletInfo;
}

export interface Estimate { gasLimit: bigint; feeSats: bigint; wouldSucceed: boolean; error?: string }
export async function estimateSend(pubKey: string, to: string, amount: bigint): Promise<Estimate> {
  const j = await (await fetch(`/api/wallet/${pubKey}/estimate?to=${to}&amount=${amount}`)).json();
  if (!j.ok) throw new Error(j.error ?? 'estimate failed');
  const gasLimit = (BigInt(j.gasUsed) * 13n) / 10n + 30_000n;
  return { gasLimit, feeSats: maxGasFeeSats({ gasLimit, gasPrice: 1n }), wouldSucceed: !!j.wouldSucceed, error: j.error };
}

/** Sign locally and relay. Throws with a clear message when this wallet has no VTXO to pay the fee. */
export async function sendToken(pubKey: string, info: WalletInfo, to: string, amount: bigint, est: Estimate): Promise<string> {
  const vtxo = info.spendable.find((v) => BigInt(v.amount) >= est.feeSats);
  if (!vtxo) throw new Error(`No Signet BTC to pay the network fee: this wallet needs a spendable VTXO of at least ${est.feeSats} sats. The coordinator never pays fees.`);
  const tx = buildCallTx({ inputs: [vtxo.id], pubKey, nonce: BigInt(info.nonce), gasLimit: est.gasLimit, gasPrice: 1n, to: info.token, data: transferData(to, amount) });
  const signed = await signEVMTx(tx, async (h: Uint8Array) => signDigest(h));
  const hash = await evmTxHash(signed);
  const res = await (await fetch('/api/wallet/relay', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tx: evmTxHex(signed) }) })).json();
  if (!res.ok) throw new Error('Network rejected the transaction: ' + (res.log || res.error || 'unknown'));
  return hash;
}
export async function waitConfirmed(hash: string, ms = 90_000): Promise<'confirmed' | 'reverted' | 'pending'> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const j = await (await fetch(`/api/receipt/${hash}`)).json().catch(() => null);
    if (j?.found) return j.status === 1 ? 'confirmed' : 'reverted';
    await new Promise((r) => setTimeout(r, 2000));
  }
  return 'pending';
}
