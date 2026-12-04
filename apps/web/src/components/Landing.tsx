import { useState } from 'react';
import { motion } from 'motion/react';
import { getSocket, store } from '../socket';
import { AgentOrb } from './swarm/AgentOrb';

export function Landing() {
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const resume = store.get('swarm:lastOwnerRoom');
  const create = () => {
    setBusy(true); setErr('');
    getSocket().emit('room:create', (res: { ok: boolean; roomId?: string; ownerToken?: string; error?: string }) => {
      setBusy(false);
      if (!res.ok || !res.roomId || !res.ownerToken) return setErr(res.error ?? 'failed');
      store.set('swarm:owner:' + res.roomId, res.ownerToken);
      store.set('swarm:lastOwnerRoom', res.roomId);
      location.hash = '#/owner/' + res.roomId;
    });
  };
  return (
    <div className="shell landing">
      <header className="topbar"><span className="brand"><span className="mark" aria-hidden />SwarmOS</span></header>
      <main className="hero">
        <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5 }}>
          <AgentOrb name="swarmos-orchestrator" active={false} size={120} showLabel={false} />
          <h1>Your agent.<br />A thousand computers.</h1>
          <p className="lede">An AI agent recruits opted-in phones and laptops over a QR code, runs real Mandelbrot tiles in their browsers, spot-checks every tile, and pays each device in test tokens on Tachi (Bitcoin Signet). Device identity comes from live ENS.</p>
          <div className="row">
            <button type="button" className="btn primary big" onClick={create} disabled={busy}>{busy ? 'Creating…' : 'Create swarm'}</button>
            {resume && store.get('swarm:owner:' + resume) && <a className="btn" href={'#/owner/' + resume}>Resume {resume}</a>}
          </div>
          {err && <p className="err-line" role="alert">{err}</p>}
          <ol className="steps">
            <li><b>1</b> Create a swarm and show the QR</li>
            <li><b>2</b> Devices scan, consent, and share compute</li>
            <li><b>3</b> Tell the agent what to render, watch it assemble</li>
          </ol>
          <p className="note">Spot-checks are sampled, not a proof of computation. The coordinator is centralized.</p>
        </motion.div>
      </main>
    </div>
  );
}
