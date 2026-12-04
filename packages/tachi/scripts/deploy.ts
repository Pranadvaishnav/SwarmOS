import fs from "node:fs";
import path from "node:path";
import { encodeFunctionData, encodeDeployData, getAddress } from "viem";
import { createTachiSender, explorerTx, swarmSettlementAbi, swarmTokenAbi } from "../src/index.js";
import { ROOT, RPC_URL, need } from "./lib.js";
import { compile } from "./compile.js";

compile(true);
const out = (n: string) => JSON.parse(fs.readFileSync(path.join(ROOT, "contracts/out", `${n}.json`), "utf8")) as { bytecode: `0x${string}` };
const coord = createTachiSender({ rpcUrl: RPC_URL, privateKey: need("TACHI_COORDINATOR_PRIVATE_KEY") });
const funder = createTachiSender({ rpcUrl: RPC_URL, privateKey: need("TACHI_DEMO_FUNDER_PRIVATE_KEY") });
const txs: Record<string, { txHash: string; explorerUrl: string; gasUsed: number }> = {};
const rec = (k: string, hash: string, gas: number) => {
  txs[k] = { txHash: hash, explorerUrl: explorerTx(hash), gasUsed: gas };
  console.log(k, explorerTx(hash));
};

// Deployer/owner = coordinator wallet. msg.sender is the SDK-derived address (BIP-340 even-Y), not necessarily the viem address of the key.
const t = await coord.deploy(encodeDeployData({ abi: swarmTokenAbi, bytecode: out("SwarmToken").bytecode }));
const token = getAddress(t.receipt.contract_address!);
rec("deployToken", t.hash, t.receipt.gas_used);

const s = await coord.deploy(encodeDeployData({ abi: swarmSettlementAbi, bytecode: out("SwarmSettlement").bytecode, args: [token] }));
const settlement = getAddress(s.receipt.contract_address!);
rec("deploySettlement", s.hash, s.receipt.gas_used);

const c = await coord.call(settlement, encodeFunctionData({ abi: swarmSettlementAbi, functionName: "setCoordinator", args: [coord.address] }));
rec("setCoordinator", c.hash, c.receipt.gas_used);

const MINT = 1000n * 10n ** 18n;
const APPROVE = 200n * 10n ** 18n; // bounded allowance, never unlimited
const m = await coord.call(token, encodeFunctionData({ abi: swarmTokenAbi, functionName: "mint", args: [funder.address, MINT] }));
rec("mintToFunder", m.hash, m.receipt.gas_used);

const a = await funder.call(token, encodeFunctionData({ abi: swarmTokenAbi, functionName: "approve", args: [settlement, APPROVE] }));
rec("funderApprove", a.hash, a.receipt.gas_used);

const dep = { network: "tachi-signet", rpcUrl: RPC_URL, chainId: "0x54434849", token, settlement, owner: coord.address, coordinator: coord.address, funder: funder.address, minted: MINT.toString(), approved: APPROVE.toString(), deployedAt: new Date().toISOString(), txs };
fs.mkdirSync(path.join(ROOT, "deployments"), { recursive: true });
fs.writeFileSync(path.join(ROOT, "deployments/tachi-signet.json"), JSON.stringify(dep, null, 2) + "\n");
console.log("wrote deployments/tachi-signet.json", { token, settlement });
