/**
 * Signet L1 funding address for a wallet key: bech32m (`tb`, witness v1) of the UNTWEAKED x-only pubkey: the same
 * encoding packages/tachi/scripts/lib.ts `tb1p` uses and the faucet-funded output form board.ts boards (plain P2TR `5120<xonly>`).
 */
const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const polymod = (values: number[]) => {
  const G = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3]; let chk = 1;
  for (const v of values) { const b = chk >>> 25; chk = ((chk & 0x1ffffff) << 5) ^ v; for (let i = 0; i < 5; i++) if ((b >>> i) & 1) chk ^= G[i]; }
  return chk >>> 0;
};
const toWords = (bytes: number[]) => {
  const out: number[] = []; let acc = 0, bits = 0;
  for (const b of bytes) { acc = (acc << 8) | b; bits += 8; while (bits >= 5) { bits -= 5; out.push((acc >>> bits) & 31); } acc &= (1 << bits) - 1; }
  if (bits) out.push((acc << (5 - bits)) & 31);
  return out;
};
export function signetTaprootAddress(xOnlyHex: string): string {
  if (!/^[0-9a-f]{64}$/i.test(xOnlyHex)) throw new Error('x-only pubkey must be 64 hex chars');
  const hrp = 'tb'; const data = [1, ...toWords(xOnlyHex.match(/../g)!.map((h) => parseInt(h, 16)))];
  const hrpExp = [...hrp].map((c) => c.charCodeAt(0) >> 5).concat([0], [...hrp].map((c) => c.charCodeAt(0) & 31));
  const mod = polymod([...hrpExp, ...data, 0, 0, 0, 0, 0, 0]) ^ 0x2bc830a3;
  const check = Array.from({ length: 6 }, (_, i) => (mod >>> (5 * (5 - i))) & 31);
  return hrp + '1' + [...data, ...check].map((d) => CHARSET[d]).join('');
}
export const MEMPOOL_SIGNET = 'https://mempool.space/signet/api';
export interface L1Utxo { txid: string; vout: number; value: number; confirmed: boolean }
/** Public L1 view of the funding address (mempool.space signet; CORS-enabled). */
export async function l1Utxos(address: string): Promise<L1Utxo[]> {
  const r = await fetch(`${MEMPOOL_SIGNET}/address/${address}/utxo`); if (!r.ok) throw new Error('L1 lookup failed');
  return ((await r.json()) as { txid: string; vout: number; value: number; status: { confirmed: boolean } }[]).map((u) => ({ txid: u.txid, vout: u.vout, value: u.value, confirmed: u.status.confirmed }));
}
