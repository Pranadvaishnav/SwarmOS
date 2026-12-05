/**
 * Tachi settlement orchestration. Off-chain coordinator decides WHAT to pay
 * (accepted work × ENS price, recipient snapshot from ENS at acceptance);
 * the SwarmSettlement contract enforces per-job ceiling, unique receipts and
 * coordinator-only payouts. A payment is `confirmed` only after receipt status.
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { createSettlementClient, explorerTx, SettlementError, type SettlementClient, type TxResult } from '@swarmos/tachi';
import type { PaymentEvent } from '@swarmos/shared';
import { formatUnits } from './pricing';
import { safeErr } from './errors';
import type { Journal, JournalEntry } from './journal';

export interface Deployment {
  network: string; token: `0x${string}`; settlement: `0x${string}`; funder: `0x${string}`; coordinator: `0x${string}`;
}
/** Measured outcome of settleJob. Refund = on-chain budget minus on-chain spent, read after finalize (separate transfer from the payouts). */
export interface SettleOutcome { escrowTx?: string; paid: bigint; failedPayouts: number; unresolved: boolean; finalized: boolean; finalizeTx?: string; refundAmount?: string }
export interface Payee { workerId: string; ensName: string; recipient: `0x${string}`; pricePerGI: bigint; amount: bigint }

type Emit = (p: PaymentEvent) => void;

export class SettlementService {
  readonly client: SettlementClient | null;
  readonly deployment: Deployment | null;
  readonly disabledReason: string | null;
  private opened = new Map<string, Promise<TxResult>>();
  /** receiptIds of live settleJob payouts in progress; recovery must not touch them. */
  private inflight = new Set<string>();
  /** Called when recovery resolves a previously pending/unknown payout (orchestrator updates the UI). */
  onResolved?: (e: JournalEntry) => void;
  /** An 'unknown' (timed-out) payout is left alone this long before recovery may re-attempt it. */
  unknownGraceMs = 120_000;
  private async receiptUsedSafe(receiptId: string): Promise<boolean | null> {
    try { return await this.client!.receiptUsed(receiptId); } catch { return null; }
  }

