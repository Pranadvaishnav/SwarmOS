import { encodeFunctionData, decodeFunctionResult, keccak256, toHex } from "viem";
import { swarmSettlementAbi, swarmTokenAbi } from "./abi.js";
import { createTachiSender, explorerTx, SettlementError, type TxResult } from "./sender.js";

export { SettlementError, explorerTx, createTachiSender };
export type { TxResult, TachiSender } from "./sender.js";
export { verifyKeyProof } from "./proof.js";
export { swarmSettlementAbi, swarmTokenAbi } from "./abi.js";

export const toBytes32 = (s: string) => keccak256(toHex(s));

export interface SettlementClientOptions {
  rpcUrl: string;
  coordinatorKey: `0x${string}`;
  settlementAddress: `0x${string}`;
  tokenAddress: `0x${string}`;
}

export function createSettlementClient(opts: SettlementClientOptions) {
  for (const k of ["settlementAddress", "tokenAddress"] as const)
    if (!/^0x[0-9a-fA-F]{40}$/.test(opts[k])) throw new SettlementError("config", `invalid ${k}`);
  const sender = createTachiSender({ rpcUrl: opts.rpcUrl, privateKey: opts.coordinatorKey });

  async function write(data: `0x${string}`): Promise<TxResult> {
    const { hash, receipt } = await sender.call(opts.settlementAddress, data);
    return { txHash: hash, explorerUrl: explorerTx(hash), status: "confirmed", gasUsed: String(receipt.gas_used) };
  }

  return {
    network: "tachi-signet" as const,
    /** EVM address (msg.sender) of the coordinator key; must equal the contract's coordinator. */
    coordinatorAddress: sender.address,
    openJob: (jobId: string, funder: `0x${string}`, budget: bigint) =>
      write(encodeFunctionData({ abi: swarmSettlementAbi, functionName: "openJob", args: [toBytes32(jobId), funder, budget] })),
    payout: (p: { jobId: string; receiptId: string; recipient: `0x${string}`; amount: bigint }) =>
      write(encodeFunctionData({ abi: swarmSettlementAbi, functionName: "payout", args: [toBytes32(p.jobId), toBytes32(p.receiptId), p.recipient, p.amount] })),
    finalizeJob: (jobId: string) =>
      write(encodeFunctionData({ abi: swarmSettlementAbi, functionName: "finalizeJob", args: [toBytes32(jobId)] })),
    /** Simulate a payout (no tx). Returns revert reason or null if it would succeed. */
    simulatePayout: (p: { jobId: string; receiptId: string; recipient: `0x${string}`; amount: bigint }) =>
      sender.simulate(opts.settlementAddress, encodeFunctionData({ abi: swarmSettlementAbi, functionName: "payout", args: [toBytes32(p.jobId), toBytes32(p.receiptId), p.recipient, p.amount] })),
    async balanceOf(a: `0x${string}`): Promise<bigint> {
      const out = await sender.read(opts.tokenAddress, encodeFunctionData({ abi: swarmTokenAbi, functionName: "balanceOf", args: [a] }));
      return decodeFunctionResult({ abi: swarmTokenAbi, functionName: "balanceOf", data: out as `0x${string}` }) as bigint;
    },
    /** ERC-20 allowance(owner -> spender) in base units. */
    async allowance(owner: `0x${string}`, spender: `0x${string}`): Promise<bigint> {
      const out = await sender.read(opts.tokenAddress, encodeFunctionData({ abi: swarmTokenAbi, functionName: "allowance", args: [owner, spender] }));
      return decodeFunctionResult({ abi: swarmTokenAbi, functionName: "allowance", data: out as `0x${string}` }) as bigint;
    },
    /** On-chain `receiptUsed[receiptId]`: true iff a payout for this receipt already succeeded. */
    async receiptUsed(receiptId: string): Promise<boolean> {
      const out = await sender.read(opts.settlementAddress, encodeFunctionData({ abi: swarmSettlementAbi, functionName: "receiptUsed", args: [toBytes32(receiptId)] }));
      return decodeFunctionResult({ abi: swarmSettlementAbi, functionName: "receiptUsed", data: out as `0x${string}` }) as boolean;
    },
    async getJob(jobId: string) {
      const out = await sender.read(opts.settlementAddress, encodeFunctionData({ abi: swarmSettlementAbi, functionName: "getJob", args: [toBytes32(jobId)] }));
      const [funder, budget, spent, open, exists] = decodeFunctionResult({ abi: swarmSettlementAbi, functionName: "getJob", data: out as `0x${string}` });
      return { funder, budget, spent, open, exists };
    },
    explorerTx,
  };
}
export type SettlementClient = ReturnType<typeof createSettlementClient>;
