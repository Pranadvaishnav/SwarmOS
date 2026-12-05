/** V3 engine: planner (workload choice + refusal), uploads, consent, per-workload eligibility, ENS consent update, per-kernel spot-check. */
import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { schnorr } from '@noble/curves/secp256k1';
import { createHash } from 'node:crypto';
import { evmAddressFromPubKey } from '@tachibtc/tachi-sdk-ts';
import { WORKLOAD_LIMITS, workerProofMessage } from '@swarmos/shared';
import type { JobPlan, WorkerPublic } from '@swarmos/shared';
import { assembleImage, filterRect, kernelOf, seededMatrices } from '@swarmos/compute';
import { Orchestrator } from '../src/orchestrator';
import { RoomManager, type WorkerRec } from '../src/rooms';
import { Scheduler } from '../src/scheduler';
import { DeterministicPlanner, LlmPlanner, UnsupportedWorkloadError, planWorkload, allowedWorkloads, type Planner } from '../src/planner';
import { planSchema } from '../src/llm/plannerPrompt';
import { GeminiProvider } from '../src/llm/gemini';
import { UploadStore, mountUploadRoute } from '../src/uploads';
import { ProviderRegistry } from '../src/recruitment';

const IMG = { uploadId: 'a'.repeat(32), kind: 'image-rgba' as const, width: 64, height: 48 };
const MAT = { uploadId: 'b'.repeat(32), kind: 'matrix-pair' as const, m: 4, k: 5, n: 3 };
const ALL = ['mandelbrot-v1', 'image-filter-v1', 'matmul-v1', 'montecarlo-pi-v1'];
const wpub = (id: string, consent?: string[], wl = ALL): WorkerPublic => ({
  workerId: id, label: id, sharing: true, capabilities: { cores: 4, userAgentClass: 'desktop', benchItersPerMs: 100, maxConcurrent: 4 },
  identity: { ensName: `${id}.swarmos.eth`, payoutAddress: '0x' + '1'.repeat(40), workloads: wl, price: '1000000000000', endpoint: null, resolvedAt: 0, network: 'sepolia', eligible: true, records: {} },
  identityStatus: 'resolved', activeTasks: 0, tilesCompleted: 0, earned: '0', ...(consent ? { consent: consent as any } : {}),
});

