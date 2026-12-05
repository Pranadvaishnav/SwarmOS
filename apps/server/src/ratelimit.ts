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

/**
 * Per-socket packet limiter. A worker emits ~3 packets per unit (accepted, progress, completed); at tens of units/s that
 * exhausted the general bucket and the DROPPED completion (no ack) cost a 30 s assignment timeout (measured). Task
 * packets therefore have their own, larger bucket; they are bounded anyway by single-use assignments and payload size.
 */
const TASK_EVENTS = new Set(['task:accepted', 'task:progress', 'task:completed']);
export class PacketLimiter {
  private general = new TokenBucket(); private task = new TokenBucket(1500, 600);
  take(event: unknown): boolean { return (typeof event === 'string' && TASK_EVENTS.has(event) ? this.task : this.general).take(); }
}
