/**
 * Append-only JSONL settlement journal (minimal restart safety).
 * LIMITS: in-flight compute and tiles are NOT persisted - a restart loses running jobs. Only
 * accepted-but-unsettled payouts are recovered, and only if their intent was journaled before
 * the payout was sent. Idempotency comes from the contract's unique receiptId ("receipt used").
 */
import fs from 'node:fs';
import path from 'node:path';

export interface JournalEntry {
  jobId: string; receiptId: string; workerId: string; ensName: string; recipient: string;
  amount: string; budget: string; /** unknown = payout timed out; tx may still mine, reconciled via on-chain receiptUsed. */ state: 'intent' | 'unknown' | 'confirmed' | 'failed'; txHash?: string; note?: string; ts?: number;
}

export class Journal {
  private file: string;
  constructor(dir: string = process.env.DATA_DIR ?? './data') {
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, 'settlement-journal.jsonl');
  }
  append(e: JournalEntry) {
    fs.appendFileSync(this.file, JSON.stringify({ ...e, ts: Date.now() }) + '\n');
  }
  /** Latest entry per receiptId. */
  load(): Map<string, JournalEntry> {
    const out = new Map<string, JournalEntry>();
    if (!fs.existsSync(this.file)) return out;
    for (const line of fs.readFileSync(this.file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try { const e = JSON.parse(line) as JournalEntry; if (e.receiptId && e.state) out.set(e.receiptId, e); } catch { /* skip torn line */ }
    }
    return out;
  }
  pending(): JournalEntry[] { return [...this.load().values()].filter((e) => e.state === 'intent' || e.state === 'unknown'); }
}
