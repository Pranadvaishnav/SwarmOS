// Board faucet-sent signet BTC (plain P2TR output paying our x-only key) onto the Tachi VTXO ledger.
// Flow (from @tachibtc/taurus-vault-core): L1 deposit confirms -> signed TxDeposit (type 4) envelope -> waitForVtxoCommit.
// Run: npx tsx packages/tachi/scripts/board.ts [coordinator|funder|both] [--dry]
//  or: npx tsx packages/tachi/scripts/board.ts --key-file=<path> [--dry]   # a browser wallet key exported from My Wallet (64 hex),
//      kept in a local file you control; the key is never printed or sent anywhere (only the signed deposit is broadcast).
import { buildTachiTxDeposit, signTachiTx, broadcastTachiTx, vtxoIdFromDeposit, waitForVtxoCommit } from "@tachibtc/taurus-vault-core";
import { schnorr } from "@noble/curves/secp256k1";
import { readFileSync } from "node:fs";
import { client, identity, need, RPC_URL, tb1p } from "./lib.js";

const which = process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : "both";
const dry = process.argv.includes("--dry");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MEMPOOL = process.env.SIGNET_MEMPOOL_API || "https://mempool.space/signet/api";
const c = client();

async function utxos(addr: string): Promise<{ txid: string; vout: number; value: number; status: { confirmed: boolean } }[]> {
  return (await fetch(`${MEMPOOL}/address/${addr}/utxo`)).json() as any;
}
async function depositStatus(txid: string, vout: number): Promise<any> {
  return (await fetch(`${RPC_URL}/tachi_depositStatus?txid=${txid}&vout=${vout}`)).json();
}

async function board(name: string, keyHex: `0x${string}`) { // keyHex: 0x-prefixed 32-byte hex
  const priv = Buffer.from(keyHex.slice(2), "hex");
  const id = identity(keyHex);
  const addr = tb1p(id.pubKey);
  const have = await c.getAddress(id.pubKey);
  console.log(name, "tachi sats before:", have.balance_sat);
  for (const u of await utxos(addr)) {
    const st = await depositStatus(u.txid, u.vout);
    console.log(name, "L1 utxo", u.txid, u.vout, u.value, "->", JSON.stringify(st));
    if (st.claimed) continue;
    const ready = st.status === "claimable";
    if (!ready) { console.log("  not yet confirmed; skipping"); continue; }
    if (dry) continue;
    const pubKey = Buffer.from(id.pubKey, "hex");
    const signer = { publicKey: pubKey, signSchnorr: (h: Buffer) => Buffer.from(schnorr.sign(h, priv)) } as any;
    const draft = buildTachiTxDeposit({ userXOnly: pubKey, amountSats: BigInt(st.amount_sat ?? u.value), nonce: 0n, feeSats: 2n }); // fee 0 is rejected: "fee below minimum"
    const signed = await signTachiTx(draft, signer); // sign ONCE; never re-sign on retry (deposits are not idempotent)
    const vtxoId = vtxoIdFromDeposit(signed, 0).toString("hex");
    const res = await broadcastTachiTx(signed, { url: `${RPC_URL}/tachi_txBroadcastSync` });
    console.log("  deposit broadcast", JSON.stringify(res, (_k, v) => (typeof v === "bigint" ? String(v) : v)), "vtxoId", vtxoId);
    await waitForVtxoCommit(Buffer.from(vtxoId, "hex"), { baseUrl: RPC_URL, overallTimeoutMs: 120_000, pollIntervalMs: 2000 });
    console.log("  VTXO committed");
  }
  const after = await c.getAddress(id.pubKey);
  console.log(name, "tachi sats after:", after.balance_sat, "vtxos:", after.vtxo_count);
}

const keyFile = process.argv.find((a) => a.startsWith("--key-file="))?.slice("--key-file=".length);
if (keyFile) {
  const k = readFileSync(keyFile, "utf8").trim().replace(/^0x/, "");
  if (!/^[0-9a-fA-F]{64}$/.test(k)) { console.error("key file must contain one 64-hex private key"); process.exit(2); }
  await board("wallet", `0x${k.toLowerCase()}`);
} else {
  if (which === "both" || which === "coordinator") await board("coordinator", need("TACHI_COORDINATOR_PRIVATE_KEY"));
  if (which === "both" || which === "funder") await board("funder", need("TACHI_DEMO_FUNDER_PRIVATE_KEY"));
}
void sleep;
