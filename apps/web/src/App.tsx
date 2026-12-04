import { useEffect, useState } from 'react';
import { OwnerView } from './components/OwnerView';
import { WorkerView } from './components/WorkerView';
import { getSocket, store } from './socket';

function route() {
  const q = new URLSearchParams(location.search);
  const room = q.get('room');
  if (room) return { kind: 'worker' as const, roomId: room };
  const m = location.hash.match(/^#\/owner\/([a-z0-9-]+)/);
  if (m) return { kind: 'owner' as const, roomId: m[1] };
  return { kind: 'landing' as const };
}

export function App() {
  const [r, setR] = useState(route());
  useEffect(() => {
    const f = () => setR(route());
    window.addEventListener('hashchange', f);
    return () => window.removeEventListener('hashchange', f);
  }, []);
  if (r.kind === 'worker') return <WorkerView roomId={r.roomId} />;
  if (r.kind === 'owner') return <OwnerView roomId={r.roomId} />;
  return <Landing />;
}

function Landing() {
  const [err, setErr] = useState('');
  const resume = store.get('swarm:lastOwnerRoom');
  const create = () => {
    getSocket().emit('room:create', (res: { ok: boolean; roomId?: string; ownerToken?: string; error?: string }) => {
      if (!res.ok || !res.roomId || !res.ownerToken) return setErr(res.error ?? 'failed');
      store.set('swarm:owner:' + res.roomId, res.ownerToken);
      store.set('swarm:lastOwnerRoom', res.roomId);
      location.hash = '#/owner/' + res.roomId;
    });
  };
  return (
    <main className="page narrow">
      <h1>SwarmOS</h1>
      <p className="muted">Your agent. A thousand computers. Recruit opted-in browsers, compute a Mandelbrot render across them, verify every tile.</p>
      <button className="primary" onClick={create}>Create swarm</button>
      {resume && store.get('swarm:owner:' + resume) && (
        <p><a href={'#/owner/' + resume}>Resume swarm {resume}</a></p>
      )}
      {err && <p className="err">{err}</p>}
    </main>
  );
}
