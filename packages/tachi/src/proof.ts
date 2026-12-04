import { schnorr } from "@noble/curves/secp256k1";
import { createHash } from "node:crypto";
import { evmAddressFromPubKey } from "@tachibtc/tachi-sdk-ts";

/**
 * Verify a worker key-ownership proof (DECISIONS #12): BIP-340 Schnorr signature over sha256(utf8(message)) by `pubKey`
 * (x-only hex), and the Tachi EVM address derived from pubKey must equal `payoutAddress`. Never throws.
 */
export function verifyKeyProof(message: string, proof: { pubKey: string; sig: string }, payoutAddress: string): boolean {
  try {
    if (evmAddressFromPubKey(proof.pubKey).toLowerCase() !== payoutAddress.toLowerCase()) return false;
    return schnorr.verify(proof.sig, createHash("sha256").update(message, "utf8").digest(), proof.pubKey);
  } catch { return false; }
}
