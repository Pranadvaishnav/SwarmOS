import { describe, it, expect, beforeAll } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createEVM } from "@ethereumjs/evm";
import { Common, Mainnet } from "@ethereumjs/common";
import { createAddressFromString, hexToBytes, bytesToHex, type Address } from "@ethereumjs/util";
import { encodeFunctionData, decodeFunctionResult, keccak256, toHex, type Abi } from "viem";
import { compile } from "../scripts/compile.js";
import { ROOT } from "../scripts/lib.js";
import { revertReason } from "../src/sender.js";

const load = (n: string) => JSON.parse(fs.readFileSync(path.join(ROOT, "contracts/out", `${n}.json`), "utf8")) as { abi: Abi; bytecode: `0x${string}` };
const id = (s: string) => keccak256(toHex(s));
const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as `0x${string}`;
const [OWNER, COORD, FUNDER, WORKER, STRANGER] = [addr(0xa1), addr(0xa2), addr(0xa3), addr(0xa4), addr(0xa5)];
const ZERO = addr(0);
const E18 = 10n ** 18n;

let evm: Awaited<ReturnType<typeof createEVM>>;
let token: `0x${string}`, settle: `0x${string}`;
let tokenC: ReturnType<typeof load>, settleC: ReturnType<typeof load>;
let nonces = new Map<string, bigint>();

async function run(from: `0x${string}`, to: `0x${string}` | undefined, data: `0x${string}`) {
  const r = await evm.runCall({ caller: createAddressFromString(from), to: to ? createAddressFromString(to) : undefined, data: hexToBytes(data), gasLimit: 1_000_000n });
  return r;
}
async function tx(from: `0x${string}`, to: `0x${string}`, abi: Abi, fn: string, args: unknown[]) {
  const r = await run(from, to, encodeFunctionData({ abi, functionName: fn, args }));
  const err = r.execResult.exceptionError;
  const ret = bytesToHex(r.execResult.returnValue);
  expect(r.execResult.executionGasUsed).toBeLessThan(1_000_000n);
  return { ok: !err, reason: err ? revertReason({ return_data: ret }) : "", ret, gas: r.execResult.executionGasUsed };
}
const S = (fn: string, args: unknown[], from = COORD) => tx(from, settle, settleC.abi, fn, args);
const bal = async (a: `0x${string}`) => {
  const r = await tx(OWNER, token, tokenC.abi, "balanceOf", [a]);
  return decodeFunctionResult({ abi: tokenC.abi, functionName: "balanceOf", data: r.ret as `0x${string}` }) as bigint;
};
const job = async (j: string) => {
  const r = await S("getJob", [id(j)]);
  return decodeFunctionResult({ abi: settleC.abi, functionName: "getJob", data: r.ret as `0x${string}` }) as readonly [string, bigint, bigint, boolean, boolean];
};

beforeAll(async () => {
  compile(true);
  tokenC = load("SwarmToken");
  settleC = load("SwarmSettlement");
  evm = await createEVM({ common: new Common({ chain: Mainnet, hardfork: "cancun" }) });
  for (const a of [OWNER, COORD, FUNDER, STRANGER]) {
    const acct = (await evm.stateManager.getAccount(createAddressFromString(a))) ?? undefined;
    void acct;
  }
  // deploy token as OWNER
  const dep = async (from: `0x${string}`, code: `0x${string}`) => {
    const n = nonces.get(from) ?? 0n; nonces.set(from, n + 1n);
    const r = await evm.runCall({ caller: createAddressFromString(from), data: hexToBytes(code), gasLimit: 5_000_000n, to: undefined });
    if (r.execResult.exceptionError) throw new Error("deploy failed " + r.execResult.exceptionError.error);
    return bytesToHex(r.createdAddress!.bytes) as `0x${string}`;
  };
  token = await dep(OWNER, tokenC.bytecode);
  const ctorArg = token.slice(2).padStart(64, "0");
  settle = await dep(OWNER, (settleC.bytecode + ctorArg) as `0x${string}`);
  expect((await tx(OWNER, settle, settleC.abi, "setCoordinator", [COORD])).ok).toBe(true);
  expect((await tx(OWNER, token, tokenC.abi, "mint", [FUNDER, 1000n * E18])).ok).toBe(true);
  expect((await tx(FUNDER, token, tokenC.abi, "approve", [settle, 1000n * E18])).ok).toBe(true);
});

