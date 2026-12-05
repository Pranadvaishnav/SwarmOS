import { beforeEach, describe, expect, it } from 'vitest';
import { schnorr } from '@noble/curves/secp256k1';
import { evmAddressFromPubKey } from '@tachibtc/tachi-sdk-ts';
import { transferData as srvTransfer } from '../src/walletApi';

const store = new Map<string, string>();
(globalThis as any).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
const { parseKeyHex, replaceWalletKey, loadOrCreateWallet, exportWalletKey } = await import('../../web/src/wallet');
const { parseAmount, transferData } = await import('../../web/src/lib/tachiSend');

beforeEach(() => store.clear());
const K1 = '11'.repeat(32), K2 = '22'.repeat(32);
const addrOf = (k: string) => (evmAddressFromPubKey(schnorr.getPublicKey(Uint8Array.from(Buffer.from(k, 'hex')))) as string).toLowerCase();

describe('key import validation + derivation', () => {
  it('derives the same address the wallet uses; accepts 0x and uppercase', () => {
    const p = parseKeyHex('0x' + K1.toUpperCase());
    expect(p).toMatchObject({ ok: true, key: K1, address: addrOf(K1) });
  });
  it('rejects wrong length, non-hex, zero and out-of-range keys without storing anything', () => {
    for (const bad of ['', 'abc', 'zz'.repeat(32), '11'.repeat(31), '11'.repeat(33), '00'.repeat(32), 'ff'.repeat(32)]) expect(parseKeyHex(bad).ok).toBe(false);
    expect(store.size).toBe(0);
  });
  it('replace never deletes the old key (kept in a backup slot) and the new key becomes active', () => {
    const w1 = loadOrCreateWallet(); const old = exportWalletKey()!;
    const r = replaceWalletKey(K2); expect(r.ok).toBe(true);
    expect(exportWalletKey()).toBe(K2); expect(loadOrCreateWallet().address).toBe(addrOf(K2));
    expect(store.get('swarmos.tachiTestKey.prev.' + w1.address)).toBe(old);
  });
  it('an invalid replace changes nothing', () => {
    loadOrCreateWallet(); const before = exportWalletKey();
    expect(replaceWalletKey('nope').ok).toBe(false); expect(exportWalletKey()).toBe(before);
  });
});
describe('send helpers', () => {
  it('parseAmount is exact and strict', () => {
    expect(parseAmount('1')).toBe(10n ** 18n); expect(parseAmount('0.5')).toBe(5n * 10n ** 17n); expect(parseAmount('1.000000000000000001')).toBe(10n ** 18n + 1n);
    for (const bad of ['', '-1', '1e3', '1.0000000000000000001', 'abc', '1,5', '.5']) expect(parseAmount(bad)).toBeNull();
  });
  it('client and server calldata agree', () => {
    const a = '0x' + 'ab'.repeat(20);
    expect(transferData(a, 123456789n)).toBe(srvTransfer(a, 123456789n));
  });
});