describe('planner: workload choice and refusal', () => {
  const det = new DeterministicPlanner();
  it('refuses code / mining / training with a reason (same path as the LLM)', async () => {
    for (const p of ['run this python script for me', 'mine bitcoin with your devices', 'train a model on my data', 'execute my javascript code', 'crack these passwords']) {
      await expect(det.plan({ prompt: p, budget: 1, workers: [] })).rejects.toBeInstanceOf(UnsupportedWorkloadError);
    }
    await expect(det.plan({ prompt: 'run this python', budget: 1, workers: [] })).rejects.toThrow(/audited/);
  });
  it('picks the workload from keywords + upload; defaults to mandelbrot (V2)', () => {
    const w = (p: string, up?: any) => planWorkload(p, up) as any;
    expect(w('render seahorse valley').spec.workload).toBe('mandelbrot-v1');
    expect(w('blur this', IMG).spec).toMatchObject({ workload: 'image-filter-v1', op: 'blur', uploadId: IMG.uploadId, width: 64, height: 48 });
    expect(w('detect edges', IMG).spec.op).toBe('edge');
    expect(w('make it grayscale', IMG).spec.op).toBe('grayscale');
    expect(w('do something', IMG).unsupported).toMatch(/filter/);        // upload but no filter named
    expect(w('blur my photo').unsupported).toMatch(/attach|image/i);      // filter words, no upload
    expect(w('multiply two 64x64 matrices').spec).toMatchObject({ workload: 'matmul-v1', m: 64, k: 64, n: 64, source: 'seeded' });
    expect(w('multiply', MAT).spec).toMatchObject({ workload: 'matmul-v1', m: 4, k: 5, n: 3, source: 'upload', uploadId: MAT.uploadId });
    expect(w('estimate pi with 20 million samples').spec).toMatchObject({ workload: 'montecarlo-pi-v1', samples: 20_000_000 });
    // a matrix upload cannot be turned into a fractal, an image upload cannot be a matmul
    expect(allowedWorkloads(MAT)).toEqual(['matmul-v1']); expect(allowedWorkloads(IMG)).toEqual(['image-filter-v1']);
  });
  it('only workers that consented AND advertise the workload are allocated', async () => {
    const p = await det.plan({ prompt: 'estimate pi', budget: 1, workers: [wpub('a', ['montecarlo-pi-v1']), wpub('b'), wpub('c', ['montecarlo-pi-v1'], ['mandelbrot-v1'])] });
    expect(p.allocations.map((a) => a.workerId)).toEqual(['a']);          // b: no consent field = legacy mandelbrot only; c: ENS lacks it
  });

  const reply = (obj: unknown) => async (_u: any, init?: any) => { (reply as any).last = init; return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] } }] }), { status: 200 }); };
  const mk = (f: any) => new LlmPlanner(new GeminiProvider('K', 'm', f));
  const w = [wpub('a', ['mandelbrot-v1', 'image-filter-v1'])];
  it('LLM {unsupported} is a refusal, never papered over by a fallback plan', async () => {
    await expect(mk(reply({ unsupported: 'cannot run arbitrary python' })).plan({ prompt: 'run my python', budget: 1, workers: w })).rejects.toThrow('cannot run arbitrary python');
  });
  it('LLM {unsupported} for a SUPPORTED request (e.g. "no eligible workers") is not a refusal: deterministic plan instead', async () => {
    const p = await mk(reply({ unsupported: 'No eligible workers available to process the image filter workload.' })).plan({ prompt: 'blur this image', budget: 1, workers: [], upload: IMG });
    expect(p.planner).toBe('deterministic'); expect(p.spec).toMatchObject({ workload: 'image-filter-v1', op: 'blur', uploadId: IMG.uploadId });
    expect(p.summary).toContain('LLM declined a supported request');
    await expect(mk(reply({ unsupported: 'mining is not supported' })).plan({ prompt: 'mine bitcoin for me', budget: 1, workers: w })).rejects.toBeInstanceOf(UnsupportedWorkloadError);
  });
  it('LLM image spec: upload id and dimensions are forced from the real upload; ops/limits validated', async () => {
    const p = await mk(reply({ spec: { workload: 'image-filter-v1', op: 'blur', blurRadius: 99, tileSize: 9999, uploadId: 'evil', width: 4000, height: 4000 }, strategy: 'balanced', allocations: [{ workerId: 'a', weight: 1, rationale: 'x' }], summary: 's' }))
      .plan({ prompt: 'blur it', budget: 1, workers: w, upload: IMG });
    expect(p.planner).toBe('llm'); expect(p.spec).toMatchObject({ workload: 'image-filter-v1', uploadId: IMG.uploadId, width: 64, height: 48, blurRadius: 4, tileSize: 256 });
    const bad = await mk(reply({ spec: { workload: 'image-filter-v1', op: 'rm -rf' }, strategy: 'balanced', allocations: [{ workerId: 'a', weight: 1, rationale: 'x' }], summary: 's' })).plan({ prompt: 'blur it', budget: 1, workers: w, upload: IMG });
    expect(bad.planner).toBe('deterministic');                            // bad op -> proposal rejected -> deterministic keyword plan
  });
  it('LLM cannot select a workload the upload excludes (image workload without an upload, python, mandelbrot with an image upload)', async () => {
    const mand = { workload: 'mandelbrot-v1', width: 64, height: 64, centerRe: 0, centerIm: 0, span: 3, maxIter: 50, palette: 'ice', tileSize: 64 };
    for (const [sp, up] of [[{ workload: 'image-filter-v1', op: 'blur' }, undefined], [{ workload: 'python-v1' }, undefined], [mand, IMG]] as const) {
      const p = await mk(reply({ spec: sp, strategy: 'balanced', allocations: [{ workerId: 'a', weight: 1, rationale: 'x' }], summary: 's' })).plan({ prompt: 'a blue fractal', budget: 1, workers: w, upload: up as any }).catch((e) => e);
      expect(p instanceof UnsupportedWorkloadError || p.planner === 'deterministic').toBe(true);
    }
  });
  it('per-call JSON schema offers only the allowed workloads; upload facts but no bytes/ids reach the LLM', async () => {
    const s = planSchema(['image-filter-v1']) as any; expect(s.properties.spec.properties.workload.enum).toEqual(['image-filter-v1']);
    const s3 = planSchema(allowedWorkloads()) as any; expect(s3.properties.spec.anyOf.map((x: any) => x.properties.workload.enum[0]).sort()).toEqual(['mandelbrot-v1', 'matmul-v1', 'montecarlo-pi-v1']);
    await mk(reply({ unsupported: 'x' })).plan({ prompt: 'blur', budget: 1, workers: w, upload: IMG }).catch(() => {});
    const body = (reply as any).last.body as string; expect(body).toContain('image-rgba'); expect(body).not.toContain(IMG.uploadId);
  });
});

