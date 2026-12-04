/**
 * Identity service: ENS (Sepolia, ENSv2) is the authoritative source of a
 * worker's payout address, workloads and price. Socket presence only tells us
 * *who claims to be online*; eligibility comes from live resolution.
 */
import { randomBytes } from 'node:crypto';
import { safeErr } from './errors';
import { createEnsClient, failedIdentity, type EnsClient } from '@swarmos/ens';
import { WORKLOAD_MANDELBROT_V1, type ResolvedIdentity } from '@swarmos/shared';

export interface IssueOutcome { name: string; txHash: string | null; explorerUrl: string | null }

export class IdentityService {
  readonly client: EnsClient | null;
  readonly parent: string | null;
  readonly canIssue: boolean;
  readonly disabledReason: string | null;
  readonly defaultPrice: string;
  private queue: Promise<unknown> = Promise.resolve();

  constructor() {
    const rpcUrl = process.env.SEPOLIA_RPC_URL;
    const parent = process.env.ENS_PARENT_NAME || null;
    const key = process.env.SEPOLIA_DEPLOYER_PRIVATE_KEY as `0x${string}` | undefined;
    // Default worker price: 0.2 tSWARM per GI (1e9 pixel-iterations upper bound).
    this.defaultPrice = process.env.DEFAULT_WORKER_PRICE ?? (2n * 10n ** 17n).toString();
    let reason: string | null = null;
    if (process.env.ENS_DISABLED === '1') reason = 'disabled by ENS_DISABLED=1';
    else if (!rpcUrl) reason = 'SEPOLIA_RPC_URL not set';
    else if (!parent) reason = 'ENS_PARENT_NAME not set (parent name not registered yet)';
    this.disabledReason = reason;
    this.parent = reason ? null : parent;
    this.client = reason ? null : createEnsClient({ rpcUrl: rpcUrl!, privateKey: key, parentName: parent! });
    this.canIssue = !!(this.client && key);
  }

  get enabled() { return this.client !== null; }

  publicInfo(issuing: boolean) {
    return { enabled: this.enabled, network: 'sepolia' as const, parent: this.parent, issuing: issuing && this.canIssue, reason: this.disabledReason };
  }

  /** Live resolution. Never throws: failures come back as an ineligible identity with a reason. */
  async resolve(name: string, bypassCache = false): Promise<ResolvedIdentity> {
    if (!this.client) return failedIdentity(name, this.disabledReason ?? 'ENS disabled', 'sepolia', Date.now());
    try {
      return await this.client.resolveAgent(name, { requiredWorkload: WORKLOAD_MANDELBROT_V1, bypassCache });
    } catch (e) {
      return failedIdentity(name, 'resolution error: ' + safeErr(e), 'sepolia', Date.now());
    }
  }

  /**
   * Issue `<label>-<rand>.<parent>` with the worker's own payout address.
   * Serialized: one issuer wallet → one in-flight tx (nonce safety).
   */
  issue(label: string, payoutAddress: `0x${string}`): Promise<IssueOutcome> {
    if (!this.client || !this.canIssue) return Promise.reject(new Error(this.disabledReason ?? 'issuer key not configured'));
    const safe = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 16) || 'device';
    const sub = `${safe}-${randomBytes(2).toString('hex')}`;
    const run = async (): Promise<IssueOutcome> => {
      const r = await this.client!.issueWorkerName({
        label: sub,
        payoutAddress,
        records: {
          payoutAddress,
          workloads: [WORKLOAD_MANDELBROT_V1],
          price: this.defaultPrice,
          role: 'worker',
          context: 'SwarmOS compute worker: renders mandelbrot-v1 tiles in a browser Web Worker; paid in tSWARM test credit on Tachi Signet.',
        },
      });
      const last = r.txs[r.txs.length - 1];
      return { name: r.name, txHash: last?.hash ?? null, explorerUrl: last?.explorerUrl ?? null };
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => undefined);
    return p;
  }
}
