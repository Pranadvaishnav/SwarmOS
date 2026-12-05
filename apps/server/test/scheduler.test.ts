import { describe, it, expect } from 'vitest';
import type { MandelbrotSpec } from '@swarmos/shared';
import { partition, renderTile } from '@swarmos/compute';
import { Scheduler } from '../src/scheduler';
import { parsePrompt } from '../src/planner';

const spec: MandelbrotSpec = {
  workload: 'mandelbrot-v1', width: 128, height: 64, centerRe: -0.5, centerIm: 0,
  span: 3, maxIter: 100, palette: 'ember', tileSize: 64,
};
const W = (id: string, over = {}) => ({ workerId: id, sharing: true, maxConcurrent: 2, bench: 100, ...over });
const mk = (clock = { t: 1000 }) => ({ clock, s: new Scheduler(spec, partition(spec), () => clock.t, 5000, 24) });
const good = (r: { w: number; h: number; x: number; y: number }) => renderTile(spec, r).buffer as ArrayBuffer;

describe('scheduler', () => {
  it('assigns tiles to sharing workers within maxConcurrent', () => {
    const { s } = mk();
    s.upsertWorker(W('a', { maxConcurrent: 1 }));
    const a = s.pump();
    expect(a).toHaveLength(1);
    expect(a[0].workerId).toBe('a');
    expect(s.pump()).toHaveLength(0);
  });
  it('does not assign to non-sharing workers; dynamic join gets pending tiles', () => {
    const { s } = mk();
    s.upsertWorker(W('a', { sharing: false }));
    expect(s.pump()).toHaveLength(0);
    s.upsertWorker(W('b'));
    const a = s.pump();
    expect(a.map((x) => x.workerId)).toEqual(['b', 'b']);
  });
  it('accepts a correct result and rejects duplicate completion', () => {
    const { s } = mk();
    s.upsertWorker(W('a'));
    const [as] = s.pump();
    const ok = s.complete(as.assignmentId, 'a', good(as.rect!));
    expect(ok.ok).toBe(true);
    const dup = s.complete(as.assignmentId, 'a', good(as.rect!));
    expect(dup).toMatchObject({ ok: false, reason: 'duplicate' });
    expect(s.count('accepted')).toBe(1);
  });
  it('rejects unknown assignment and wrong worker', () => {
    const { s } = mk();
    s.upsertWorker(W('a')); s.upsertWorker(W('b'));
    const [as] = s.pump();
    expect(s.complete('nope', 'a', good(as.rect!))).toMatchObject({ ok: false, reason: 'unknown_assignment' });
    const other = as.workerId === 'a' ? 'b' : 'a';
    expect(s.complete(as.assignmentId, other, good(as.rect!))).toMatchObject({ ok: false, reason: 'wrong_worker' });
    expect(s.complete(as.assignmentId, as.workerId, good(as.rect!)).ok).toBe(true);
  });
  it('stale assignment after timeout is rejected and tile is requeued', () => {
    const { s, clock } = mk();
    s.upsertWorker(W('a', { maxConcurrent: 1 }));
    const [as] = s.pump();
    clock.t += 6000;
    const rev = s.tick();
    expect(rev).toHaveLength(1);
    expect(rev[0].reason).toBe('timeout');
    expect(s.complete(as.assignmentId, 'a', good(as.rect!))).toMatchObject({ ok: false, reason: 'stale' });
    const again = s.pump();
    expect(again[0].taskId).toBe(as.taskId);
    expect(again[0].assignmentId).not.toBe(as.assignmentId);
  });
  it('worker disconnect returns tasks to pending for others', () => {
    const { s } = mk();
    s.upsertWorker(W('a'));
    s.pump();
    const rev = s.removeWorker('a');
    expect(rev).toHaveLength(2);
    expect(s.count('pending')).toBe(2);
    s.upsertWorker(W('b'));
    expect(s.pump().every((x) => x.workerId === 'b')).toBe(true);
  });
  it('stop sharing revokes assigned tasks', () => {
    const { s } = mk();
    s.upsertWorker(W('a'));
    s.pump();
    const rev = s.upsertWorker(W('a', { sharing: false }));
    expect(rev.map((r) => r.reason)).toEqual(['stopped_sharing', 'stopped_sharing']);
  });
  it('rejects bad buffer length', () => {
    const { s } = mk();
    s.upsertWorker(W('a'));
    const [as] = s.pump();
    expect(s.complete(as.assignmentId, 'a', new ArrayBuffer(10))).toMatchObject({ ok: false, reason: 'bad_length' });
    expect(s.tasks.get(as.taskId)!.state).toBe('pending');
  });
  it('forged buffer fails spot-check', () => {
    const { s } = mk();
    s.upsertWorker(W('a'));
    const [as] = s.pump();
    const forged = new Uint16Array(as.rect!.w * as.rect!.h).fill(7);
    expect(s.complete(as.assignmentId, 'a', forged.buffer)).toMatchObject({ ok: false, reason: 'spot_check_failed' });
    // the forging worker is not given that tile again
    expect(s.pump().find((x) => x.taskId === as.taskId)).toBeUndefined();
  });
  it('completes the whole job', () => {
    const { s } = mk();
    s.upsertWorker(W('a'));
    for (const a of s.pump()) expect(s.complete(a.assignmentId, 'a', good(a.rect!)).ok).toBe(true);
    expect(s.done).toBe(true);
  });
});

describe('planner parsing', () => {
  it('parses resolution, preset, palette, iterations and clamps', () => {
    const { spec: p } = parsePrompt('render 4k seahorse valley in blue with 99999 iterations');
    expect(p.width).toBe(3840);
    expect(p.centerRe).toBeCloseTo(-0.743643887);
    expect(p.palette).toBe('ice');
    expect(p.maxIter).toBe(20000);
  });
});
