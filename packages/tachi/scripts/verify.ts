// Independent read-only verification of Tachi settlement evidence.
// Usage: npx tsx scripts/verify.ts [--tx <hash>]... [--addr <0x..>]... [--job <jobId>]...
// Prints receipt status per tx, tSWARM balance per address, on-chain job state. No keys needed.
import fs from "node:fs";
import path from "node:path";
import { generatePrivateKey } from "viem/accounts";
import { createSettlementClient } from "../src/index.js";
import { client, ROOT, RPC_URL } from "./lib.js";

const dep = JSON.parse(fs.readFileSync(path.join(ROOT, "deployments/tachi-signet.json"), "utf8"));
const args = process.argv.slice(2);
const all = (flag: string) => args.flatMap((a, i) => (a === flag && args[i + 1] ? [args[i + 1]] : []));
const c = client();
// Throwaway key: the client requires a signer, but this script only reads (never sends).
const sc = createSettlementClient({ rpcUrl: RPC_URL, coordinatorKey: generatePrivateKey(), settlementAddress: dep.settlement, tokenAddress: dep.token });
const fmt = (v: bigint) => `${v / 10n ** 18n}.${(v % 10n ** 18n).toString().padStart(18, "0").slice(0, 6)}`;
const big = (_k: string, v: unknown) => (typeof v === "bigint" ? v.toString() : v);

for (const h of all("--tx")) {
  const hash = h.replace(/^0x/, "");
  try {
    const rc = await c.getEvmReceipt(hash);
    console.log("tx", hash, "status", rc.status, "gas", rc.gas_used, `https://signet.tachibtcscan.com/tx/${hash}`);
  } catch (e) { console.log("tx", hash, "ERROR", (e as Error).message.slice(0, 120)); }
}
for (const a of all("--addr")) console.log("tSWARM", a, fmt(await sc.balanceOf(a as `0x${string}`)));
for (const j of all("--job")) console.log("job", j, JSON.stringify(await sc.getJob(j), big));
