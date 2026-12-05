/**
 * address -> ENS name index for names THIS issuer minted (append-only JSONL under DATA_DIR, the same volume as the journal).
 * Purpose: a device that lost its stored name but still holds its key (proven by the key-ownership proof) gets its existing
 * name back instead of a second mint. The index is only a hint: the name is re-resolved live and ENS payout must equal the
 * proven address before it is used.
 */
import fs from 'node:fs';
import path from 'node:path';

export class AddressIndex {
  private file: string; private map = new Map<string, string>();
  constructor(dir: string = process.env.DATA_DIR ?? './data') {
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, 'ens-index.jsonl');
    if (fs.existsSync(this.file)) for (const line of fs.readFileSync(this.file, 'utf8').split('\n')) {
      try { const e = JSON.parse(line) as { a?: string; n?: string }; if (e.a && e.n) this.map.set(e.a, e.n); } catch { /* skip torn line */ }
    }
  }
  get(address: string): string | undefined { return this.map.get(address.toLowerCase()); }
  /** Records the FIRST name for an address only: a later name never replaces it. */
  set(address: string, name: string) {
    const a = address.toLowerCase();
    if (this.map.has(a)) return;
    this.map.set(a, name);
    fs.appendFileSync(this.file, JSON.stringify({ a, n: name, ts: Date.now() }) + '\n');
  }
}
