import { useEffect, useState } from 'react';
import { Landing } from './components/Landing';
import { OwnerView } from './components/owner/OwnerView';
import { ProviderView } from './components/provider/ProviderView';
import { WorkerView } from './components/worker/WorkerView';

function route() {
  const q = new URLSearchParams(location.search);
  const room = q.get('room');
  if (room) return { kind: 'worker' as const, roomId: room };
  if (location.hash === '#/provide') return { kind: 'provider' as const };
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
  if (r.kind === 'provider') return <ProviderView />;
  if (r.kind === 'worker') return <WorkerView roomId={r.roomId} />;
  if (r.kind === 'owner') return <OwnerView key={r.roomId} roomId={r.roomId} />;
  return <Landing />;
}