describe('UploadStore + HTTP route', () => {
  const rgba = (w: number, h: number) => new Uint8Array(w * h * 4);
  it('validates kind/dimensions/bytes, caps 2 per room, expires, scopes by room', () => {
    let t = 1000; const st = new UploadStore(() => t, 5000);
    expect(st.put('r1', 'image-rgba', rgba(4, 4), { width: 4, height: 4 }).ok).toBe(true);
    expect(st.put('r1', 'image-rgba', rgba(4, 4), { width: 5, height: 4 })).toMatchObject({ ok: false, status: 400 });          // size mismatch
    expect(st.put('r1', 'image-rgba', rgba(1, 1), { width: 2000, height: 2000 })).toMatchObject({ ok: false });                 // too large dims
    const b = st.put('r1', 'image-rgba', rgba(2, 2), { width: 2, height: 2 }); expect(b.ok).toBe(true);
    expect(st.put('r1', 'image-rgba', rgba(2, 2), { width: 2, height: 2 })).toMatchObject({ ok: false, status: 429 });          // 3rd in the room
    expect(st.put('r2', 'image-rgba', rgba(2, 2), { width: 2, height: 2 }).ok).toBe(true);                                       // other room unaffected
    const id = (b as any).info.uploadId;
    expect(st.get('r1', id)).toBeTruthy(); expect(st.get('r2', id)).toBeUndefined();
    t += 5001; expect(st.get('r1', id)).toBeUndefined(); expect(st.count('r1')).toBe(0);
    const m = new Int16Array(4 * 5 + 5 * 3).fill(7); expect(st.put('r1', 'matrix-pair', new Uint8Array(m.buffer), { m: 4, k: 5, n: 3 }).ok).toBe(true);
    m[3] = 1001; expect(st.put('r1', 'matrix-pair', new Uint8Array(m.buffer), { m: 4, k: 5, n: 3 })).toMatchObject({ ok: false });
    expect(st.put('r1', 'matrix-pair', new Uint8Array(8), { m: 300, k: 1, n: 1 })).toMatchObject({ ok: false });
    expect(st.put('r1', 'zip' as any, rgba(1, 1), {})).toMatchObject({ ok: false });
  });
  it('POST /api/upload: owner token required, size cap, rate limit, never echoes content', async () => {
    const rooms = new RoomManager(); const room = rooms.create()!; const store = new UploadStore();
    const app = express(); mountUploadRoute(app, rooms, store);
    const srv = http.createServer(app); await new Promise<void>((r) => srv.listen(0, r)); const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    const post = (hdr: Record<string, string>, body: Uint8Array) => fetch(base + '/api/upload', { method: 'POST', headers: { 'content-type': 'application/octet-stream', ...hdr }, body: body as any });
    const ok = { 'x-room-id': room.id, 'x-owner-token': room.ownerToken, 'x-upload-kind': 'image-rgba', 'x-width': '2', 'x-height': '2' };
    try {
      expect((await post({ ...ok, 'x-owner-token': 'nope' }, rgba(2, 2))).status).toBe(401);
      expect((await post({ ...ok, 'x-room-id': 'nosuchroom' }, rgba(2, 2))).status).toBe(401);
      expect((await post({ 'x-room-id': room.id }, rgba(2, 2))).status).toBe(401);
      expect((await post({ ...ok, 'x-width': '3' }, rgba(2, 2))).status).toBe(400);
      expect((await post(ok, new Uint8Array(WORKLOAD_LIMITS.maxUploadBytes + 10))).status).toBe(413);
      const r = await post(ok, rgba(2, 2)); const j = await r.json() as any;
      expect(r.status).toBe(200); expect(j.upload).toMatchObject({ kind: 'image-rgba', bytes: 16, width: 2, height: 2 }); expect(JSON.stringify(j)).not.toContain('"bytes":[');
      expect(store.get(room.id, j.upload.uploadId)).toBeTruthy();
      let limited = 0; for (let i = 0; i < 12; i++) if ((await post(ok, rgba(2, 2))).status === 429) limited++;
      expect(limited).toBeGreaterThan(0);                                  // per-room / per-ip rate limit and the 2-per-room cap
    } finally { srv.close(); }
  });
});

