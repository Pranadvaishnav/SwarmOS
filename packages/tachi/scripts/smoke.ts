import fs from "node:fs";
import path from "node:path";
import { encodeFunctionData } from "viem";
import { generatePrivateKey, privateKeyToAddress } from "viem/accounts";
import { createSettlementClient, createTachiSender, SettlementError, swarmSettlementAbi, toBytes32 } from "../src/index.js";
import { client, identity, ROOT, RPC_URL, need } from "./lib.js";

const dep = JSON.parse(fs.readFileSync(path.join(ROOT, "deployments/tachi-signet.json"), "utf8"));
const coordKey = need("TACHI_COORDINATOR_PRIVATE_KEY");
const sc = createSettlementClient({ rpcUrl: RPC_URL, coordinatorKey: coordKey, settlementAddress: dep.settlement, tokenAddress: dep.token });
const funder = createTachiSender({ rpcUrl: RPC_URL, privateKey: need("TACHI_DEMO_FUNDER_PRIVATE_KEY") });
const c = client();
const coordSats = async () => (await c.getAddress(identity(coordKey).pubKey)).balance_sat;
const E18 = 10n ** 18n;
const run = Date.now().toString(36);
const jobId = `smoke-job-${run}`;
const recipient = privateKeyToAddress(generatePrivateKey()); // fresh address; key discarded
const result: Record<string, any> = { jobId, recipient, steps: {} };
const assert = (cond: unknown, msg: string) => { if (!cond) throw new Error("ASSERT FAILED: " + msg); };

async function step(name: string, fn: () => Promise<{ txHash: string; explorerUrl: string; gasUsed?: string }>) {
  const before = await coordSats();
  const r = await fn();
  const rc = await c.getEvmReceipt(r.txHash); // independent receipt verification
  assert(rc.status === 1, `${name} receipt status ${rc.status}`);
  const after = await coordSats();
  result.steps[name] = { ...r, receiptStatus: rc.status, gasUsed: rc.gas_used, coordinatorSatsSpent: before - after };
  console.log(name, r.explorerUrl, "gas", rc.gas_used, "sats spent", before - after);
}

const funderBefore = await sc.balanceOf(dep.funder);
await step("openJob", () => sc.openJob(jobId, dep.funder, 100n * E18));
const pay = { jobId, receiptId: `receipt-${run}-1`, recipient, amount: 25n * E18 };
await step("payout", () => sc.payout(pay));
assert((await sc.balanceOf(recipient)) === 25n * E18, "recipient balance 25 tSWARM");
console.log("recipient token balance verified: 25 tSWARM");

// Rejections (simulated via evmCall; nothing broadcast)
const dupReason = await sc.simulatePayout(pay);
assert(dupReason?.includes("receipt used"), `duplicate: ${dupReason}`);
const overReason = await sc.simulatePayout({ ...pay, receiptId: `receipt-${run}-over`, amount: 76n * E18 });
assert(overReason?.includes("over budget"), `over budget: ${overReason}`);
const unauthReason = await funder.simulate(dep.settlement, encodeFunctionData({ abi: swarmSettlementAbi, functionName: "payout", args: [toBytes32(jobId), toBytes32(`receipt-${run}-x`), recipient, 1n] }));
assert(unauthReason?.includes("not coordinator"), `unauthorized: ${unauthReason}`);
result.rejections = { duplicate: { mode: "simulated", reason: dupReason }, overBudget: { mode: "simulated", reason: overReason }, unauthorizedFunderKey: { mode: "simulated", reason: unauthReason } };
console.log("rejections (simulated):", result.rejections);

// ONE real on-chain rejection: duplicate payout sent without pre-simulation. Costs gas.
{
  const before = await coordSats();
  const forged = createTachiSender({ rpcUrl: RPC_URL, privateKey: coordKey });
  try {
    await forged.callUnchecked(dep.settlement, encodeFunctionData({ abi: swarmSettlementAbi, functionName: "payout", args: [toBytes32(jobId), toBytes32(pay.receiptId), recipient, pay.amount] }));
    throw new Error("duplicate unexpectedly succeeded on-chain");
  } catch (e) {
    if (!(e instanceof SettlementError) || e.kind !== "reverted" || !e.txHash) throw e;
    const rc = await c.getEvmReceipt(e.txHash);
    assert(rc.status === 0, "on-chain duplicate receipt status 0");
    result.rejections.duplicateOnChain = { txHash: e.txHash, explorerUrl: sc.explorerTx(e.txHash), receiptStatus: 0, reason: e.message, gasUsed: rc.gas_used, coordinatorSatsSpent: before - (await coordSats()) };
    console.log("duplicate payout REVERTED ON-CHAIN:", sc.explorerTx(e.txHash), e.message);
  }
}
assert((await sc.balanceOf(recipient)) === 25n * E18, "recipient balance unchanged after rejected duplicate");

await step("finalizeJob", () => sc.finalizeJob(jobId));
const funderAfter = await sc.balanceOf(dep.funder);
assert(funderAfter === funderBefore - 25n * E18, `refund mismatch ${funderBefore} -> ${funderAfter}`);
console.log("refund verified: funder net spend = 25 tSWARM (75 refunded)");
const job = await sc.getJob(jobId);
assert(!job.open && job.spent === 25n * E18, "job closed with spent 25");

const sats = (k: string) => result.steps[k].coordinatorSatsSpent as number;
result.perJobCostSats = { openJob: sats("openJob"), payout: sats("payout"), finalizeJob: sats("finalizeJob"), formula: "open + N*payout + finalize" };
result.coordinatorSatsRemaining = await coordSats();
fs.writeFileSync(path.join(ROOT, "deployments/tachi-signet-smoke.json"), JSON.stringify(result, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2) + "\n");
console.log("SMOKE PASS", result.perJobCostSats, "coordinator sats remaining", result.coordinatorSatsRemaining);
