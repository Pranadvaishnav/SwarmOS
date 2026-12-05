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