const spec0 = { workload: 'mandelbrot-v1', width: 128, height: 128, centerRe: -0.5, centerIm: 0, span: 3, maxIter: 100, palette: 'ice', tileSize: 64 };
function harness(planner: Planner = new DeterministicPlanner(), identity?: any, opts: any = {}) {
  const emitted: { to: string; ev: string; args: any[] }[] = [];
  const io: any = { to: (t: string) => ({ emit: (ev: string, ...args: any[]) => emitted.push({ to: t, ev, args }) }) };
  const rooms = new RoomManager(); const room = rooms.create()!;
  const orch = new Orchestrator(io, rooms, planner, identity, undefined, { issueResolveRetryMs: 0, ...opts });
  const add = (id: string, consent?: string[], extra: Partial<WorkerPublic> = {}) => {
    const pub = { ...wpub(id, consent), ...extra, identity: identity ? wpub(id, consent).identity : null, identityStatus: identity ? 'resolved' : 'none' } as WorkerPublic;
    const w: WorkerRec = { pub, socketId: 's-' + id, sessionToken: id, lastSeen: 0 }; room.workers.set(id, w); return w;
  };
  const assigns = (id: string) => emitted.filter((e) => e.to === 's-' + id && e.ev === 'task:assigned').map((e) => e.args[0]);
  const upload = (kind: 'image-rgba' | 'matrix-pair', bytes: Uint8Array, dims: any) => { const r = orch.uploads.put(room.id, kind, bytes, dims); if (!r.ok) throw new Error(r.error); return r.info; };
  const imageBytes = (w: number, h: number) => { const d = new Uint8Array(w * h * 4); for (let i = 0; i < d.length; i++) d[i] = (i * 37 + (i >> 3)) & 255; return d; };
  const exec = (a: any) => kernelOf(a.spec).execute(a.spec, a.unit, a.input ? new Uint8Array(a.input) : null);
  return { emitted, rooms, room, orch, add, assigns, upload, imageBytes, exec };
}

