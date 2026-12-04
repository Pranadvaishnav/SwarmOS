import { config } from "dotenv";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { bech32m } from "@scure/base";
import { schnorr } from "@noble/curves/secp256k1";
import { TachiClient, evmAddressFromPubKey } from "@tachibtc/tachi-sdk-ts";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
config({ path: path.join(ROOT, ".env"), quiet: true });

export const RPC_URL = process.env.TACHI_RPC_URL || "https://rpc-signet.tachibtc.com";
export const EXPLORER = "https://signet.tachibtcscan.com";

export function need(name: string): `0x${string}` {
  const v = process.env[name];
  if (!v) throw new Error(`missing env ${name}`);
  return (v.startsWith("0x") ? v : `0x${v}`) as `0x${string}`;
}

/** Tachi identity of a 32-byte secp256k1 private key (never logs the key). */
export function identity(key: `0x${string}`) {
  const priv = Buffer.from(key.slice(2), "hex");
  const pubKey = Buffer.from(schnorr.getPublicKey(priv)).toString("hex");
  return { pubKey, evm: evmAddressFromPubKey(pubKey) as `0x${string}` };
}

export const client = () => new TachiClient({ baseUrl: RPC_URL });

/** Signet taproot (tb1p) encoding of the x-only key that owns a wallet's VTXOs. Unverified as faucet input: see docs/research/tachi.md. */
export const tb1p = (xonlyHex: string) => bech32m.encode("tb", [1, ...bech32m.toWords(Buffer.from(xonlyHex, "hex"))]);
