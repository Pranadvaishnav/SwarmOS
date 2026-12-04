import fs from "node:fs";
import path from "node:path";
import { generatePrivateKey, privateKeyToAddress } from "viem/accounts";
import { createSettlementClient, SettlementError } from "../src/index.js";
import { ROOT, RPC_URL, need } from "./lib.js";

const dep = JSON.parse(fs.readFileSync(path.join(ROOT, "deployments/tachi-signet.json"), "utf8"));
const sc = createSettlementClient({ rpcUrl: RPC_URL, coordinatorKey: need("TACHI_COORDINATOR_PRIVATE_KEY"), settlementAddress: dep.settlement, tokenAddress: dep.token });
const E18 = 10n ** 18n;
const run = Date.now().toString(36);
const jobId = `smoke-job-${run}`;
const recipient = privateKeyToAddress(generatePrivateKey()); // fresh address; key discarded
const log = (k: string, r: { txHash: string; explorerUrl: string }) => console.log(k, r.explorerUrl);
const result: Record<string, unknown> = { jobId, recipient };

const funderBefore = await sc.balanceOf(dep.funder);
result.open = await sc.openJob(jobId, dep.funder, 100n * E18); log("openJob", result.open as any);
const pay = { jobId, receiptId: `receipt-${run}-1`, recipient, amount: 25n * E18 };
result.payout = await sc.payout(pay); log("payout", result.payout as any);

const got = await sc.balanceOf(recipient);
if (got !== 25n * E18) throw new Error(`recipient balance ${got} != 25e18`);
console.log("recipient token balance verified:", got.toString());

// Duplicate receipt: simulated via evmCall (not sent on-chain) and also via the client's write path, which simulates first and throws before broadcasting.
const simReason = await sc.simulatePayout(pay);
console.log("duplicate simulation revert reason:", simReason);
if (!simReason?.includes("receipt used")) throw new Error("duplicate payout was not rejected in simulation");
try { await sc.payout(pay); throw new Error("duplicate payout unexpectedly succeeded"); }
catch (e) { if (!(e instanceof SettlementError) || e.kind !== "rejected") throw e; console.log("duplicate payout rejected (SIMULATED, nothing broadcast):", e.message); }
result.duplicateRejected = { mode: "simulated-not-onchain", reason: simReason };

result.finalize = await sc.finalizeJob(jobId); log("finalizeJob", result.finalize as any);
const funderAfter = await sc.balanceOf(dep.funder);
if (funderAfter !== funderBefore - 25n * E18) throw new Error(`refund mismatch: ${funderBefore} -> ${funderAfter}`);
console.log("refund verified: funder net spend = 25 tSWARM");
const job = await sc.getJob(jobId);
console.log("job", { ...job, budget: String(job.budget), spent: String(job.spent) });

fs.writeFileSync(path.join(ROOT, "deployments/tachi-signet-smoke.json"), JSON.stringify(result, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2) + "\n");
console.log("SMOKE PASS");
