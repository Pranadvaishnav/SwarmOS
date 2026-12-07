/**
 * @swarmos/ens — ENS (Sepolia, ENSv2) identity adapter. Server-side only.
 * ENS is the authoritative source of worker identity, workloads, price and payout address.
 */
import {
  createPublicClient, createWalletClient, encodeFunctionData, getAddress, http, isAddress, parseAbi, toHex,
  type Address, type Hex, type PublicClient, type WalletClient,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import { normalize, packetToBytes } from 'viem/ens';
import { SUPPORTED_WORKLOADS, type ResolvedIdentity } from '@swarmos/shared';
import { encodeResolverSetterScope } from '@ensdomains/ensjs/utils/v2';
import { KEYS, SEPOLIA, TACHI_COIN_TYPE } from './constants.js';
const UR = SEPOLIA.universalResolver as `0x${string}`; // pinned pre-redeploy UniversalResolverV2 (see constants.ts)
import { evaluateIdentity, failedIdentity } from './eligibility.js';

export * from './constants.js';
export { evaluateIdentity, failedIdentity, parseWorkloads } from './eligibility.js';

const NETWORK = 'sepolia';
const CACHE_TTL_MS = 30_000;
const READ_TIMEOUT_MS = 8_000;
const TX_TIMEOUT_MS = 120_000;

/** Subset of resolver setters on the ENSv2 PermissionedResolver (DNS-encoded name first arg). */
const resolverAbi = parseAbi([
  'function setAddress(bytes name, uint256 coinType, bytes addressBytes)',
  'function setText(bytes name, string key, string value)',
  'function multicall(bytes[] data) returns (bytes[])',
  'function grantSetterRoles(bytes setter, address account) returns (bool)',
]);

export interface AgentRecordsInput {
  /** Tachi payout address (ENSIP-11 coinType record). */
  payoutAddress?: Address;
  workloads?: string[];
  /** Integer string, token base units. */
  price?: string;
  /** ENSIP-26 agent-context. */
  context?: string;
  /** ENSIP-26 agent-endpoint[web]. */
  endpoint?: string;
  role?: 'worker' | 'orchestrator';
  /** Escape hatch: raw text records. Empty string removes a record. */
  texts?: Record<string, string>;
}

/** Pure: flatten typed input into text records + optional payout. */
export function toTextRecords(r: AgentRecordsInput): Record<string, string> {
  const t: Record<string, string> = { ...(r.texts ?? {}) };
  if (r.workloads) {
    for (const w of r.workloads) {
      if (!(SUPPORTED_WORKLOADS as readonly string[]).includes(w)) throw new Error(`unsupported workload "${w}"`);
    }
    t[KEYS.workloads] = r.workloads.join(',');
  }
  if (r.price !== undefined) {
    if (!/^\d+$/.test(r.price)) throw new Error('price must be an integer string');
    t[KEYS.price] = r.price;
  }
  if (r.context !== undefined) t[KEYS.agentContext] = r.context;
  if (r.endpoint !== undefined) t[KEYS.agentEndpointWeb] = r.endpoint;
  if (r.role !== undefined) t[KEYS.role] = r.role;
  return t;
}

export interface TxResult { hash: Hex; explorerUrl: string; }
export interface IssueResult { name: string; resolver: Address; txs: TxResult[]; }
export interface ResolveOptions { requiredWorkload: string; bypassCache?: boolean; timeoutMs?: number; }

export interface EnsClient {
  network: string;
  publicClient: PublicClient;
  walletClient?: WalletClient;
  parentName?: string;
  resolveAgent(name: string, opts: ResolveOptions): Promise<ResolvedIdentity>;
  issueWorkerName(args: { label: string; payoutAddress: Address; records?: AgentRecordsInput }): Promise<IssueResult>;
  updateRecords(name: string, records: AgentRecordsInput): Promise<IssueResult>;
  /** Consent change: writes ONLY the `swarmos.workloads` text record of an existing worker name (no payout, price, or other record). */
  updateWorkerRecords(name: string, workloads: string[]): Promise<IssueResult>;
  /** ENSv2 scoped permission: let `operator` edit ONE text key (never addr) on the parent's resolver. */
  grantTextOperator(operator: Address, key: string): Promise<TxResult>;
}

export function explorerTx(hash: string): string {
  return `https://sepolia.etherscan.io/tx/${hash}`;
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, rej) => { t = setTimeout(() => rej(new Error(`${what} timed out after ${ms}ms`)), ms); });
  return Promise.race([p, timeout]).finally(() => clearTimeout(t));
}

const dnsName = (name: string): Hex => toHex(packetToBytes(name));

/** Pure: encoded resolver calls for a name (exported for tests). */
export function buildRecordCalls(name: string, records: AgentRecordsInput): Hex[] {
  const dns = dnsName(name);
  const calls: Hex[] = [];
  for (const [key, value] of Object.entries(toTextRecords(records))) {
    calls.push(encodeFunctionData({ abi: resolverAbi, functionName: 'setText', args: [dns, key, value] }));
  }
  if (records.payoutAddress) {
    if (!isAddress(records.payoutAddress)) throw new Error('invalid payoutAddress');
    calls.push(encodeFunctionData({ abi: resolverAbi, functionName: 'setAddress', args: [dns, TACHI_COIN_TYPE, records.payoutAddress] }));
  }
  return calls;
}

