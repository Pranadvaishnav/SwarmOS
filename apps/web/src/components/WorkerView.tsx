import { useEffect, useRef, useState } from 'react';
import { EV, LIMITS, MandelbrotSpecSchema } from '@swarmos/shared';
import type { TaskAssigned } from '@swarmos/shared';
import { getSocket, store } from '../socket';
import { WorkerPool, runBenchmark } from '../worker/pool';

interface Running { taskId: string; fraction: number }

export function WorkerView({ roomId }: { roomId: string }) {
  const [status, setStatus] = useState('connecting');
  const [bench, setBench] = useState<number | null>(null);
  const [sharing, setSharing] = useState(false);
  const [conc, setConc] = useState(Math.max(1, Math.min(2, (navigator.hardwareConcurrency || 2) - 1)));
  const [label, setLabel] = useState('');
  const [running, setRunning] = useState<Record<string, Running>>({});
  const [done, setDone] = useState(0);
  const [rejected, setRejected] = useState(0);
  const pool = useRef(new WorkerPool());
  const sharingRef = useRef(false);
  const benchRef = useRef<number | null>(null);
  const joined = useRef(false);
  const caps = (b: number, c: number) => ({
    cores: Math.max(1, Math.min(64, navigator.hardwareConcurrency || 1)),
    userAgentClass: (/Mobi|Android|iPhone/i.test(navigator.userAgent) ? 'mobile' : 'desktop') as 'mobile' | 'desktop',
    benchItersPerMs: b, maxConcurrent: c,
  });
  const regLabel = () => label || 'browser-' + Math.random().toString(36).slice(2, 6);

  const register = (b: number, c: number, l: string) =>
    getSocket().emit(EV.workerRegister, { label: l, capabilities: caps(b, c) });

  useEffect(() => {
    const s = getSocket();
    const p = pool.current;
    const join = () => {
      s.emit(EV.roomJoin, { roomId, role: 'worker', sessionToken: store.get('swarm:session:' + roomId) ?? undefined },
        (r: { ok: boolean; sessionToken?: string; error?: string }) => {
          if (!r.ok) return setStatus('error: ' + r.error);
          if (r.sessionToken) store.set('swarm:session:' + roomId, r.sessionToken);
          joined.current = true; setStatus('joined');
          // after reconnect the server resets sharing; keep UI honest
          if (sharingRef.current) { sharingRef.current = false; setSharing(false); p.terminateAll(); }
          if (benchRef.current != null) register(benchRef.current, p.max, label || 'browser');
        });
    };
    const onAssigned = async (t: TaskAssigned) => {
      if (!sharingRef.current) return;
      const spec = MandelbrotSpecSchema.safeParse(t.spec);
      if (!spec.success || t.rect.w > LIMITS.maxTile || t.rect.h > LIMITS.maxTile) return;
      s.emit(EV.taskAccepted, { assignmentId: t.assignmentId });
      setRunning((r) => ({ ...r, [t.assignmentId]: { taskId: t.taskId, fraction: 0 } }));
      let lastSent = 0;
      try {
        const res = await p.run({ spec: spec.data, rect: t.rect }, (f) => {
          setRunning((r) => (r[t.assignmentId] ? { ...r, [t.assignmentId]: { taskId: t.taskId, fraction: f } } : r));
          if (Date.now() - lastSent > 500) { lastSent = Date.now(); s.emit(EV.taskProgress, { assignmentId: t.assignmentId, fraction: f }); }
        });
        s.emit(EV.taskCompleted, { assignmentId: t.assignmentId, computeMs: res.computeMs }, res.buffer);
        setDone((n) => n + 1);
      } catch { /* terminated or failed: server reassigns on timeout/stop */ }
      setRunning((r) => { const { [t.assignmentId]: _x, ...rest } = r; return rest; });
    };
    const onRejected = () => setRejected((n) => n + 1);
    s.on('connect', join); s.on(EV.taskAssigned, onAssigned); s.on(EV.taskRejected, onRejected);
    const hb = setInterval(() => s.emit(EV.workerHeartbeat), 10_000);
    if (s.connected) join();
    return () => { clearInterval(hb); s.off('connect', join); s.off(EV.taskAssigned, onAssigned); s.off(EV.taskRejected, onRejected); p.terminateAll(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomId]);

  const runBench = async () => {
    setStatus('benchmarking');
    const b = await runBenchmark(500);
    benchRef.current = b; setBench(b); setStatus('joined');
    pool.current.max = conc; register(b, conc, regLabel());
  };
  const toggle = (on: boolean) => {
    if (on && bench == null) return;
    sharingRef.current = on; setSharing(on);
    if (!on) { pool.current.terminateAll(); setRunning({}); }
    else pool.current.max = conc;
    getSocket().emit(EV.workerAvailability, { sharing: on });
  };
  const changeConc = (c: number) => {
    setConc(c); pool.current.max = c;
    if (bench != null) register(bench, c, regLabel());
  };

  return (
    <main className="page narrow">
      <h1>Join the swarm</h1>
      <p className="muted">room {roomId} · {status}</p>
      <section className="card">
        <h2>What sharing means</h2>
        <ul>
          <li>Your browser downloads small tile tasks (image regions + numeric parameters). No code is sent to you; only the built-in Mandelbrot routine runs.</li>
          <li>It uses CPU in background Web Workers, up to the number of tiles you allow below. Your battery and fans may notice.</li>
          <li>Results are sent to the coordinator, which spot-checks them. Nothing else on your device is read.</li>
          <li>You can stop at any time; computation halts immediately.</li>
        </ul>
        {bench == null
          ? <button className="primary" onClick={runBench} disabled={status !== 'joined'}>Benchmark this device</button>
          : <p>Benchmark: <b>{bench.toFixed(0)}</b> iterations/ms</p>}
        <label>Device name <input value={label} maxLength={32} onChange={(e) => setLabel(e.target.value)} placeholder="optional" /></label>
        <label>Max concurrent tiles <select value={conc} onChange={(e) => changeConc(+e.target.value)}>
          {Array.from({ length: LIMITS.maxConcurrentTilesPerWorker }, (_, i) => <option key={i + 1}>{i + 1}</option>)}
        </select></label>
        <label className="toggle">
          <input type="checkbox" checked={sharing} disabled={bench == null} onChange={(e) => toggle(e.target.checked)} />
          Share compute
        </label>
        {sharing && <button onClick={() => toggle(false)}>Stop sharing now</button>}
      </section>
      <section className="card">
        <h2>Activity</h2>
        <p>Tiles completed: <b>{done}</b>{rejected ? ` · rejected: ${rejected}` : ''}</p>
        {Object.entries(running).map(([id, r]) => (
          <div key={id}>tile {r.taskId}<div className="bar"><div style={{ width: Math.round(r.fraction * 100) + '%' }} /></div></div>
        ))}
        {!Object.keys(running).length && <p className="muted">{sharing ? 'waiting for work…' : 'idle'}</p>}
      </section>
    </main>
  );
}