describe("SwarmSettlement", () => {
  it("opens a job, pays within budget, rejects duplicate receipt, refunds on finalize", async () => {
    const J = "job-1";
    const open = await S("openJob", [id(J), FUNDER, 100n * E18]);
    expect(open.ok).toBe(true);
    expect(await bal(settle)).toBe(100n * E18);
    expect(await bal(FUNDER)).toBe(900n * E18);

    const pay = await S("payout", [id(J), id("r1"), WORKER, 30n * E18]);
    expect(pay.ok).toBe(true);
    expect(await bal(WORKER)).toBe(30n * E18);

    const dup = await S("payout", [id(J), id("r1"), WORKER, 1n * E18]);
    expect(dup.ok).toBe(false);
    expect(dup.reason).toBe("receipt used");

    const over = await S("payout", [id(J), id("r2"), WORKER, 71n * E18]);
    expect(over.ok).toBe(false);
    expect(over.reason).toBe("over budget");
    expect((await S("payout", [id(J), id("r2"), WORKER, 70n * E18])).ok).toBe(true); // exact budget ok
    expect((await job(J))[2]).toBe(100n * E18);

    const fin = await S("finalizeJob", [id(J)]);
    expect(fin.ok).toBe(true);
    expect(await bal(FUNDER)).toBe(900n * E18); // nothing left to refund
    expect(await bal(settle)).toBe(0n);
  });

  it("refunds the remainder on finalize and blocks payouts afterwards", async () => {
    const J = "job-2";
    await S("openJob", [id(J), FUNDER, 50n * E18]);
    await S("payout", [id(J), id("r10"), WORKER, 20n * E18]);
    const before = await bal(FUNDER);
    expect((await S("finalizeJob", [id(J)])).ok).toBe(true);
    expect(await bal(FUNDER)).toBe(before + 30n * E18);
    const after = await S("payout", [id(J), id("r11"), WORKER, 1n * E18]);
    expect(after.ok).toBe(false);
    expect(after.reason).toBe("job not open");
    expect((await S("finalizeJob", [id(J)])).reason).toBe("job not open");
    const j = await job(J);
    expect(j[3]).toBe(false);
  });

  it("rejects unauthorized callers", async () => {
    const J = "job-3";
    expect((await S("openJob", [id(J), FUNDER, 1n * E18], STRANGER)).reason).toBe("not coordinator");
    await S("openJob", [id(J), FUNDER, 10n * E18]);
    expect((await S("payout", [id(J), id("r20"), STRANGER, 1n * E18], STRANGER)).reason).toBe("not coordinator");
    expect((await S("finalizeJob", [id(J)], STRANGER)).reason).toBe("not coordinator");
    expect((await S("setCoordinator", [STRANGER], STRANGER)).reason).toBe("not owner");
    expect((await S("setCoordinator", [STRANGER], COORD)).reason).toBe("not owner");
  });

  it("rejects zero recipient, zero amount and duplicate job ids", async () => {
    const J = "job-4";
    await S("openJob", [id(J), FUNDER, 10n * E18]);
    expect((await S("payout", [id(J), id("r30"), ZERO, 1n * E18])).reason).toBe("zero recipient");
    expect((await S("payout", [id(J), id("r31"), WORKER, 0n])).reason).toBe("zero amount");
    expect((await S("openJob", [id(J), FUNDER, 10n * E18])).reason).toBe("job exists");
    expect((await S("payout", [id("nope"), id("r32"), WORKER, 1n])).reason).toBe("job not open");
  });

  it("fails openJob when the funder has not approved enough", async () => {
    const r = await S("openJob", [id("job-5"), STRANGER, 1n * E18]);
    expect(r.ok).toBe(false);
    expect((await job("job-5"))[4]).toBe(false); // state fully rolled back
  });

  it("keeps gas well under the 1M per-tx limit", async () => {
    const r = await S("openJob", [id("job-6"), FUNDER, 5n * E18]);
    expect(r.gas).toBeLessThan(150_000n);
  });
});
