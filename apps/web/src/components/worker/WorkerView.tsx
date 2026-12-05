import { useEffect, useRef, useState } from 'react';
import { EV } from '@swarmos/shared';
import type { JobPlan, JobPublic, PaymentEvent, RoomState, TaskAssigned, WorkerPublic } from '@swarmos/shared';
import { colorize } from '@swarmos/compute';
import { getSocket, store } from '../../socket';
import { PREFETCH_DECLARED, WorkerPool, runBenchmark } from '../../worker/pool';
import { checkAssignment, loadConsent } from '../../worker/task';
import { upsertPayment } from '../../lib/useOwnerRoom';
import { forgetEns, loadOrCreateWallet, loadStoredEns, signProof, storeEns } from '../../wallet';
import { useWakeLock } from '../../lib/useWakeLock';
import { ArrivalCard } from './ArrivalCard';
import type { Preview, Running } from './ArrivalCard';
import { ConsentCard } from './ConsentCard';
import { Earnings } from './Earnings';
import { IdentityCard } from './IdentityCard';
import { LeaveJobButton } from './LeaveJobButton';
import { WalletPanel } from './WalletPanel';
import { earnedTotal, myPayments } from '../../lib/myPayments';
import { MeStrip } from './MeStrip';
import { WorkloadConsent } from './WorkloadConsent';

const MAX_THUMBS = 8;

export interface WorkerSession { roomId: string; workerId: string; sessionToken: string; state: RoomState }

