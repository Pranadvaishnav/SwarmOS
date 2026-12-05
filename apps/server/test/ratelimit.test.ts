import { describe, expect, it } from 'vitest';
import { PacketLimiter } from '../src/ratelimit';

describe('PacketLimiter', () => {
  it('a burst of per-unit task packets (64 units x 3) is never dropped', () => {
    const l = new PacketLimiter();
    for (let i = 0; i < 64 * 3; i++) expect(l.take(['task:accepted', 'task:progress', 'task:completed'][i % 3])).toBe(true);
  });
  it('task traffic does not starve the general bucket, and general spam is still limited', () => {
    const l = new PacketLimiter();
    for (let i = 0; i < 500; i++) l.take('task:progress');
    expect(l.take('worker:heartbeat')).toBe(true);
    let dropped = 0; for (let i = 0; i < 300; i++) if (!l.take('worker:heartbeat')) dropped++;
    expect(dropped).toBeGreaterThan(100);
  });
  it('task bucket is finite', () => {
    const l = new PacketLimiter(); let ok = 0; for (let i = 0; i < 5000; i++) if (l.take('task:completed')) ok++;
    expect(ok).toBeLessThan(2000);
  });
});
