/** Public-playground job creation limits (in-memory; one process). Honest error strings are shown to the owner. */
export interface JobLimitOpts { perRoomMax?: number; perRoomWindowMs?: number; globalMax?: number; globalWindowMs?: number; now?: () => number }

export class JobLimiter {
  private room = new Map<string, number[]>();
  private global: number[] = [];
  private o: Required<JobLimitOpts>;
  constructor(o: JobLimitOpts = {}) {
    const env = (k: string, d: number) => { const v = Number(process.env[k]); return Number.isFinite(v) && v > 0 ? v : d; };
    this.o = {
      perRoomMax: o.perRoomMax ?? env('JOB_MAX_PER_ROOM', 5), perRoomWindowMs: o.perRoomWindowMs ?? 10 * 60_000,
      globalMax: o.globalMax ?? env('JOB_MAX_GLOBAL_PER_HOUR', 30), globalWindowMs: o.globalWindowMs ?? 60 * 60_000,
      now: o.now ?? Date.now,
    };
  }
  private prune(a: number[], win: number) { const t = this.o.now() - win; while (a.length && a[0] <= t) a.shift(); }
  /** Returns an error message if the room/global limit is hit, else null. Does not record. */
  check(roomId: string): string | null {
    const r = this.room.get(roomId) ?? []; this.prune(r, this.o.perRoomWindowMs); this.prune(this.global, this.o.globalWindowMs);
    if (r.length >= this.o.perRoomMax) return `rate limit: at most ${this.o.perRoomMax} jobs per ${this.o.perRoomWindowMs / 60_000} minutes per room (public demo); try again later`;
    if (this.global.length >= this.o.globalMax) return `rate limit: this public demo is capped at ${this.o.globalMax} jobs per hour across all rooms; try again later`;
    return null;
  }
  record(roomId: string) {
    const r = this.room.get(roomId) ?? []; r.push(this.o.now()); this.room.set(roomId, r); this.global.push(this.o.now());
  }
}