export function createEnsClient(cfg: { rpcUrl: string; privateKey?: Hex; parentName?: string; /** test seam */ publicClient?: PublicClient }): EnsClient {
  const transport = http(cfg.rpcUrl, { timeout: READ_TIMEOUT_MS, retryCount: 1 });
  const publicClient = cfg.publicClient ?? (createPublicClient({ chain: sepolia, transport }) as PublicClient);
  const account = cfg.privateKey ? privateKeyToAccount(cfg.privateKey) : undefined;
  const walletClient = account ? createWalletClient({ account, chain: sepolia, transport }) : undefined;
  const cache = new Map<string, { at: number; value: ResolvedIdentity }>();
  const parentName = cfg.parentName ? normalize(cfg.parentName) : undefined;

  async function writeRecords(name: string, records: AgentRecordsInput): Promise<IssueResult> {
    if (!walletClient || !account) throw new Error('privateKey required for writes');
    const calls = buildRecordCalls(name, records);
    if (calls.length === 0) throw new Error('no records to write');
    // Look up the resolver at write time; never cache (ENSv2 readiness guidance).
    const resolver = await publicClient.getEnsResolver({ name: normalize(name), universalResolverAddress: UR });
    const hash = calls.length === 1
      ? await walletClient.sendTransaction({ account, chain: sepolia, to: resolver, data: calls[0]! })
      : await walletClient.writeContract({ account, chain: sepolia, address: resolver, abi: resolverAbi, functionName: 'multicall', args: [calls] });
    const rcpt = await publicClient.waitForTransactionReceipt({ hash, timeout: TX_TIMEOUT_MS });
    if (rcpt.status !== 'success') throw new Error(`record tx reverted: ${hash}`);
    for (const k of [...cache.keys()]) if (k.startsWith(name + '|')) cache.delete(k);
    return { name, resolver, txs: [{ hash, explorerUrl: explorerTx(hash) }] };
  }

  async function resolveAgent(rawName: string, opts: ResolveOptions): Promise<ResolvedIdentity> {
    const now = Date.now();
    let name: string;
    try { name = normalize(rawName.trim()); } catch (e) {
      return failedIdentity(rawName, `invalid ENS name (ENSIP-15): ${(e as Error).message}`, NETWORK, now);
    }
    const ck = `${name}|${opts.requiredWorkload}`;
    const hit = cache.get(ck);
    if (!opts.bypassCache && hit && now - hit.at < CACHE_TTL_MS) return hit.value;

    try {
      const work = (async () => {
        const resolver = await publicClient.getEnsResolver({ name, universalResolverAddress: UR }).catch(() => null);
        if (!resolver) return failedIdentity(name, 'name does not resolve (no resolver set)', NETWORK, Date.now());
        const keys = Object.values(KEYS);
        const [payout, ...texts] = await Promise.all([
          publicClient.getEnsAddress({ name, coinType: TACHI_COIN_TYPE, universalResolverAddress: UR }),
          ...keys.map((key) => publicClient.getEnsText({ name, key, universalResolverAddress: UR })),
        ]);
        const t: Record<string, string> = {};
        keys.forEach((k, i) => { if (texts[i]) t[k] = texts[i]!; });
        const payoutAddr = payout && isAddress(payout, { strict: false }) ? getAddress(payout) : payout ?? null;
        return evaluateIdentity(name, { payout: payoutAddr, texts: t }, opts.requiredWorkload, NETWORK, Date.now());
      })();
      const value = await withTimeout(work, opts.timeoutMs ?? READ_TIMEOUT_MS * 2, `ENS resolution of ${name}`);
      cache.set(ck, { at: Date.now(), value });
      return value;
    } catch (e) {
      // Resolver/RPC failure or timeout: typed, uncached, never throws.
      return failedIdentity(name, `resolver error: ${(e as Error).message.split('\n')[0]}`, NETWORK, Date.now());
    }
  }

  return {
    network: NETWORK, publicClient, walletClient, parentName,
    resolveAgent,
    updateRecords: (name, records) => writeRecords(normalize(name), records),
    async updateWorkerRecords(name, workloads) {
      if (!Array.isArray(workloads) || workloads.length === 0) throw new Error('at least one workload required');
      const records: AgentRecordsInput = { workloads: [...new Set(workloads)] };
      toTextRecords(records); // validate (supported ids) BEFORE anything else; only swarmos.workloads is ever written here
      return writeRecords(normalize(name), records);
    },
    async issueWorkerName({ label, payoutAddress, records }) {
      if (!parentName) throw new Error('parentName required to issue names');
      if (!/^[a-z0-9-]{3,32}$/.test(label)) throw new Error('label must match [a-z0-9-]{3,32}');
      const name = `${label}.${parentName}`;
      // Cheapest correct path: ONE multicall on the parent's PermissionedResolver (wildcard subname records,
      // https://docs.ens.domains/ensv2/subnames "Option 1"); no registry tx, no subregistry deploy.
      return writeRecords(name, { role: 'worker', ...records, payoutAddress });
    },
    async grantTextOperator(operator, key) {
      if (!walletClient || !account || !parentName) throw new Error('privateKey and parentName required');
      const resolver = await publicClient.getEnsResolver({ name: parentName, universalResolverAddress: UR });
      // setter scope encoding = setText calldata prefix as defined by ensjs encodeResolverSetterScope
      const setter = encodeResolverSetterScope({ kind: 'text', key });
      const hash = await walletClient.writeContract({ account, chain: sepolia, address: resolver, abi: resolverAbi, functionName: 'grantSetterRoles', args: [setter, operator] });
      const rcpt = await publicClient.waitForTransactionReceipt({ hash, timeout: TX_TIMEOUT_MS });
      if (rcpt.status !== 'success') throw new Error(`grant reverted: ${hash}`);
      return { hash, explorerUrl: explorerTx(hash) };
    },
  };
}
