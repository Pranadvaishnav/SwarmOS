/**
 * Bounded re-approval of the demo funder's allowance to the settlement contract.
 * LOCAL OPERATOR USE ONLY (needs TACHI_DEMO_FUNDER_PRIVATE_KEY) - never run on Railway.
 *   npx tsx packages/tachi/scripts/approve.ts --amount 200      # whole tSWARM; sets (not adds) the allowance
 */
import fs from "node:fs";
import path from "node:path";
import { encodeFunctionData, decodeFunctionResult } from "viem";
import { createTachiSender, explorerTx, swarmTokenAbi } from "../src/index.js";
import { ROOT, RPC_URL, need } from "./lib.js";

const MAX_WHOLE = 1000; // hard bound: never unlimited
const raw = process.argv.find((a) => a.startsWith("--amount="))?.split("=")[1] ?? process.argv[process.argv.indexOf("--amount") + 1];
const whole = Number(raw);
if (!raw || !Number.isFinite(whole) || whole <= 0 || whole > MAX_WHOLE || !Number.isInteger(whole)) {
  console.error(`usage: approve.ts --amount <integer whole tSWARM, 1..${MAX_WHOLE}>`);
  process.exit(1);
}
const dep = JSON.parse(fs.readFileSync(path.join(ROOT, "deployments/tachi-signet.json"), "utf8")) as { token: `0x${string}`; settlement: `0x${string}` };
const funder = createTachiSender({ rpcUrl: RPC_URL, privateKey: need("TACHI_DEMO_FUNDER_PRIVATE_KEY") });
const allowance = async () => decodeFunctionResult({
  abi: swarmTokenAbi, functionName: "allowance",
  data: (await funder.read(dep.token, encodeFunctionData({ abi: swarmTokenAbi, functionName: "allowance", args: [funder.address, dep.settlement] }))) as `0x${string}`,
}) as bigint;

const amount = BigInt(whole) * 10n ** 18n;
console.log("allowance before (base units):", (await allowance()).toString());
const r = await funder.call(dep.token, encodeFunctionData({ abi: swarmTokenAbi, functionName: "approve", args: [dep.settlement, amount] }));
console.log("approve tx", explorerTx(r.hash));
console.log("allowance after  (base units):", (await allowance()).toString());