/** Room (QR) worker, or, with `session`, a provider the server already moved into the room after an accepted invitation. */
export function WorkerView({ roomId, session, bench: sessionBench, onStop }: { roomId: string; session?: WorkerSession; bench?: number | null; onStop?: () => void }) {
  const [status, setStatus] = useState<'connecting' | 'joined' | 'benchmarking' | 'reconnecting' | string>(session ? 'joined' : 'connecting');
  const [bench, setBench] = useState<number | null>(session ? sessionBench ?? null : null);
  const [sharing, setSharing] = useState(!!session);
  const [conc, setConc] = useState(Math.max(1, Math.min(2, (navigator.hardwareConcurrency || 2) - 1)));
  const [label, setLabel] = useState('');
  const [wake, setWake] = useState(true);
  const [jobs, setJobs] = useState<Record<string, Running>>({});
  const [recent, setRecent] = useState<Preview[]>([]);
  const [done, setDone] = useState(0);
  const [rejected, setRejected] = useState(0);
  const [me, setMe] = useState<WorkerPublic | null>(null);
  const [payments, setPayments] = useState<PaymentEvent[]>([]);
  const [orchestrator, setOrchestrator] = useState('');
  const [job, setJob] = useState<{ state: JobPublic['state']; plan: JobPlan | null } | null>(null);
  const pool = useRef(new WorkerPool());
  const sharingRef = useRef(!!session);
  const benchRef = useRef<number | null>(session ? sessionBench ?? null : null);
  const labelRef = useRef('');
  const myId = useRef(session?.workerId ?? '');
  const wallet = useRef<ReturnType<typeof loadOrCreateWallet> | null>(null);
  if (!wallet.current) wallet.current = loadOrCreateWallet();
  const wl = useWakeLock(sharing && wake);

  const caps = (b: number, c: number) => ({
    cores: Math.max(1, Math.min(64, navigator.hardwareConcurrency || 1)),
    userAgentClass: (/Mobi|Android|iPhone/i.test(navigator.userAgent) ? 'mobile' : 'desktop') as 'mobile' | 'desktop',
    benchItersPerMs: b, maxConcurrent: c, prefetch: PREFETCH_DECLARED,
  });
  const nonce = useRef<string | null>(null);
  const [claimed, setClaimed] = useState<string | null>(null);
  const register = (b: number, c: number, l: string) => {
    const addr = wallet.current!.address;
    const ensName = loadStoredEns(addr) ?? undefined;
    const proof = nonce.current ? signProof(roomId, nonce.current) ?? undefined : undefined; // old server: no nonce, no proof
    if (ensName) setClaimed(ensName);
    getSocket().emit(EV.workerRegister, { label: l, capabilities: caps(b, c), payoutAddress: addr, workloads: loadConsent(), ...(ensName ? { ensName } : {}), ...(proof ? { proof } : {}) });
  };
  // Remember the name issued/verified for THIS wallet so the next session re-claims it instead of minting.
  const meId = me?.identity;
  useEffect(() => {
    if (me?.identityStatus === 'resolved' && meId?.eligible && meId.ensName && meId.payoutAddress?.toLowerCase() === wallet.current!.address.toLowerCase()) storeEns(wallet.current!.address, meId.ensName);
  }, [me?.identityStatus, meId?.eligible, meId?.ensName, meId?.payoutAddress]);
  const forget = () => { forgetEns(wallet.current!.address); setClaimed(null); };

  useEffect(() => {
    const s = getSocket();
    const p = pool.current;
    const apply = (st: RoomState) => {
      setOrchestrator(st.orchestrator);
      setPayments((st.payments ?? []).filter((x) => x.workerId === myId.current));
      setJob(st.job ? { state: st.job.state, plan: st.job.plan } : null);
      const mine = st.workers.find((w) => w.workerId === myId.current); if (mine) setMe(mine);
    };
    const join = () => {
      s.emit(EV.roomJoin, { roomId, role: 'worker', sessionToken: store.get('swarm:session:' + roomId) ?? undefined },
        (r: { ok: boolean; workerId?: string; sessionToken?: string; nonce?: string; state?: RoomState; error?: string }) => {
          if (!r.ok) return setStatus('error: ' + r.error);
          if (r.sessionToken) store.set('swarm:session:' + roomId, r.sessionToken);
          myId.current = r.workerId ?? '';
          nonce.current = r.nonce ?? null;
          if (r.state) apply(r.state);
          setStatus(benchRef.current != null ? 'joined' : 'joined');
          // after reconnect the server resets sharing; keep UI honest
          if (sharingRef.current) { sharingRef.current = false; setSharing(false); p.terminateAll(); setJobs({}); if (session) onStop?.(); }
          if (benchRef.current != null) register(benchRef.current, p.max, labelRef.current || 'browser');
        });
    };
    const onDisc = () => setStatus('reconnecting');
    const onWorker = (w: WorkerPublic) => { if (w.workerId === myId.current) setMe(w); };
    const onPay = (x: PaymentEvent) => { if (x.workerId === myId.current) setPayments((ps) => upsertPayment(ps, x)); };
    const patch = (id: string, f: (j: Running) => Running) => setJobs((r) => (r[id] ? { ...r, [id]: f(r[id]) } : r));
    const onAssigned = async (t: TaskAssigned) => {
      if (!sharingRef.current) return;
      // Registered kernels only, only workloads this device consented to, exact input length (the worker thread re-checks).
      const chk = checkAssignment(t, loadConsent());
      if (!chk.ok) return;
      s.emit(EV.taskAccepted, { assignmentId: t.assignmentId });
      setOrchestrator(t.ownerAgent);
      setJobs((r) => ({ ...r, [t.assignmentId]: { taskId: t.taskId, owner: t.ownerAgent, fraction: 0 } }));
      let lastSent = 0;
      try {
        const res = await p.run({ spec: chk.spec, unit: chk.unit, input: chk.input }, (f) => {
          patch(t.assignmentId, (j) => ({ ...j, fraction: f }));
          if (Date.now() - lastSent > 500) { lastSent = Date.now(); s.emit(EV.taskProgress, { assignmentId: t.assignmentId, fraction: f }); }
        }, t.assignmentId);
        s.emit(EV.taskCompleted, { assignmentId: t.assignmentId, computeMs: res.computeMs }, res.buffer);
        setDone((n) => n + 1);
        if (chk.unit.kind === 'rect') {
          const { w, h } = chk.unit;
          const px = chk.spec.workload === 'mandelbrot-v1' ? (res.buffer.byteLength === w * h * 2 ? colorize(new Uint16Array(res.buffer), chk.spec.maxIter, chk.spec.palette) : undefined)
            : chk.spec.workload === 'image-filter-v1' && res.buffer.byteLength === w * h * 4 ? new Uint8ClampedArray(res.buffer.slice(0)) : undefined;
          if (px) setRecent((r) => [{ w, h, px: px as Uint8ClampedArray<ArrayBuffer> }, ...r].slice(0, MAX_THUMBS));
        }
      } catch (e) { if ((e as Error).message === 'queue full') console.warn('swarmos: local queue full; unit left to the server timeout', t.taskId); /* else terminated/cancelled/failed: the server re-queues it */ }
      setJobs((r) => { const { [t.assignmentId]: _x, ...rest } = r; return rest; });
    };
    const onJobUpd = (j: JobPublic) => setJob({ state: j.state, plan: j.plan });
    const onPlanned = (plan: JobPlan) => setJob((j) => ({ state: j?.state ?? 'running', plan }));
    const onRejected = () => setRejected((n) => n + 1);
    const onRevoked = (e: { assignmentId?: string }) => { if (e?.assignmentId) p.cancel(e.assignmentId); }; // revoked queued unit is never computed
    s.on('connect', join); s.on('disconnect', onDisc);
    s.on(EV.jobUpdated, onJobUpd); s.on(EV.jobPlanned, onPlanned); s.on(EV.taskAssigned, onAssigned); s.on(EV.taskRejected, onRejected); s.on(EV.taskReassigned, onRevoked);
    s.on(EV.workerJoined, onWorker); s.on(EV.workerUpdated, onWorker);
    s.on(EV.paymentPending, onPay); s.on(EV.paymentConfirmed, onPay); s.on(EV.paymentFailed, onPay);
    const hb = setInterval(() => s.emit(EV.workerHeartbeat), 10_000);
    if (session) {
      // The server already placed this socket in the room (recruit:confirmed). Consent was the accepted invitation.
      store.set('swarm:session:' + session.roomId, session.sessionToken);
      apply(session.state);
      p.max = conc;
      s.emit(EV.workerAvailability, { sharing: true });
    } else if (s.connected) join();
    return () => {
      clearInterval(hb); s.off('connect', join); s.off('disconnect', onDisc);
      s.off(EV.jobUpdated, onJobUpd); s.off(EV.jobPlanned, onPlanned); s.off(EV.taskAssigned, onAssigned); s.off(EV.taskRejected, onRejected); s.off(EV.taskReassigned, onRevoked);
      s.off(EV.workerJoined, onWorker); s.off(EV.workerUpdated, onWorker);
      s.off(EV.paymentPending, onPay); s.off(EV.paymentConfirmed, onPay); s.off(EV.paymentFailed, onPay);
      p.terminateAll();
    };
  }, [roomId]);

  const runBench = async () => {
    setStatus('benchmarking');
    labelRef.current = label || 'browser-' + Math.random().toString(36).slice(2, 6);
    const b = await runBenchmark(500);
    benchRef.current = b; setBench(b); setStatus('joined');
    pool.current.max = conc; register(b, conc, labelRef.current);
    toggle(true);
  };
  const start = () => { if (benchRef.current != null) toggle(true); else void runBench(); };
  const toggle = (on: boolean) => {
    if (on && benchRef.current == null) return;
    sharingRef.current = on; setSharing(on);
    if (!on) { pool.current.terminateAll(); setJobs({}); }
    else pool.current.max = conc;
    getSocket().emit(EV.workerAvailability, { sharing: on });
  };
  const changeConc = (c: number) => {
    setConc(c); pool.current.max = c;
    if (benchRef.current != null) register(benchRef.current, c, labelRef.current);
  };

  const mine$ = myPayments(payments, wallet.current.address); // only this device's payouts (recipient == own payout address)
  const active = job?.state === 'running' || job?.state === 'planning' || job?.state === 'recruiting';
  const mine = job?.plan?.allocations.find((a) => a.workerId === myId.current && a.weight > 0);
  /** Only states the server told us about: a plan exists and either includes this device or does not. */
  const recruitLine = () => {
    if (!active) return 'Waiting for the agent to send work. Nothing runs until it does.';
    if (!job?.plan) return 'The agent is planning this job…';
    return mine ? `The agent recruited you for ${Math.round(mine.weight * 100)}% of the tiles.` : 'This round the agent chose other devices (or you are not eligible yet). You will be used if the plan changes.';
  };
  const err = status.startsWith('error');
  return (
    <div className="shell worker">
      <header className="topbar">
        <span className="brand"><span className="mark" aria-hidden />SwarmOS</span>
        <span className="spacer" />
        <span className="room mono">room {roomId}</span>
        <span className={'conn ' + (err || status === 'reconnecting' ? 'error' : status === 'connecting' ? 'connecting' : 'connected')} role="status"><i aria-hidden />{status === 'joined' || status === 'benchmarking' ? (sharing ? 'sharing' : 'joined') : status}</span>
      </header>

      <main className="wmain">
        <div className="intro">
          <h1>{session ? 'You are recruited' : 'Lend your device to an AI agent'}</h1>
          <p>{orchestrator ? <>Agent <span className="mono ens">{orchestrator}</span> pays test tokens for spot-checked compute.</> : 'An agent pays test tokens for spot-checked compute.'} {sharing ? 'You can stop anytime.' : 'Nothing starts until you press Start sharing.'} Scanned this QR in a camera app's built-in browser? That browser has its own wallet; use My Wallet, Backup and restore, to keep one identity across browsers.</p>
        </div>

        {err && <div className="banner bad" role="alert">Cannot join this swarm: {status.slice(7)}</div>}
        {status === 'reconnecting' && <div className="banner bad" role="status"><span className="dot" />Connection lost. Reconnecting; sharing is paused until you opt in again.</div>}

        <MeStrip me={me} sharing={sharing} payments={mine$} welcomeBack={!!claimed && me?.identity?.ensName === claimed && !!me.identity.eligible} />

        <WorkloadConsent onChange={() => benchRef.current != null && register(benchRef.current, pool.current.max, labelRef.current || 'browser')} />
        <ArrivalCard jobs={jobs} recent={recent} rendered={done} owner={orchestrator} max={conc} />

        {!sharing && !session && <ConsentCard ready={status === 'joined'} benching={status === 'benchmarking'} bench={bench} sharing={sharing} conc={conc} label={label}
          wake={wake} wakeSupported={wl.supported} wakeHeld={wl.held}
          onStart={start} onConc={changeConc} onLabel={setLabel} onWake={setWake} />}
        {sharing && job?.state === 'running' && <LeaveJobButton onLeft={() => { toggle(false); onStop?.(); }} />}
        {sharing && Object.keys(jobs).length === 0 && <p className="recruitline" aria-live="polite">{recruitLine()}</p>}
        <details className="more panel-more">
          <summary>Identity, payouts &amp; wallet</summary>
          <div className="more-body">
            <WalletPanel ensName={me?.identity?.ensName} />
            <IdentityCard me={me} wallet={wallet.current.address} stored={claimed ?? loadStoredEns(wallet.current.address)} onForget={forget} />
            <Earnings me={me} rendered={done} rejected={rejected} payments={mine$} />
            {sharing && !session && <ConsentCard ready benching={false} bench={bench} sharing conc={conc} label={label} wake={wake} wakeSupported={wl.supported} wakeHeld={wl.held}
              onStart={start} onConc={changeConc} onLabel={setLabel} onWake={setWake} />}
          </div>
        </details>
      </main>

      {sharing && (
        <div className="stopbar">
          <span className="stopbar-txt"><i aria-hidden />Sharing {conc} tile{conc > 1 ? 's' : ''} at a time</span>
          <button type="button" className="btn stop" onClick={() => { toggle(false); onStop?.(); }}>{session ? 'Stop and leave' : 'Stop sharing'}</button>
        </div>
      )}
    </div>
  );
}
