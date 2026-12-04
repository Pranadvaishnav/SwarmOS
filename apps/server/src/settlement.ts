/**
 * Tachi settlement orchestration. Off-chain coordinator decides WHAT to pay
 * (accepted work × ENS price, recipient snapshot from ENS at acceptance);
 * the SwarmSettlement contract enforces per-job ceiling, unique receipts and
 * coordinator-only payouts. A payment is `confirmed` only after receipt status.
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { createSettlementClient, SettlementError, type SettlementClient, type TxResult } from '@swarmos/tachi';
import type { PaymentEvent } from '@swarmos/shared';
import { formatUnits } from './pricing';

export interface Deployment {
  network: string; token: `0x${string}`; settlement: `0x${string}`; funder: `0x${string}`; coordinator: `0x${string}`;
}
export interface Payee { workerId: string; ensName: string; recipient: `0x${string}`; pricePerGI: bigint; amount: bigint }

type Emit = (p: PaymentEvent) => void;

export class SettlementService {
  readonly client: SettlementClient | null;
  readonly deployment: Deployment | null;
  readonly disabledReason: string | null;
  private opened = new Map<string, Promise<TxResult>>();

  constructor(rootDir: string) {
    const depPath = path.join(rootDir, 'deployments/tachi-signet.json');
    const key = process.env.TACHI_COORDINATOR_PRIVATE_KEY as `0x${string}` | undefined;
    let dep: Deployment | null = null;
    let reason: string | null = null;
    if (process.env.SETTLEMENT_DISABLED === '1') reason = 'disabled by SETTLEMENT_DISABLED=1';
    else if (!fs.existsSync(depPath)) reason = 'no deployments/tachi-signet.json (contracts not deployed)';
    else if (!key) reason = 'TACHI_COORDINATOR_PRIVATE_KEY not set';
    else dep = JSON.parse(fs.readFileSync(depPath, 'utf8')) as Deployment;
    this.deployment = dep;
    this.disabledReason = reason;
    this.client = dep && key
      ? createSettlementClient({ rpcUrl: process.env.TACHI_RPC_URL ?? 'https://rpc-signet.tachibtc.com', coordinatorKey: key, settlementAddress: dep.settlement, tokenAddress: dep.token })
      : null;
  }

  get enabled() { return this.client !== null; }

  publicInfo() {
    return {
      enabled: this.enabled,
      network: 'tachi-signet',
      reason: this.disabledReason,
      settlement: this.deployment?.settlement ?? null,
      token: this.deployment?.token ?? null,
    };
  }

  /** Lock the job budget in the settlement contract (pulled from the demo funder). Non-blocking for compute. */
  openJob(jobId: string, budget: bigint): Promise<TxResult> {
    if (!this.client || !this.deployment) return Promise.reject(new SettlementError('config', this.disabledReason ?? 'disabled'));
    let p = this.opened.get(jobId);
    if (!p) {
      p = this.client.openJob(jobId, this.deployment.funder, budget);
      p.catch(() => this.opened.delete(jobId)); // allow a retry on failure
      this.opened.set(jobId, p);
    }
    return p;
  }

  /**
   * Pay every payee once for this job, then finalize (refund remainder).
   * receiptId = jobId:workerId — contract rejects any second payout for it.
   */
  async settleJob(jobId: string, budget: bigint, payees: Payee[], emit: Emit, log: (kind: 'pay' | 'warn', text: string) => void): Promise<void> {
    if (!this.client) return;
    let openErr: unknown = null;
    try {
      const o = await this.openJob(jobId, budget);
      log('pay', `budget escrow confirmed on Tachi (${o.txHash.slice(0, 10)}…)`);
    } catch (e) { openErr = e; }

    for (const p of payees) {
      const ev: PaymentEvent = {
        paymentId: 'pay-' + randomBytes(6).toString('hex'), jobId, workerId: p.workerId, ensName: p.ensName,
        recipient: p.recipient, amount: p.amount.toString(), state: 'pending', network: 'tachi-signet',
      };
      if (openErr) {
        emit({ ...ev, state: 'failed', error: 'job escrow failed: ' + (openErr as Error).message });
        continue;
      }
      emit(ev);
      log('pay', `paying ${formatUnits(p.amount)} tSWARM to ${p.ensName} → ${p.recipient.slice(0, 10)}…`);
      try {
        const r = await this.client.payout({ jobId, receiptId: `${jobId}:${p.workerId}`, recipient: p.recipient, amount: p.amount });
        emit({ ...ev, state: 'confirmed', txHash: r.txHash, explorerUrl: r.explorerUrl });
        log('pay', `payout to ${p.ensName} confirmed (receipt verified)`);
      } catch (e) {
        const err = e as SettlementError;
        emit({ ...ev, state: 'failed', error: `${err.kind ?? 'error'}: ${err.message}`, txHash: err.txHash });
        log('warn', `payout to ${p.ensName} failed: ${err.message}`);
      }
    }
    if (!openErr) {
      try {
        const f = await this.client.finalizeJob(jobId);
        log('pay', `job finalized on Tachi; unused budget refunded (${f.txHash.slice(0, 10)}…)`);
      } catch (e) { log('warn', `finalize failed: ${(e as Error).message}`); }
    }
  }
}
