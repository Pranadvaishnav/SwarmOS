import { useCallback, useEffect, useRef, useState } from 'react';
import type { MutableRefObject } from 'react';
import { EV } from '@swarmos/shared';
import type { AgentLogLine, InfraStatus, JobPlan, JobPublic, MandelbrotSpec, PaymentEvent, ProviderPublic, RecruitmentSummary, RoomState, TileResult, UploadInfo, WorkerPublic } from '@swarmos/shared';
import { getSocket, store } from '../socket';
import { OutputAccumulator, decodeImageToRgba, type OutputState } from '../worker/output';
import { packMatrixPair } from '../worker/matrixCsv';

/** Imperative handle the canvas exposes so tile pixels never go through React state. */
export interface CanvasSink { plan(spec: MandelbrotSpec): void; tile(t: TileResult): void }

/** A travelling dot. Only created from real server events (worker:updated activeTasks rise, tile:accepted). */
export interface Pulse { id: number; workerId: string; dir: 'out' | 'in' }

/** Transient caption for a real runtime event (join, identity resolved, replan). */
export interface Toast { id: number; kind: 'join' | 'identity' | 'replan' | 'leave'; text: string }

/** Who gained / lost / changed share between two plans. Derived only from the server's job.plan. */
export interface ReplanDiff {
  id: number; at: number; kind: 'recruited' | 'replanned'; planner: JobPlan['planner']; model?: string; strategy: JobPlan['strategy']; summary: string; reason?: string;
  gained: { name: string; weight: number }[]; lost: { name: string; weight: number }[]; changed: { name: string; from: number; to: number }[];
}

export function diffPlans(a: JobPlan, b: JobPlan): Omit<ReplanDiff, 'id' | 'at' | 'reason'> | null {
  const am = new Map(a.allocations.filter((x) => x.weight > 0).map((x) => [x.workerId, x]));
  const bm = new Map(b.allocations.filter((x) => x.weight > 0).map((x) => [x.workerId, x]));
  const gained: ReplanDiff['gained'] = [], lost: ReplanDiff['lost'] = [], changed: ReplanDiff['changed'] = [];
  for (const [id, x] of bm) { const o = am.get(id); if (!o) gained.push({ name: x.ensName, weight: x.weight }); else if (Math.abs(o.weight - x.weight) >= 0.02) changed.push({ name: x.ensName, from: o.weight, to: x.weight }); }
  for (const [id, x] of am) if (!bm.has(id)) lost.push({ name: x.ensName, weight: x.weight });
  if (!gained.length && !lost.length && !changed.length) return null;
  // Only newly added workers (or a first allocation) is a recruitment, not a reallocation among existing workers.
  // Devices added with none dropped is a recruitment, even though existing shares are re-normalised; only a reallocation
  // among existing workers or a dropped worker is a replan.
  const kind: ReplanDiff['kind'] = am.size === 0 || (gained.length > 0 && !lost.length) || (!lost.length && !changed.length) ? 'recruited' : 'replanned';
  return { kind, planner: b.planner, model: b.model, strategy: b.strategy, summary: b.summary, gained, lost, changed };
}

export type Conn = 'connecting' | 'connected' | 'reconnecting' | 'error';

export function upsertPayment(ps: PaymentEvent[], p: PaymentEvent): PaymentEvent[] {
  const i = ps.findIndex((x) => x.paymentId === p.paymentId);
  if (i < 0) return [...ps, p];
  const n = ps.slice(); n[i] = p; return n;
}

/** Fields the owner adds to job:create when an upload is attached. */
export interface JobExtra { uploadId?: string; shareDataConsent?: boolean }

