import { schnorr } from "@noble/curves/secp256k1";
import {
  TachiClient, buildCallTx, buildDeployTx, signEVMTx, evmTxHash, evmAddressFromPubKey,
  maxGasFeeSats, MAX_GAS_PER_EVM_CALL, type EVMReceipt,
} from "@tachibtc/tachi-sdk-ts";

export const EXPLORER_BASE = "https://signet.tachibtcscan.com";
export const explorerTx = (h: string) => `${EXPLORER_BASE}/tx/${h.replace(/^0x/, "")}`;

export type SettlementErrorKind = "rejected" | "reverted" | "timeout" | "config";
export class SettlementError extends Error {
  constructor(public kind: SettlementErrorKind, message: string, public txHash?: string) {
    super(message);
    this.name = "SettlementError";
  }
}

export interface TxResult {
  txHash: string;
  explorerUrl: string;
  status: "confirmed";
  blockNumber?: number;
  gasUsed?: string;
}

/** Decode a Solidity `Error(string)` revert payload when possible. */
export function revertReason(r: { return_data?: string; error?: string }): string {
  const d = r.return_data;
  if (d && d.startsWith("0x08c379a0") && d.length >= 138) {
    const len = parseInt(d.slice(2 + 8 + 64, 2 + 8 + 128), 16);
    const hex = d.slice(2 + 8 + 128, 2 + 8 + 128 + len * 2);
    return Buffer.from(hex, "hex").toString("utf8");
  }
  return r.error || d || "unknown revert";
}

export interface SenderOptions {
  rpcUrl: string;
  privateKey: `0x${string}`;
  receiptTimeoutMs?: number;
  pollMs?: number;
}

/**
 * Signs and sends EVM txs from one Tachi key. Writes are serialized through a queue
 * (one VTXO/nonce in flight); each resolves only after the receipt is fetched.
 */
export function createTachiSender(o: SenderOptions) {
  if (!/^0x[0-9a-fA-F]{64}$/.test(o.privateKey)) throw new SettlementError("config", "invalid private key");
  if (!o.rpcUrl) throw new SettlementError("config", "missing rpcUrl");
  const priv = Buffer.from(o.privateKey.slice(2), "hex");
  const pubKey = Buffer.from(schnorr.getPublicKey(priv)).toString("hex");
  const from = evmAddressFromPubKey(pubKey) as `0x${string}`;
  const client = new TachiClient({ baseUrl: o.rpcUrl });
  const timeoutMs = o.receiptTimeoutMs ?? 120_000;
  const pollMs = o.pollMs ?? 1500;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const signer = (h: Uint8Array) => schnorr.sign(h, priv);

  let queue: Promise<unknown> = Promise.resolve();
  const enqueue = <T>(fn: () => Promise<T>): Promise<T> => {
    const p = queue.then(fn, fn);
    queue = p.catch(() => undefined);
    return p;
  };

  async function pickVtxo(need: bigint): Promise<{ id: string; amount: number }> {
    const deadline = Date.now() + 30_000;
    for (;;) {
      const { vtxos } = await client.getAddressVtxos(pubKey);
      const ok = vtxos.filter((v) => !v.spent && !v.locked && BigInt(v.amount) >= need).sort((a, b) => b.amount - a.amount);
      if (ok[0]) return ok[0];
      if (Date.now() > deadline) throw new SettlementError("config", `no spendable VTXO >= ${need} sats for ${from}; fund the wallet`);
      await sleep(pollMs);
    }
  }

  async function waitReceipt(hash: string): Promise<EVMReceipt> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      try {
        return await client.getEvmReceipt(hash);
      } catch {
        if (Date.now() > deadline) throw new SettlementError("timeout", `no receipt for ${hash} within ${timeoutMs}ms`, hash);
        await sleep(pollMs);
      }
    }
  }

  async function send(kind: "deploy" | "call", to: string | undefined, data: string, gasHint?: bigint, skipSim = false) {
    return enqueue(async () => {
      let gasLimit = 0n;
      if (!skipSim) {
        const sim = await client.evmCall({ from, to, data, gas: Number(MAX_GAS_PER_EVM_CALL) });
        if (sim.status !== 1) throw new SettlementError("rejected", `simulation reverted: ${revertReason(sim)}`);
        gasLimit = (BigInt(sim.gas_used) * 13n) / 10n + 30_000n;
      }
      if (gasHint && gasHint > gasLimit) gasLimit = gasHint;
      if (gasLimit > MAX_GAS_PER_EVM_CALL) gasLimit = MAX_GAS_PER_EVM_CALL;
      const gasPrice = 1n;
      const need = maxGasFeeSats({ gasLimit, gasPrice });
      const vtxo = await pickVtxo(need);
      const nonce = await client.getEvmNonce(pubKey);
      const common = { inputs: [vtxo.id], pubKey, nonce, gasLimit, gasPrice };
      const tx = kind === "deploy" ? buildDeployTx({ ...common, initCode: data }) : buildCallTx({ ...common, to: to!, data });
      const signed = await signEVMTx(tx, signer);
      const hash = await evmTxHash(signed);
      const res = (await client.sendEvmTx(signed)) as any;
      const code = res?.result?.code ?? res?.result?.response?.code ?? res?.code ?? res?.response?.code ?? 0;
      if (code !== 0) throw new SettlementError("rejected", `broadcast rejected (code ${code}): ${res?.result?.log ?? res?.log ?? ""}`, hash);
      const receipt = await waitReceipt(hash);
      if (receipt.status !== 1) throw new SettlementError("reverted", `tx reverted: ${revertReason(receipt)}`, hash);
      return { hash, receipt };
    });
  }

  return {
    client, pubKey, address: from,
    deploy: (initCode: string) => send("deploy", undefined, initCode),
    call: (to: string, data: string) => send("call", to, data),
    /** TEST ONLY: send a call without pre-simulation so a revert lands on-chain (costs gas). */
    callUnchecked: (to: string, data: string, gas = 100_000n) => send("call", to, data, gas, true),
    /** Read-only call. Throws on revert. */
    async read(to: string, data: string): Promise<string> {
      const r = await client.evmCall({ from, to, data });
      if (r.status !== 1) throw new SettlementError("rejected", `read reverted: ${revertReason(r)}`);
      return r.return_data ?? "0x";
    },
    /** Simulate a write without sending; returns the revert reason or null if it would succeed. */
    async simulate(to: string, data: string): Promise<string | null> {
      const r = await client.evmCall({ from, to, data });
      return r.status === 1 ? null : revertReason(r);
    },
  };
}
export type TachiSender = ReturnType<typeof createTachiSender>;