describe('orchestrator: uploads, consent and workload dispatch', () => {
  it('job:create with an upload requires shareDataConsent: true, an existing upload of THIS room', async () => {
    const h = harness(); h.add('a', ['mandelbrot-v1', 'image-filter-v1']);
    const info = h.upload('image-rgba', h.imageBytes(64, 48), { width: 64, height: 48 });
    expect(await h.orch.createJob(h.room, 'blur', 1, true, { uploadId: info.uploadId })).toMatchObject({ ok: false, error: expect.stringContaining('consent') });
    expect(await h.orch.createJob(h.room, 'blur', 1, true, { uploadId: info.uploadId, shareDataConsent: false })).toMatchObject({ ok: false });
    expect(await h.orch.createJob(h.room, 'blur', 1, true, { uploadId: 'f'.repeat(32), shareDataConsent: true })).toMatchObject({ ok: false, error: expect.stringContaining('not found') });
    const other = h.rooms.create()!; const foreign = h.orch.uploads.put(other.id, 'image-rgba', h.imageBytes(8, 8), { width: 8, height: 8 }) as any;
    expect(await h.orch.createJob(h.room, 'blur', 1, true, { uploadId: foreign.info.uploadId, shareDataConsent: true })).toMatchObject({ ok: false });
    expect(h.room.job).toBeNull();
  });
  it('image job end to end: input+halo shipped, corrupted tile rejected, output identical to a full pass', async () => {
    const h = harness(); const w = h.add('a', ['mandelbrot-v1', 'image-filter-v1']); const wb = h.add('b', ['image-filter-v1'], { capabilities: { cores: 1, userAgentClass: 'desktop', benchItersPerMs: 1, maxConcurrent: 4 } });
    const bytes = h.imageBytes(70, 50); const info = h.upload('image-rgba', bytes, { width: 70, height: 50 });
    const r = await h.orch.createJob(h.room, 'gaussian blur radius 3', 1, false, { uploadId: info.uploadId, shareDataConsent: true });
    expect(r.ok).toBe(true); const job = h.room.job!;
    expect(job.pub.workload).toBe('image-filter-v1'); expect(job.pub.plan!.spec).toMatchObject({ op: 'blur', blurRadius: 3, uploadId: info.uploadId });
    const first = h.assigns('a')[0];
    expect(first.unit.kind).toBe('rect'); expect(first.inputRect).toBeTruthy(); expect(first.input.byteLength).toBe(first.inputRect.w * first.inputRect.h * 4);
    const bad = new Uint8Array(h.exec(first).slice(0)); for (let i = 0; i < bad.length; i += 4) bad[i] ^= 0x55;
    h.orch.handleCompletion(h.room, w, first.assignmentId, 1, bad.buffer);
    const retried = job.sched!.tasks.get(first.taskId)!; expect(retried.state).not.toBe('accepted'); expect(retried.workerId).not.toBe('a'); // reassigned to the other device immediately
    expect(h.emitted.some((e) => e.ev === 'task:rejected' && e.args[0].reason === 'spot_check_failed')).toBe(true);
    // worker a failed that tile, so it is retried by the other device (never re-sent to the same one)
    for (let i = 0; i < 20 && job.pub.state === 'running'; i++) for (const [wk, id] of [[w, 'a'], [wb, 'b']] as const) for (const a of h.assigns(id)) { const t = job.sched!.tasks.get(a.taskId)!; if (t.assignmentId === a.assignmentId && t.state === 'assigned') h.orch.handleCompletion(h.room, wk, a.assignmentId, 1, h.exec(a)); }
    expect(job.pub.state).toBe('completed'); expect(job.pub.acceptedTiles).toBe(job.pub.totalTiles);
    const tiles = [...job.tiles.values()].map((t) => ({ rect: t.unit as any, result: t.result }));
    const sp = job.pub.plan!.spec as any; const whole = { x: 0, y: 0, w: 70, h: 50 };
    expect(Buffer.from(assembleImage(sp, tiles).buffer).equals(Buffer.from(filterRect(sp, whole, whole, bytes)))).toBe(true);
  });
  it('a device that did not consent to image-filter-v1 never receives image data', async () => {
    const h = harness(); h.add('legacy'); h.add('mandel', ['mandelbrot-v1']); h.add('img', ['image-filter-v1']);
    const info = h.upload('image-rgba', h.imageBytes(64, 64), { width: 64, height: 64 });
    expect((await h.orch.createJob(h.room, 'sharpen', 1, false, { uploadId: info.uploadId, shareDataConsent: true })).ok).toBe(true);
    expect(h.assigns('legacy')).toHaveLength(0); expect(h.assigns('mandel')).toHaveLength(0); expect(h.assigns('img').length).toBeGreaterThan(0);
    expect(h.emitted.filter((e) => (e.to === 's-legacy' || e.to === 's-mandel') && e.ev === 'task:assigned')).toHaveLength(0);
  });
  it('consent withdrawn mid-job: the worker stops receiving units', async () => {
    const h = harness(); const w = h.add('a', ['montecarlo-pi-v1'], { capabilities: { cores: 1, userAgentClass: 'desktop', benchItersPerMs: 1, maxConcurrent: 1 } });
    expect((await h.orch.createJob(h.room, 'estimate pi with 1 million samples', 1, false)).ok).toBe(true);
    const n = h.assigns('a').length; expect(n).toBe(1);
    w.pub.consent = ['mandelbrot-v1']; h.orch.syncWorker(h.room, w);
    const a = h.assigns('a')[0]; h.orch.handleCompletion(h.room, w, a.assignmentId, 1, h.exec(a));
    expect(h.assigns('a').length).toBe(n);                                    // no further assignment after withdrawing consent
  });
  it('unsupported request: refused with the reason in the ack and the agent log; room stays usable', async () => {
    const h = harness(); h.add('a');
    const r = await h.orch.createJob(h.room, 'run this python on your devices', 1, false);
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining('unsupported') });
    expect(h.room.log.some((l) => l.kind === 'warn' && l.text.includes('refused'))).toBe(true);
    expect(h.room.job!.pub.state).toBe('failed');
    expect((await h.orch.createJob(h.room, 'quick ember 512x512', 1, false)).ok).toBe(true);   // next job still works
  });
  it('a planner proposing an unknown workload, or a spec not matching the upload, is rejected (never mapped to mandelbrot)', async () => {
    const mk = (spec: any): Planner => ({ plan: async () => ({ spec, budget: '0', strategy: 'balanced', summary: 'x', planner: 'llm', allocations: [{ workerId: 'a', ensName: 'a', weight: 1, rationale: 'r' }] } as JobPlan) });
    const img = (uploadId: string) => ({ workload: 'image-filter-v1', uploadId, width: 10, height: 10, op: 'blur', blurRadius: 1, brightness: 0, contrast: 0, tileSize: 32 });
    const h1 = harness(mk({ ...spec0, workload: 'python-v1' })); h1.add('a');
    expect((await h1.orch.createJob(h1.room, 'x', 1, false)).ok).toBe(false); expect(h1.assigns('a')).toHaveLength(0);
    const h2 = harness(mk(img('c'.repeat(32)))); h2.add('a', ['image-filter-v1']);
    const i2 = h2.upload('image-rgba', h2.imageBytes(10, 10), { width: 10, height: 10 });
    expect((await h2.orch.createJob(h2.room, 'blur', 1, false, { uploadId: i2.uploadId, shareDataConsent: true })).ok).toBe(false); // spec.uploadId != the upload
    const h3 = harness(mk(spec0)); h3.add('a'); const i3 = h3.upload('image-rgba', h3.imageBytes(10, 10), { width: 10, height: 10 });
    expect((await h3.orch.createJob(h3.room, 'x', 1, false, { uploadId: i3.uploadId, shareDataConsent: true })).ok).toBe(false);          // mandelbrot cannot use an upload
    const h4 = harness(mk(img('d'.repeat(32)))); h4.add('a', ['image-filter-v1']);
    expect((await h4.orch.createJob(h4.room, 'blur', 1, false)).ok).toBe(false);                                                            // image workload with no upload
  });
  it('matmul (seeded + uploaded) and pi jobs complete through the orchestrator', async () => {
    const h = harness(); const w = h.add('a', ['matmul-v1', 'montecarlo-pi-v1']);
    const drive = (job: any) => { for (let i = 0; i < 40 && job.pub.state === 'running'; i++) for (const a of h.assigns('a').filter((x) => x.jobId === job.pub.jobId)) { const t = job.sched.tasks.get(a.taskId); if (t.assignmentId === a.assignmentId && t.state === 'assigned') h.orch.handleCompletion(h.room, w, a.assignmentId, 1, h.exec(a)); } };
    expect((await h.orch.createJob(h.room, 'multiply two 40x40 matrices', 1, false)).ok).toBe(true); drive(h.room.job); expect(h.room.job!.pub.state).toBe('completed');
    const m = new Int16Array(4 * 5 + 5 * 3).map((_, i) => (i % 9) - 4); const info = h.upload('matrix-pair', new Uint8Array(m.buffer), { m: 4, k: 5, n: 3 });
    expect((await h.orch.createJob(h.room, 'multiply', 1, false, { uploadId: info.uploadId, shareDataConsent: true })).ok).toBe(true); drive(h.room.job);
    expect(h.room.job!.pub.state).toBe('completed'); expect((h.room.job!.pub.plan!.spec as any).source).toBe('upload');
    expect((await h.orch.createJob(h.room, 'estimate pi with 2 million samples', 1, false)).ok).toBe(true); drive(h.room.job); expect(h.room.job!.pub.state).toBe('completed');
  });
});