async function postUpload(roomId: string, kind: 'image-rgba' | 'matrix-pair', body: Uint8Array, dims: Record<string, number>): Promise<UploadInfo> {
  const res = await fetch('/api/upload', {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream', 'x-room-id': roomId, 'x-owner-token': store.get('swarm:owner:' + roomId) ?? '', 'x-upload-kind': kind, ...Object.fromEntries(Object.entries(dims).map(([k, v]) => ['x-' + k, String(v)])) },
    body: body as unknown as BodyInit,
  });
  const j = (await res.json().catch(() => null)) as { ok: boolean; upload?: UploadInfo; error?: string } | null;
  if (!res.ok || !j?.ok || !j.upload) throw new Error(j?.error ?? `upload failed (${res.status})`);
  return j.upload;
}

/**
 * Owner room data layer. V3 additions:
 *  - uploadImage(file) / uploadMatrices(csvA, csvB): decode/parse in the browser, POST raw bytes (owner token), set `upload`.
 *  - createJob(prompt, budget, extra?) -> Promise<{ok, error?}> (extra defaults to the current upload + shareConsent).
 *  - shareConsent / setShareConsent: the owner's explicit "send my data to other devices" consent (required with an upload).
 *  - jobExtra: { uploadId, shareDataConsent } to spread into a job:create payload (empty without an upload).
 *  - output: OutputState | null — assembled result for image-filter / matmul / montecarlo-pi (Mandelbrot keeps CanvasSink).
 */
