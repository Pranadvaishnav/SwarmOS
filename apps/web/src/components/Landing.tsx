import { useState } from 'react';
import type { MouseEvent } from 'react';
import { motion } from 'motion/react';
import { getSocket, store } from '../socket';
import { Hyperspace, warp } from './visual/Hyperspace';
import { Swarmlet } from './swarm/Swarmlet';

const WARP_MS = 480;
const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const STEPS: [string, string, string][] = [
  ['01', 'Discover', 'The agent reads a live directory of devices whose owners opted in to offer compute, each with an ENS identity resolved on Sepolia.'],
  ['02', 'Recruit', 'It invites the devices it picked. Every device sees the request and chooses to accept or decline. Nothing runs without a yes.'],
  ['03', 'Compute', 'Accepted devices run fixed, predefined workloads in a Web Worker. The coordinator checks results and re-plans if a device drops.'],
  ['04', 'Compensate', 'Verified work is paid in a test token on Tachi (Bitcoin Signet), to the address the device published in ENS. A payment shows confirmed only after its receipt is verified.'],
];

export function Landing() {
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const resume = store.get('swarm:lastOwnerRoom');

  const create = () => {
    setBusy(true); setErr('');
    const t0 = Date.now();
    if (!calm()) warp();
    getSocket().emit('room:create', (res: { ok: boolean; roomId?: string; ownerToken?: string; error?: string }) => {
      if (!res.ok || !res.roomId || !res.ownerToken) { setBusy(false); return setErr(res.error ?? 'failed'); }
      store.set('swarm:owner:' + res.roomId, res.ownerToken);
      store.set('swarm:lastOwnerRoom', res.roomId);
      const go = () => { setBusy(false); location.hash = '#/owner/' + res.roomId; };
      setTimeout(go, calm() ? 0 : Math.max(0, WARP_MS - (Date.now() - t0)));
    });
  };
  const provide = (e: MouseEvent<HTMLAnchorElement>) => {
    if (calm() || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; // native navigation untouched
    e.preventDefault(); warp();
    setTimeout(() => { location.hash = '#/provide'; }, WARP_MS);
  };

  return (
    <div className="landing-root">
      <Hyperspace />
      <div className="landing-vignette" aria-hidden />
      <div className="shell landing">
        <header className="topbar nobd">
          <span className="brand"><span className="mark" aria-hidden />SwarmOS</span>
          <span className="spacer" />
          <span className="net mono">Tachi Signet · ENS Sepolia</span>
        </header>
        <main className="hero">
          <motion.div className="hero-in" initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.7, ease: [0.2, 0.7, 0.2, 1] }}>
            <p className="eyebrow hero-eyebrow"><Swarmlet size={22} cargo="work" /> an operating system for agents that hire computers</p>
            <h1><span>Your agent.</span><span className="soft">A network of computers.</span></h1>
            <p className="lede">Give your AI a task. Watch it discover computing resources, recruit devices and compensate the people behind them.</p>
            <div className="row cta">
              <button type="button" className="btn primary big" onClick={create} disabled={busy}>{busy ? 'Starting…' : 'Start a task'}</button>
              <a className="btn big ghost" href="#/provide" onClick={provide}>Offer computing power</a>
              {resume && store.get('swarm:owner:' + resume) && <a className="btn ghost" href={'#/owner/' + resume}>Resume {resume}</a>}
            </div>
            {err && <p className="err-line" role="alert">{err}</p>}
          </motion.div>
          <div className="scroll-cue mono" aria-hidden>how it works</div>
        </main>

        <section className="how" aria-labelledby="h-how">
          <h2 id="h-how" className="eyebrow">How a job moves</h2>
          <ol className="how-steps">
            {STEPS.map(([n, t, d]) => <li key={n}><span className="mono n">{n}</span><h3>{t}</h3><p>{d}</p></li>)}
          </ol>
        </section>

        <section className="scope" aria-labelledby="h-scope">
          <h2 id="h-scope" className="eyebrow">Honest scope</h2>
          <ul>
            <li>Recruitment is over the internet by link or QR. It is not native AirDrop and uses no Bluetooth or proximity.</li>
            <li>Workers run only predefined workloads. No remote code is ever sent to a device.</li>
            <li>Spot-checks are sampled. They are not a proof of computation.</li>
            <li>The coordinator is centralized. Payments are test tokens on a test network.</li>
          </ul>
        </section>
      </div>
    </div>
  );
}