describe('scheduler: spot-check catches a corrupted result for every kernel', () => {
  const run = (spec: any, data: Uint8Array | null, corrupt: (b: ArrayBuffer) => ArrayBuffer) => {
    const k = kernelOf(spec); const s = new Scheduler(spec, k.partition(spec), () => 1000, 5000, 64, data);
    s.upsertWorker({ workerId: 'a', sharing: true, maxConcurrent: 1, bench: 100 }); s.upsertWorker({ workerId: 'b', sharing: true, maxConcurrent: 1, bench: 1 });
    const first = s.pump(); const a = first.find((x) => x.workerId === 'a')!; const a2 = first.find((x) => x.workerId === 'b')!; const { input } = k.prepareInput(spec, a.unit, data); const good = k.execute(spec, a.unit, input);
    const bad = s.complete(a.assignmentId, 'a', corrupt(good.slice(0)));
    const ok = s.complete(a2.assignmentId, 'b', k.execute(spec, a2.unit, k.prepareInput(spec, a2.unit, data).input));
    return { bad, ok };
  };
  it('image', () => {
    const spec = { workload: 'image-filter-v1', uploadId: 'a'.repeat(16), width: 80, height: 40, op: 'edge', blurRadius: 2, brightness: 0, contrast: 0, tileSize: 40 };
    const d = new Uint8Array(80 * 40 * 4).map((_, i) => (i * 13) & 255);
    const { bad, ok } = run(spec, d, (b) => { new Uint8Array(b).fill(9); return b; }); expect(bad).toMatchObject({ ok: false, reason: 'spot_check_failed' }); expect(ok.ok).toBe(true);
  });
  it('matmul', () => {
    const spec = { workload: 'matmul-v1', m: 8, k: 6, n: 5, source: 'seeded', seed: 3, rowsPerTask: 4 };
    const { bad, ok } = run(spec, seededMatrices(spec as any), (b) => { const c = new Int32Array(b); for (let i = 0; i < c.length; i += 2) c[i] += 1; return b; }); expect(bad).toMatchObject({ ok: false, reason: 'spot_check_failed' }); expect(ok.ok).toBe(true);
  });
  it('montecarlo-pi', () => {
    const spec = { workload: 'montecarlo-pi-v1', samples: 30_000, batchSamples: 10_000, seed: 5 };
    const { bad, ok } = run(spec, null, (b) => { new Uint32Array(b)[0] += 3; return b; }); expect(bad).toMatchObject({ ok: false, reason: 'spot_check_failed' }); expect(ok.ok).toBe(true);
  });
  it('wrong result length is rejected', () => {
    const spec = { workload: 'montecarlo-pi-v1', samples: 30_000, batchSamples: 10_000, seed: 5 };
    const s = new Scheduler(spec as any, kernelOf(spec).partition(spec as any), () => 1000, 5000, 4); s.upsertWorker({ workerId: 'a', sharing: true, maxConcurrent: 1, bench: 1 });
    expect(s.complete(s.pump()[0].assignmentId, 'a', new ArrayBuffer(8))).toMatchObject({ ok: false, reason: 'bad_length' });
  });
  it('an unknown workload cannot even build a scheduler', () => {
    expect(() => new Scheduler({ workload: 'python-v1' } as any, [])).toThrow(/unsupported/);
  });
});