export function useOwnerRoom(roomId: string, sink: MutableRefObject<CanvasSink | null>) {
  const [upload, setUpload] = useState<UploadInfo | null>(null);
  const [uploadBusy, setUploadBusy] = useState(false);
  const [shareConsent, setShareConsent] = useState(false);
  const [output, setOutput] = useState<OutputState | null>(null);
  const acc = useRef<OutputAccumulator | null>(null);
  const flush = useRef<ReturnType<typeof setTimeout> | null>(null);
  const publishOutput = useCallback((now = false) => {
    const go = () => { flush.current = null; if (acc.current) setOutput(acc.current.snapshot()); };
    if (now) { if (flush.current) clearTimeout(flush.current); go(); } else if (!flush.current) flush.current = setTimeout(go, 150);
  }, []);
  const [conn, setConn] = useState<Conn>('connecting');
  const [error, setError] = useState('');
  const [orchestrator, setOrchestrator] = useState('swarmos-orchestrator');
  const [infra, setInfra] = useState<InfraStatus | null>(null);
  const [workers, setWorkers] = useState<WorkerPublic[]>([]);
  const [job, setJob] = useState<JobPublic | null>(null);
  const [plan, setPlan] = useState<JobPlan | null>(null);
  const [log, setLog] = useState<AgentLogLine[]>([]);
  const [payments, setPayments] = useState<PaymentEvent[]>([]);
  const [pulses, setPulses] = useState<Pulse[]>([]);
  const [ping, setPing] = useState(0);
  const [replan, setReplan] = useState<ReplanDiff | null>(null);
  const [recruitment, setRecruitment] = useState<RecruitmentSummary | null>(null);
  const [directory, setDirectory] = useState<{ count: number; providers: ProviderPublic[] } | null>(null);
  const [arrivals, setArrivals] = useState<Record<string, number>>({});
  const [planKey, setPlanKey] = useState(0);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const planRef = useRef<JobPlan | null>(null);
  const totalRef = useRef(0);
  const logRef = useRef<AgentLogLine[]>([]);
  const toastId = useRef(0);
  const workersRef = useRef<WorkerPublic[]>([]);
  const pulseId = useRef(0);

  const addPulse = useCallback((workerId: string, dir: Pulse['dir']) => {
    setPulses((ps) => [...ps.slice(-39), { id: ++pulseId.current, workerId, dir }]);
  }, []);
  const addToast = useCallback((kind: Toast['kind'], text: string) => {
    const id = ++toastId.current;
    setToasts((t) => [...t.slice(-3), { id, kind, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 6000);
  }, []);
  const dropPulse = useCallback((id: number) => setPulses((ps) => ps.filter((p) => p.id !== id)), []);

  useEffect(() => {
    const s = getSocket();
    const setW = (ws: WorkerPublic[]) => { workersRef.current = ws; setWorkers(ws); };
    const apply = (st: RoomState) => {
      totalRef.current = st.job?.totalTiles ?? 0;
      setW(st.workers); setJob(st.job); setLog(st.log); setOrchestrator(st.orchestrator); setInfra(st.infra ?? null);
      setPayments(st.payments ?? []);
      logRef.current = st.log;
      setRecruitment(st.job?.recruitment ?? null);
      if (st.job?.plan) { setPlan(st.job.plan); planRef.current = st.job.plan; }
    };
    const join = () => {
      const ownerToken = store.get('swarm:owner:' + roomId);
      s.emit(EV.roomJoin, { roomId, role: 'owner', ownerToken }, (r: { ok: boolean; state?: RoomState; error?: string }) => {
        if (r.ok && r.state) { setConn('connected'); setError(''); apply(r.state); }
        else { setConn('error'); setError(r.error ?? 'could not join'); }
      });
    };
    const onPlanned = (p: JobPlan) => {
      setPlan(p); planRef.current = p; setReplan(null); setPlanKey((k) => k + 1);
      if (p.spec.workload === 'mandelbrot-v1') { acc.current = null; setOutput(null); sink.current?.plan(p.spec); }
      else { acc.current = new OutputAccumulator(p.spec, 0); setOutput(null); }
    };
    // job:updated carries the whole job every time; only an allocation change is a replan.
    const onJobUpdated = (j: JobPublic) => {
      setJob(j); totalRef.current = j.totalTiles;
      if (j.recruitment) setRecruitment(j.recruitment);
      const prev = planRef.current, next = j.plan;
      if (!next) return;
      planRef.current = next;
      if (!prev || prev === next) return;
      const d = diffPlans(prev, next);
      if (!d) return;
      const reason = [...logRef.current].reverse().find((l) => l.kind === 'think' && l.text.startsWith('replanning'))?.text;
      setPlan(next); setPlanKey((k) => k + 1);
      setReplan({ ...d, id: Date.now(), at: Date.now(), reason });
      addToast('replan', d.kind === 'recruited' ? `Recruited ${d.gained.map((g) => g.name).join(', ')}` : 'Agent replanned: recruitment updated');
    };
    const onTile = (t: TileResult) => {
      addPulse(t.workerId, 'in');
      const spec = planRef.current?.spec;
      if (!spec || spec.workload === 'mandelbrot-v1') return sink.current?.tile(t);
      if (!acc.current || acc.current.total === 0) acc.current = new OutputAccumulator(spec, totalRef.current || 1);
      acc.current.add(t); publishOutput(acc.current.snapshot().complete);
    };
    const onJoined = (w: WorkerPublic) => { if (!workersRef.current.some((x) => x.workerId === w.workerId)) addToast('join', `${w.label} joined the swarm`); onWorker(w); };
    const onWorker = (w: WorkerPublic) => {
      const prev = workersRef.current.find((x) => x.workerId === w.workerId);
      if (prev && prev.identityStatus !== 'resolved' && w.identityStatus === 'resolved' && w.identity?.ensName) {
        addToast('identity', w.identity.eligible ? `${w.identity.ensName} resolved from ENS` : `${w.identity.ensName} ineligible: ${w.identity.reason ?? 'see identity'}`);
      }
      if (prev && w.activeTasks > prev.activeTasks) addPulse(w.workerId, 'out');
      // The agent "arrives" at a device only when the server actually assigned it a tile (activeTasks 0 -> n).
      if (w.activeTasks > 0 && (prev?.activeTasks ?? 0) === 0) setArrivals((a) => ({ ...a, [w.workerId]: (a[w.workerId] ?? 0) + 1 }));
      setW(prev ? workersRef.current.map((x) => (x.workerId === w.workerId ? w : x)) : [...workersRef.current, w]);
    };
    const onLeft = ({ workerId }: { workerId: string }) => { const g = workersRef.current.find((x) => x.workerId === workerId); if (g) addToast('leave', `${g.identity?.ensName ?? g.label} left`); setW(workersRef.current.filter((x) => x.workerId !== workerId)); };
    const onLog = (l: AgentLogLine) => { logRef.current = [...logRef.current.slice(-299), l]; setLog((ls) => [...ls.slice(-299), l]); setPing((n) => n + 1); };
    const onPay = (p: PaymentEvent) => setPayments((ps) => upsertPayment(ps, p));
    const onRecruit = (r: RecruitmentSummary) => setRecruitment(r);
    const onDir = (d: { count: number; providers: ProviderPublic[] }) => setDirectory(d);
    const onDisc = () => setConn((c) => (c === 'error' ? c : 'reconnecting'));

    s.on('connect', join); s.on('disconnect', onDisc); s.on('connect_error', onDisc);
    s.on(EV.roomState, apply); s.on(EV.recruitStatus, onRecruit); s.on(EV.providersDirectory, onDir);
    s.on(EV.jobPlanned, onPlanned); s.on(EV.tileAccepted, onTile);
    s.on(EV.workerJoined, onJoined); s.on(EV.workerUpdated, onWorker); s.on(EV.workerLeft, onLeft);
    s.on(EV.jobUpdated, onJobUpdated); s.on(EV.jobCompleted, setJob); s.on(EV.agentLog, onLog);
    s.on(EV.paymentPending, onPay); s.on(EV.paymentConfirmed, onPay); s.on(EV.paymentFailed, onPay);
    if (s.connected) join();
    return () => {
      s.off('connect', join); s.off('disconnect', onDisc); s.off('connect_error', onDisc);
      s.off(EV.roomState, apply); s.off(EV.recruitStatus, onRecruit); s.off(EV.providersDirectory, onDir);
      s.off(EV.jobPlanned, onPlanned); s.off(EV.tileAccepted, onTile);
      s.off(EV.workerJoined, onJoined); s.off(EV.workerUpdated, onWorker); s.off(EV.workerLeft, onLeft);
      s.off(EV.jobUpdated, onJobUpdated); s.off(EV.jobCompleted, setJob); s.off(EV.agentLog, onLog);
      s.off(EV.paymentPending, onPay); s.off(EV.paymentConfirmed, onPay); s.off(EV.paymentFailed, onPay);
    };
  }, [roomId, sink, addPulse, addToast]);

  const uploadImage = useCallback(async (file: Blob) => {
    setUploadBusy(true);
    try {
      const img = await decodeImageToRgba(file);
      const info = await postUpload(roomId, 'image-rgba', new Uint8Array(img.rgba.buffer), { width: img.width, height: img.height });
      setUpload(info); return info;
    } finally { setUploadBusy(false); }
  }, [roomId]);
  const uploadMatrices = useCallback(async (csvA: string, csvB: string) => {
    setUploadBusy(true);
    try {
      const p = packMatrixPair(csvA, csvB);
      const info = await postUpload(roomId, 'matrix-pair', p.body, { m: p.m, k: p.k, n: p.n });
      setUpload(info); return info;
    } finally { setUploadBusy(false); }
  }, [roomId]);
  const clearUpload = useCallback(() => { setUpload(null); setShareConsent(false); }, []);
  const jobExtra: JobExtra = upload ? { uploadId: upload.uploadId, shareDataConsent: shareConsent } : {};
  const createJob = useCallback((prompt: string, budget: number, extra: JobExtra = jobExtra) => new Promise<{ ok: boolean; error?: string }>((resolve) => {
    getSocket().emit(EV.jobCreate, { prompt, budget, recruit: true, ...extra }, (r: { ok: boolean; error?: string }) => resolve(r ?? { ok: false, error: 'no response' }));
  }), [jobExtra.uploadId, jobExtra.shareDataConsent]); // eslint-disable-line react-hooks/exhaustive-deps

  return { upload, uploadBusy, uploadImage, uploadMatrices, clearUpload, shareConsent, setShareConsent, jobExtra, createJob, output, infra, conn, error, orchestrator, workers, job, plan, log, payments, pulses, dropPulse, ping, arrivals, recruitment, directory, replan, planKey, toasts };
}