  constructor(rootDir: string, private journal?: Journal, inject?: { client: SettlementClient; deployment?: Deployment }) {
    if (inject) { this.client = inject.client; this.deployment = inject.deployment ?? null; this.disabledReason = null; return; }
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

  private capacity: bigint | null = null;
  private reserved = 0n;
  /** Read min(funder allowance -> settlement, funder balance) from chain, less in-flight escrows. Null if unreadable. */
  async refreshCapacity(): Promise<bigint | null> {
    if (!this.client || !this.deployment) return null;
    try {
      const f = this.deployment.funder;
      const [al, bal] = await Promise.all([this.client.allowance(f, this.deployment.settlement), this.client.balanceOf(f)]);
      const min = al < bal ? al : bal;
      this.capacity = min > this.reserved ? min - this.reserved : 0n;
    } catch { /* keep last known value */ }
    return this.capacity;
  }
  get escrowCapacity() { return this.capacity; }
  /** Guard before escrow: returns an error message if the budget cannot be escrowed; otherwise reserves it. */
  private reserveLock: Promise<unknown> = Promise.resolve();
  /** Serialized: concurrent callers must each see the others' reservations (read-then-reserve is not atomic across the await). */
  reserveEscrow(budget: bigint): Promise<string | null> {
    const run = () => this.reserveEscrowNow(budget);
    const p = this.reserveLock.then(run, run);
    this.reserveLock = p.catch(() => undefined);
    return p;
  }
  private async reserveEscrowNow(budget: bigint): Promise<string | null> {
    if (!this.client) return null;
    const cap = await this.refreshCapacity();
    if (cap === null) return null; // unreadable: do not block; openJob will fail honestly if it must
    if (budget > cap) return `escrow allowance exhausted — operator must re-approve (available ${formatUnits(cap)} tSWARM, job needs ${formatUnits(budget)})`;
    this.reserved += budget; this.capacity = cap - budget;
    return null;
  }
  releaseEscrow(budget: bigint) { this.reserved = this.reserved > budget ? this.reserved - budget : 0n; void this.refreshCapacity(); }

  publicInfo() {
    return {
      enabled: this.enabled,
      network: 'tachi-signet',
      reason: this.disabledReason,
      escrowCapacity: this.capacity === null ? undefined : this.capacity.toString(),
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
  async settleJob(jobId: string, budget: bigint, payees: Payee[], emit: Emit, log: (kind: 'pay' | 'warn', text: string) => void): Promise<SettleOutcome> {
    const out: SettleOutcome = { paid: 0n, failedPayouts: 0, unresolved: false, finalized: false };
    if (!this.client) return out;
    let openErr: unknown = null;
    try {
      out.escrowTx = (await this.openJob(jobId, budget)).txHash; // confirmation is logged once, by the orchestrator that started the escrow
    } catch (e) { openErr = e; }

    let unresolved = false;
    for (const p of payees) {
      const ev: PaymentEvent = {
        paymentId: 'pay-' + randomBytes(6).toString('hex'), jobId, workerId: p.workerId, ensName: p.ensName,
        recipient: p.recipient, amount: p.amount.toString(), state: 'pending', network: 'tachi-signet',
      };
      if (openErr) {
        emit({ ...ev, state: 'failed', error: 'job escrow failed: ' + safeErr(openErr) }); out.failedPayouts++;
        continue;
      }
      const receiptId = `${jobId}:${p.workerId}`;
      const jr: JournalEntry = { jobId, receiptId, workerId: p.workerId, ensName: p.ensName, recipient: p.recipient, amount: p.amount.toString(), budget: budget.toString(), state: 'intent' };
      this.journal?.append(jr); // intent BEFORE sending, so a crash can be reconciled
      this.inflight.add(receiptId);
      emit(ev);
      log('pay', `paying ${formatUnits(p.amount)} tSWARM to ${p.ensName} → ${p.recipient.slice(0, 10)}…`);
      try {
        const r = await this.client.payout({ jobId, receiptId: `${jobId}:${p.workerId}`, recipient: p.recipient, amount: p.amount });
        this.journal?.append({ ...jr, state: 'confirmed', txHash: r.txHash });
        emit({ ...ev, state: 'confirmed', txHash: r.txHash, explorerUrl: r.explorerUrl }); out.paid += p.amount;
        log('pay', `payout to ${p.ensName} confirmed (receipt verified)`);
      } catch (e) {
        const err = e as SettlementError;
        if (err.kind === 'timeout') {
          // The tx may still mine. Never report failed: check the contract's receiptUsed; otherwise leave it unknown/pending.
          const used = await this.receiptUsedSafe(receiptId);
          if (used === true) {
            this.journal?.append({ ...jr, state: 'confirmed', txHash: err.txHash, note: 'confirmed via receiptUsed after confirmation timeout' });
            emit({ ...ev, state: 'confirmed', txHash: err.txHash, explorerUrl: err.txHash ? explorerTx(err.txHash) : undefined }); out.paid += p.amount;
            log('pay', `payout to ${p.ensName} confirmed on-chain (receiptUsed) after a confirmation timeout`);
          } else {
            unresolved = true; out.unresolved = true;
            this.journal?.append({ ...jr, state: 'unknown', txHash: err.txHash, note: 'confirmation timeout; outcome unknown' });
            emit({ ...ev, state: 'pending', txHash: err.txHash, error: 'confirmation timed out; outcome unknown, reconciling against the on-chain receipt' });
            log('warn', `payout to ${p.ensName}: confirmation timed out; outcome unknown, will reconcile via receiptUsed`);
          }
        } else {
          this.journal?.append({ ...jr, state: 'failed', txHash: err.txHash, note: safeErr(err, 200) });
          emit({ ...ev, state: 'failed', error: `${err.kind ?? 'error'}: ${safeErr(err)}`, txHash: err.txHash }); out.failedPayouts++;
          log('warn', `payout to ${p.ensName} failed: ${safeErr(err)}`);
        }
      } finally { this.inflight.delete(receiptId); }
    }
    if (!openErr && unresolved) log('warn', 'job left open: a payout is unresolved; finalize happens after reconciliation');
    else if (!openErr) {
      try {
        const f = await this.client.finalizeJob(jobId);
        out.finalized = true; out.finalizeTx = f.txHash;
        log('pay', `job finalized on Tachi; unused budget refunded (${f.txHash.slice(0, 10)}…)`);
        try { const j = await this.client.getJob(jobId); out.refundAmount = (j.budget - j.spent).toString(); } catch { /* refund amount unread: leave it absent */ }
      } catch (e) { log('warn', `finalize failed: ${safeErr(e)}`); }
    }
    return out;
  }

  /**
   * Reconcile journaled intents/unknowns with no final outcome (startup + periodic).
   * Order: (1) on-chain `receiptUsed` is authoritative for "already paid" (works after finalize, unlike simulation);
   * (2) job missing / finalized without this receipt => truly unpaid => failed; (3) simulate, then re-attempt the
   * payout (idempotent: unique receiptId). Unknown (timed-out) payouts get a grace period before any re-attempt.
   * LIMITS: if the receipt-used read fails we leave the entry unresolved rather than guess.
   */
  async recoverJournal(log: (kind: 'pay' | 'warn', text: string) => void = () => {}): Promise<{ confirmed: number; failed: number; retried: number }> {
    const res = { confirmed: 0, failed: 0, retried: 0 };
    if (!this.client || !this.journal) return res;
    const jobs = new Set<string>();
    for (const e of this.journal.pending()) {
      if (this.inflight.has(e.receiptId)) continue; // a live settle owns this receipt
      const settle = (state: JournalEntry['state'], extra: Partial<JournalEntry>) => {
        const n = { ...e, state, ...extra }; this.journal!.append(n);
        if (state === 'confirmed' || state === 'failed') this.onResolved?.(n);
      };
      try {
        const used = await this.client.receiptUsed(e.receiptId);
        if (used) {
          settle('confirmed', { note: 'recovered: receiptUsed on-chain (tx hash may be unknown)' }); res.confirmed++;
          log('pay', `recovered ${e.receiptId}: already paid on-chain`); jobs.add(e.jobId); continue;
        }
        if (e.state === 'unknown' && Date.now() - (e.ts ?? 0) < this.unknownGraceMs) continue; // tx may still mine
        const job = await this.client.getJob(e.jobId);
        if (!job.exists) { settle('failed', { note: 'job not on chain' }); res.failed++; continue; }
        if (!job.open) { settle('failed', { note: 'job finalized without this receipt (not paid)' }); res.failed++; continue; }
        const reason = await this.client.simulatePayout({ jobId: e.jobId, receiptId: e.receiptId, recipient: e.recipient as `0x${string}`, amount: BigInt(e.amount) });
        if (reason !== null) { settle('failed', { note: `recovery: ${reason}`.slice(0, 200) }); res.failed++; log('warn', `recovery of ${e.receiptId} not payable: ${safeErr(reason)}`); continue; }
        try {
          const r = await this.client.payout({ jobId: e.jobId, receiptId: e.receiptId, recipient: e.recipient as `0x${string}`, amount: BigInt(e.amount) });
          settle('confirmed', { txHash: r.txHash, note: 'recovered: payout re-attempted' }); res.retried++; res.confirmed++;
          log('pay', `recovered ${e.receiptId}: payout sent (${r.txHash.slice(0, 10)}…)`); jobs.add(e.jobId);
        } catch (pe) {
          if ((pe as SettlementError).kind === 'timeout') { this.journal.append({ ...e, state: 'unknown', note: 'recovery payout timed out; outcome unknown' }); log('warn', `recovery payout for ${e.receiptId} timed out; will reconcile`); }
          else throw pe;
        }
      } catch (err) { log('warn', `recovery of ${e.receiptId} errored (left unresolved): ${safeErr(err)}`); }
    }
    for (const j of jobs) {
      if ([...this.inflight].some((r) => r.startsWith(j + ':')) || this.journal.pending().some((x) => x.jobId === j)) continue; // not done with this job yet
      try { await this.client.finalizeJob(j); } catch { /* already finalized or not open */ }
    }
    return res;
  }
}