describe('ENS: per-workload eligibility, discovery filter and consent update', () => {
  it('registry candidates filter by workload (consent AND live ENS)', () => {
    const reg = new ProviderRegistry(); reg.requireIdentity = true;
    const mkp = (id: string, consent: any, wl: string[]) => {
      const h = reg.hello('s-' + id) as any; const p = reg.get(h.providerId)!; p.available = true;
      p.rec.pub.capabilities.benchItersPerMs = 10; p.rec.pub.consent = consent; p.rec.provenAddress = '0x' + '1'.repeat(40);
      p.rec.pub.identity = wpub(id, consent, wl).identity; return p;
    };
    const a = mkp('a', ['image-filter-v1'], ['image-filter-v1']);
    mkp('b', ['image-filter-v1'], ['mandelbrot-v1']);        // consents but ENS does not advertise
    const c = mkp('c', undefined, ['mandelbrot-v1']);         // legacy client: mandelbrot only
    mkp('d', ['mandelbrot-v1'], ['mandelbrot-v1', 'image-filter-v1']); // ENS advertises more than the device consented to
    expect(reg.candidates(12, new Set(), ['image-filter-v1']).map((p) => p.providerId)).toEqual([a.providerId]);
    const mand = reg.candidates(12, new Set(), ['mandelbrot-v1']).map((p) => p.rec.pub.label);
    expect(mand).toHaveLength(2); expect(mand).toContain(c.rec.pub.label);
    expect(reg.candidates(12).map((p) => p.rec.pub.label)).toEqual(mand);   // default workload = mandelbrot (V2)
  });
  it('orchestrator.eligible is per workload', () => {
    const o = new Orchestrator({ to: () => ({ emit() {} }) } as any, new RoomManager(), new DeterministicPlanner(), { enabled: true } as any);
    expect(o.eligible(wpub('a', ['image-filter-v1']), undefined, 'image-filter-v1')).toBe(true);
    expect(o.eligible(wpub('a', ['image-filter-v1']), undefined, 'matmul-v1')).toBe(false);                    // not consented
    expect(o.eligible(wpub('a', ['matmul-v1'], ['mandelbrot-v1']), undefined, 'matmul-v1')).toBe(false);          // ENS record lacks it
    expect(o.eligible(wpub('a'), undefined, 'mandelbrot-v1')).toBe(true);                                         // legacy client = mandelbrot
    expect(o.eligible(wpub('a'), undefined, 'image-filter-v1')).toBe(false);
  });

  const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
  const mkKey = () => { const priv = schnorr.utils.randomPrivateKey(); const pub = hex(schnorr.getPublicKey(priv)); return { priv, pub, addr: evmAddressFromPubKey(pub).toLowerCase() as `0x${string}` }; };
  const proof = (room: string, nonce: string, k: ReturnType<typeof mkKey>) => ({ pubKey: k.pub, sig: hex(schnorr.sign(createHash('sha256').update(workerProofMessage(room, nonce, k.addr), 'utf8').digest(), k.priv)) });
  function ensSetup(k: ReturnType<typeof mkKey>, onChainWorkloads = ['mandelbrot-v1'], issueMax = 8) {
    const rec = { workloads: [...onChainWorkloads], payout: k.addr };
    const id = (n: string) => ({ ensName: n, payoutAddress: rec.payout, workloads: [...rec.workloads], price: '5', endpoint: null, resolvedAt: 0, network: 'sepolia', eligible: true, records: {} });
    const ids: any = {
      enabled: true, canIssue: true, parent: 'swarmos.eth', defaultPrice: '5',
      resolve: vi.fn(async (n: string) => id(n)), issue: vi.fn(),
      updateWorkloads: vi.fn(async (_n: string, wl: string[]) => { rec.workloads = [...wl]; return { txHash: '0xtx' }; }),
    };
    const h = harness(new DeterministicPlanner(), ids, { issueLimits: { perRoomMax: issueMax, globalMax: 99 } });
    const w = h.add('w'); w.nonce = 'n1'; w.identityEstablished = false; w.pub.identity = null; w.pub.identityStatus = 'none';
    return { ids, h, w, rec };
  }
  it('consent change on an EXISTING name updates only swarmos.workloads, after the key proof, never name/payout', async () => {
    const k = mkKey(); const { ids, h, w, rec } = ensSetup(k);
    await h.orch.registerIdentity(h.room, w, { ensName: 'dev.swarmos.eth', payoutAddress: k.addr, proof: proof(h.room.id, 'n1', k), workloads: ['mandelbrot-v1', 'image-filter-v1'] });
    expect(ids.issue).not.toHaveBeenCalled();
    expect(ids.updateWorkloads).toHaveBeenCalledTimes(1); expect(ids.updateWorkloads).toHaveBeenCalledWith('dev.swarmos.eth', ['mandelbrot-v1', 'image-filter-v1']);
    expect(ids.updateWorkloads.mock.calls[0]).toHaveLength(2);                // name + workloads, nothing else (no payout/price argument exists)
    expect(rec.payout).toBe(k.addr); expect(w.pub.identity!.workloads).toContain('image-filter-v1'); expect(w.pub.identity!.ensName).toBe('dev.swarmos.eth');
    await h.orch.registerIdentity(h.room, w, { workloads: ['mandelbrot-v1', 'image-filter-v1'] });                 // unchanged consent: no second write
    expect(ids.updateWorkloads).toHaveBeenCalledTimes(1);
    await h.orch.registerIdentity(h.room, w, { workloads: ['image-filter-v1'] });                                   // revoke mandelbrot: written to ENS too
    expect(ids.updateWorkloads).toHaveBeenCalledTimes(2); expect(ids.updateWorkloads).toHaveBeenLastCalledWith('dev.swarmos.eth', ['image-filter-v1']);
  });
  it('no key proof, or a proof of another key, never writes ENS', async () => {
    const k = mkKey(); const { ids, h, w } = ensSetup(k);
    await h.orch.registerIdentity(h.room, w, { ensName: 'dev.swarmos.eth', payoutAddress: k.addr, workloads: ['mandelbrot-v1', 'matmul-v1'] });   // no proof
    expect(ids.updateWorkloads).not.toHaveBeenCalled();
    const k2 = mkKey(); const e = ensSetup(k); const w2 = e.w;
    await e.h.orch.registerIdentity(e.h.room, w2, { ensName: 'dev.swarmos.eth', payoutAddress: k2.addr, proof: proof(e.h.room.id, 'n1', k2), workloads: ['mandelbrot-v1', 'matmul-v1'] }); // proven key != name's payout
    expect(e.ids.updateWorkloads).not.toHaveBeenCalled(); expect(w2.pub.identity!.eligible).toBe(false);
  });
  it('consent updates are gated by the IssueLimiter', async () => {
    const k = mkKey(); const { ids, h, w } = ensSetup(k, ['mandelbrot-v1'], 1);
    await h.orch.registerIdentity(h.room, w, { ensName: 'dev.swarmos.eth', payoutAddress: k.addr, proof: proof(h.room.id, 'n1', k), workloads: ['mandelbrot-v1', 'image-filter-v1'] });
    expect(ids.updateWorkloads).toHaveBeenCalledTimes(1);
    await h.orch.registerIdentity(h.room, w, { workloads: ['image-filter-v1'] });
    expect(ids.updateWorkloads).toHaveBeenCalledTimes(1);                     // limit of 1 reached: not written
    expect(h.room.log.some((l) => l.text.includes('limit reached'))).toBe(true);
  });
  it('a NEW name is issued with the consented workload list in swarmos.workloads', async () => {
    const k = mkKey(); const { ids, h, w } = ensSetup(k);
    ids.issue.mockImplementation(async () => ({ name: 'new-1.swarmos.eth', txHash: '0xi' }));
    await h.orch.registerIdentity(h.room, w, { payoutAddress: k.addr, proof: proof(h.room.id, 'n1', k), workloads: ['matmul-v1', 'montecarlo-pi-v1'] });
    expect(ids.issue).toHaveBeenCalledWith(expect.any(String), k.addr, ['matmul-v1', 'montecarlo-pi-v1']);
  });
});
