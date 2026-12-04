import { useCallback, useEffect, useRef, useState } from 'react';
import type { MutableRefObject } from 'react';
import { EV } from '@swarmos/shared';
import type { AgentLogLine, InfraStatus, JobPlan, JobPublic, MandelbrotSpec, PaymentEvent, RoomState, TileResult, WorkerPublic } from '@swarmos/shared';
import { getSocket, store } from '../socket';

/** Imperative handle the canvas exposes so tile pixels never go through React state. */
export interface CanvasSink { plan(spec: MandelbrotSpec): void; tile(t: TileResult): void }

/** A travelling dot. Only created from real server events (worker:updated activeTasks rise, tile:accepted). */
export interface Pulse { id: number; workerId: string; dir: 'out' | 'in' }

export type Conn = 'connecting' | 'connected' | 'reconnecting' | 'error';

export function upsertPayment(ps: PaymentEvent[], p: PaymentEvent): PaymentEvent[] {
  const i = ps.findIndex((x) => x.paymentId === p.paymentId);
  if (i < 0) return [...ps, p];
  const n = ps.slice(); n[i] = p; return n;
}

export function useOwnerRoom(roomId: string, sink: MutableRefObject<CanvasSink | null>) {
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
  const workersRef = useRef<WorkerPublic[]>([]);
  const pulseId = useRef(0);

  const addPulse = useCallback((workerId: string, dir: Pulse['dir']) => {
    setPulses((ps) => [...ps.slice(-39), { id: ++pulseId.current, workerId, dir }]);
  }, []);
  const dropPulse = useCallback((id: number) => setPulses((ps) => ps.filter((p) => p.id !== id)), []);

  useEffect(() => {
    const s = getSocket();
    const setW = (ws: WorkerPublic[]) => { workersRef.current = ws; setWorkers(ws); };
    const apply = (st: RoomState) => {
      setW(st.workers); setJob(st.job); setLog(st.log); setOrchestrator(st.orchestrator); setInfra(st.infra ?? null);
      setPayments(st.payments ?? []);
      if (st.job?.plan) setPlan(st.job.plan);
    };
    const join = () => {
      const ownerToken = store.get('swarm:owner:' + roomId);
      s.emit(EV.roomJoin, { roomId, role: 'owner', ownerToken }, (r: { ok: boolean; state?: RoomState; error?: string }) => {
        if (r.ok && r.state) { setConn('connected'); setError(''); apply(r.state); }
        else { setConn('error'); setError(r.error ?? 'could not join'); }
      });
    };
    const onPlanned = (p: JobPlan) => { setPlan(p); sink.current?.plan(p.spec); };
    const onTile = (t: TileResult) => { sink.current?.tile(t); addPulse(t.workerId, 'in'); };
    const onWorker = (w: WorkerPublic) => {
      const prev = workersRef.current.find((x) => x.workerId === w.workerId);
      if (prev && w.activeTasks > prev.activeTasks) addPulse(w.workerId, 'out');
      setW(prev ? workersRef.current.map((x) => (x.workerId === w.workerId ? w : x)) : [...workersRef.current, w]);
    };
    const onLeft = ({ workerId }: { workerId: string }) => setW(workersRef.current.filter((x) => x.workerId !== workerId));
    const onLog = (l: AgentLogLine) => { setLog((ls) => [...ls.slice(-299), l]); setPing((n) => n + 1); };
    const onPay = (p: PaymentEvent) => setPayments((ps) => upsertPayment(ps, p));
    const onDisc = () => setConn((c) => (c === 'error' ? c : 'reconnecting'));

    s.on('connect', join); s.on('disconnect', onDisc); s.on('connect_error', onDisc);
    s.on(EV.roomState, apply);
    s.on(EV.jobPlanned, onPlanned); s.on(EV.tileAccepted, onTile);
    s.on(EV.workerJoined, onWorker); s.on(EV.workerUpdated, onWorker); s.on(EV.workerLeft, onLeft);
    s.on(EV.jobUpdated, setJob); s.on(EV.jobCompleted, setJob); s.on(EV.agentLog, onLog);
    s.on(EV.paymentPending, onPay); s.on(EV.paymentConfirmed, onPay); s.on(EV.paymentFailed, onPay);
    if (s.connected) join();
    return () => {
      s.off('connect', join); s.off('disconnect', onDisc); s.off('connect_error', onDisc);
      s.off(EV.roomState, apply);
      s.off(EV.jobPlanned, onPlanned); s.off(EV.tileAccepted, onTile);
      s.off(EV.workerJoined, onWorker); s.off(EV.workerUpdated, onWorker); s.off(EV.workerLeft, onLeft);
      s.off(EV.jobUpdated, setJob); s.off(EV.jobCompleted, setJob); s.off(EV.agentLog, onLog);
      s.off(EV.paymentPending, onPay); s.off(EV.paymentConfirmed, onPay); s.off(EV.paymentFailed, onPay);
    };
  }, [roomId, sink, addPulse]);

  return { infra, conn, error, orchestrator, workers, job, plan, log, payments, pulses, dropPulse, ping };
}
