/**
 * Worker-held Tachi test wallet. The key is generated and kept ONLY in this
 * browser (localStorage); the server never sees it. The payout address is the
 * Tachi EVM address for the BIP-340 x-only pubkey (same derivation the Tachi
 * chain uses for msg.sender), so the worker can later spend what it earns.
 * TEST ASSETS ONLY — localStorage is not secure key storage.
 */
import { schnorr } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { workerProofMessage } from '@swarmos/shared';
import { evmAddressFromPubKey } from '@tachibtc/tachi-sdk-ts';

const KEY = 'swarmos.tachiTestKey.v1';
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const unhex = (h: string) => Uint8Array.from(h.match(/../g)!.map((x) => parseInt(x, 16)));

export interface WorkerWallet { address: `0x${string}`; pubKey: string; createdNow: boolean }

export function loadOrCreateWallet(): WorkerWallet {
  let k = localStorage.getItem(KEY);
  let createdNow = false;
  if (!k || !/^[0-9a-f]{64}$/.test(k)) {
    k = hex(schnorr.utils.randomPrivateKey());
    localStorage.setItem(KEY, k);
    createdNow = true;
  }
  const pub = schnorr.getPublicKey(unhex(k));
  const address = evmAddressFromPubKey(pub).toLowerCase() as `0x${string}`;
  return { address, pubKey: hex(pub), createdNow };
}

/** Export the private key so the worker can import it elsewhere (explicit user action only). */
export function exportWalletKey(): string | null {
  return localStorage.getItem(KEY);
}

export type ParsedKey = { ok: true; key: string; address: `0x${string}`; pubKey: string } | { ok: false; error: string };
/** Validate a pasted private key (32-byte hex, optional 0x) and derive its address. Pure: nothing is stored. */
export function parseKeyHex(input: string): ParsedKey {
  const k = input.trim().replace(/^0x/i, '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(k)) return { ok: false, error: 'A key is exactly 64 hex characters (32 bytes).' };
  try {
    const pub = schnorr.getPublicKey(unhex(k));
    return { ok: true, key: k, pubKey: hex(pub), address: evmAddressFromPubKey(pub).toLowerCase() as `0x${string}` };
  } catch { return { ok: false, error: 'That is not a valid secp256k1 private key.' }; }
}
/**
 * Replace the stored key with `input` (caller has ALREADY shown the derived address and obtained explicit confirmation).
 * The previous key is never deleted: it is kept under `swarmos.tachiTestKey.prev.<address>` so it can be restored.
 */
export function replaceWalletKey(input: string): ParsedKey {
  const p = parseKeyHex(input); if (!p.ok) return p;
  const cur = localStorage.getItem(KEY);
  if (cur && cur !== p.key && /^[0-9a-f]{64}$/.test(cur)) {
    const old = parseKeyHex(cur);
    if (old.ok) localStorage.setItem('swarmos.tachiTestKey.prev.' + old.address, cur);
  }
  localStorage.setItem(KEY, p.key);
  return p;
}
/** Sign a 32-byte digest with the stored key (the key never leaves this module). */
export function signDigest(h: Uint8Array): Uint8Array {
  const k = localStorage.getItem(KEY);
  if (!k || !/^[0-9a-f]{64}$/.test(k)) throw new Error('no wallet key');
  return schnorr.sign(h, unhex(k));
}

/** Key-ownership proof (DECISIONS #12). `scope` is the roomId (workers) or providerProofScope(providerId) (providers). Signs in place; the key never leaves this module. */
export function signProof(scope: string, nonce: string): { pubKey: string; sig: string } | null {
  const k = localStorage.getItem(KEY);
  if (!k || !/^[0-9a-f]{64}$/.test(k)) return null;
  const w = loadOrCreateWallet();
  const msg = sha256(new TextEncoder().encode(workerProofMessage(scope, nonce, w.address)));
  return { pubKey: w.pubKey, sig: hex(schnorr.sign(msg, unhex(k))) };
}

/** ENS name previously issued for THIS wallet address (bound to the address, so a new wallet never claims it). */
const ensKey = (address: string) => 'swarmos.ens.v1.' + address.toLowerCase();
export const loadStoredEns = (address: string): string | null => localStorage.getItem(ensKey(address));
export const storeEns = (address: string, name: string) => localStorage.setItem(ensKey(address), name);
export const forgetEns = (address: string) => localStorage.removeItem(ensKey(address));
