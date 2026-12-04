import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { EV } from '@swarmos/shared';
import type { AgentLogLine, JobPlan, JobPublic, RoomState, TileResult, WorkerPublic } from '@swarmos/shared';
import { colorize } from '@swarmos/compute';
import { getSocket, store } from '../socket';
import { AgentLog } from './AgentLog';
import { WorkerList } from './WorkerList';

export function OwnerView({ roomId }: { roomId: string }) {
  const [workers, setWorkers] = useState<WorkerPublic[]>([]);
  const [job, setJob] = useState<JobPublic | null>(null);
  const [log, setLog] = useState<AgentLogLine[]>([]);
  const [plan, setPlan] = useState<JobPlan | null>(null);
  const [status, setStatus] = useState('connecting');
  const [prompt, setPrompt] = useState('Render seahorse valley, 1080p, blue palette');
  const [budget, setBudget] = useState(10);
  const [base, setBase] = useState(location.origin);
  const [qr, setQr] = useState('');
  const [err, setErr] = useState('');
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const specRef = useRef<JobPlan['spec'] | null>(null);
  const joinUrl = `${base.replace(/\/$/, '')}/?room=${roomId}`;

  useEffect(() => { QRCode.toDataURL(joinUrl, { margin: 1, width: 220 }).then(setQr); }, [joinUrl]);

  useEffect(() => {
    const s = getSocket();
    const apply = (st: RoomState) => { setWorkers(st.workers); setJob(st.job); setLog(st.log); };
    const join = () => {
      const ownerToken = store.get('swarm:owner:' + roomId);
      s.emit(EV.roomJoin, { roomId, role: 'owner', ownerToken }, (r: { ok: boolean; state?: RoomState; error?: string }) => {
        if (r.ok && r.state) { setStatus('connected'); apply(r.state); } else setStatus('error: ' + r.error);
      });
    };
    const setupCanvas = (spec: JobPlan['spec']) => {
      specRef.current = spec;
      const c = canvasRef.current; if (!c) return;
      c.width = spec.width; c.height = spec.height;
      const ctx = c.getContext('2d')!; ctx.fillStyle = '#10131a'; ctx.fillRect(0, 0, c.width, c.height);
    };
    const onPlanned = (p: JobPlan) => { setPlan(p); setupCanvas(p.spec); };
    const onTile = (t: TileResult) => {
      const spec = specRef.current; const c = canvasRef.current; if (!spec || !c) return;
      const counts = new Uint16Array(t.iterations);
      const px = colorize(counts, spec.maxIter, spec.palette);
      c.getContext('2d')!.putImageData(new ImageData(px, t.rect.w, t.rect.h), t.rect.x, t.rect.y);
    };
    const onWorkerUpd = (w: WorkerPublic) => setWorkers((ws) => (ws.some((x) => x.workerId === w.workerId) ? ws.map((x) => (x.workerId === w.workerId ? w : x)) : [...ws, w]));
    const onLeft = ({ workerId }: { workerId: string }) => setWorkers((ws) => ws.filter((x) => x.workerId !== workerId));
    const onLog = (l: AgentLogLine) => setLog((ls) => [...ls.slice(-299), l]);
    s.on('connect', join);
    s.on(EV.jobPlanned, onPlanned); s.on(EV.tileAccepted, onTile);
    s.on(EV.workerJoined, onWorkerUpd); s.on(EV.workerUpdated, onWorkerUpd); s.on(EV.workerLeft, onLeft);
    s.on(EV.jobUpdated, setJob); s.on(EV.jobCompleted, setJob); s.on(EV.agentLog, onLog);
    if (s.connected) join();
    return () => {
      s.off('connect', join); s.off(EV.jobPlanned, onPlanned); s.off(EV.tileAccepted, onTile);
      s.off(EV.workerJoined, onWorkerUpd); s.off(EV.workerUpdated, onWorkerUpd); s.off(EV.workerLeft, onLeft);
      s.off(EV.jobUpdated, setJob); s.off(EV.jobCompleted, setJob); s.off(EV.agentLog, onLog);
    };
  }, [roomId]);

  const submit = () => {
    setErr('');
    getSocket().emit(EV.jobCreate, { prompt, budget }, (r: { ok: boolean; error?: string }) => { if (!r.ok) setErr(r.error ?? 'failed'); });
  };
  const active = job?.state === 'planning' || job?.state === 'running';
  const pct = job && job.totalTiles ? Math.round((job.acceptedTiles / job.totalTiles) * 100) : 0;
  const sharing = workers.filter((w) => w.sharing).length;

  return (
    <main className="page">
      <header className="row between"><h1>SwarmOS owner</h1><span className="muted">room {roomId} · {status}</span></header>
      <div className="grid">
        <section className="card">
          <h2>Job</h2>
          <textarea value={prompt} maxLength={500} onChange={(e) => setPrompt(e.target.value)} rows={3} />
          <div className="row">
            <label>Budget <input type="number" min={1} max={1000} value={budget} onChange={(e) => setBudget(+e.target.value)} /></label>
            <button className="primary" disabled={active || status !== 'connected'} onClick={submit}>Run job</button>
            {active && <button onClick={() => getSocket().emit(EV.jobCancel)}>Cancel</button>}
          </div>
          {err && <p className="err">{err}</p>}
          <p className="muted">{sharing} worker(s) sharing. Hints: 4k, 1080p, 512x512, seahorse, elephant, deep, ice/ember/aurora/mono, "800 iterations".</p>
          {plan && <p className="muted">Plan ({plan.planner}): {plan.summary}</p>}
          {job && (
            <>
              <div className="bar"><div style={{ width: pct + '%' }} /></div>
              <p>{job.state} · {job.acceptedTiles}/{job.totalTiles} tiles ({pct}%){job.metrics ? ` · ${(job.metrics.wallMs / 1000).toFixed(1)} s` : ''}</p>
            </>
          )}
        </section>
        <section className="card">
          <h2>Invite workers</h2>
          {qr && <img src={qr} alt="join QR" width={160} height={160} />}
          <input value={base} onChange={(e) => setBase(e.target.value)} title="Public base URL (use your LAN IP for phones)" />
          <a href={joinUrl} target="_blank" rel="noreferrer">{joinUrl}</a>
        </section>
        <section className="card wide"><h2>Workers</h2><WorkerList workers={workers} /></section>
        <section className="card wide"><h2>Canvas</h2><canvas ref={canvasRef} className="render" width={16} height={9} /></section>
        <section className="card wide"><h2>Agent log</h2><AgentLog lines={log} /></section>
      </div>
    </main>
  );
}
