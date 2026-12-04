/** Token bucket: capacity tokens, refilled at `perSec`. */
export class TokenBucket {
  private tokens: number; private last = Date.now();
  constructor(private capacity = 120, private perSec = 60) { this.tokens = capacity; }
  take(): boolean {
    const now = Date.now();
    this.tokens = Math.min(this.capacity, this.tokens + ((now - this.last) / 1000) * this.perSec);
    this.last = now;
    if (this.tokens < 1) return false;
    this.tokens -= 1; return true;
  }
}
