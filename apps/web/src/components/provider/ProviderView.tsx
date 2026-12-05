import { useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import type { ProviderPublic } from '@swarmos/shared';
import { useProvider } from '../../lib/useProvider';
import { WorkloadConsent, WORKLOAD_CONSENT_TEXT } from '../worker/WorkloadConsent';
import { fmtToken, shortHex } from '../../lib/format';
import { AgentOrb } from '../swarm/AgentOrb';
import { Spinner } from '../swarm/icons';
import { PaymentList } from '../swarm/PaymentList';
import { WorkerView } from '../worker/WorkerView';
import { InviteSheet } from './InviteSheet';
import { WalletPanel } from '../worker/WalletPanel';

function idState(p: ProviderPublic | null): { kind: 'pending' | 'verified' | 'ineligible' | 'none'; label: string } {
  if (!p) return { kind: 'pending', label: 'registering' };
  if (p.identityStatus === 'issuing') return { kind: 'pending', label: 'issuing' };
  if (p.identityStatus === 'resolving') return { kind: 'pending', label: 'resolving' };
  if (p.identityStatus === 'resolved') return p.eligible ? { kind: 'verified', label: 'verified' } : { kind: 'ineligible', label: 'ineligible' };
  if (p.identityStatus === 'failed') return { kind: 'ineligible', label: 'failed' };
  return { kind: 'none', label: 'no identity' };
}

export function ProviderView() {
  const pv = useProvider();
  const reduce = useReducedMotion();
  const [name, setName] = useState('');
  const { phase, me } = pv;
  const confirmed = pv.payments.filter((p) => p.state === 'confirmed');
  const earned = confirmed.reduce((a, p) => { try { return a + BigInt(p.amount); } catch { return a; } }, 0n);
  const pending = pv.payments.some((p) => p.state === 'pending');
  const id = idState(me);
  const away = () => { location.hash = '#/'; };

  if ((phase === 'recruited' || phase === 'entering') && pv.session) {
    return (
      <>
        <WorkerView key={pv.session.roomId} roomId={pv.session.roomId} session={pv.session} bench={pv.benchValue()} onStop={pv.goOffline} />
        <AnimatePresence>
          {phase === 'entering' && (
            <motion.div className="entering" role="status" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.4 }}>
              <AgentOrb name={pv.session.state.orchestrator} active size={120} showLabel={false} />
              <strong>The agent is entering your device</strong>
              <span className="mono ens">{pv.session.state.orchestrator}</span>
              <span className="dim">Accepted. You are now part of this swarm.</span>
            </motion.div>
          )}
        </AnimatePresence>
      </>
    );
  }

  const on = phase === 'available' || phase === 'invited' || phase === 'accepted';
  return (
    <div className="shell worker provider">
      <header className="topbar">
        <a href="#/" className="brand" onClick={(e) => { if (on) { e.preventDefault(); } else away(); }}><span className="mark" aria-hidden />SwarmOS</a>
        <span className="spacer" />
        <span className={'conn ' + (!pv.online ? 'error' : on ? 'connected' : 'connecting')} role="status"><i aria-hidden />{!pv.online ? 'reconnecting' : on ? 'available' : 'offline'}</span>
      </header>

      <main className="wmain">
        {!on ? (
          <>
            <div className="intro">
              <h1>Offer computing power</h1>
              <p>Be discoverable to AI agents. An agent can ask to use this device; nothing runs unless you accept each request.</p>
            </div>
            <WorkloadConsent value={pv.consent} onSet={pv.setConsent} />
            {pv.closed && <div className="banner" role="status">{closedText(pv.closed)} <button className="linkbtn" onClick={pv.dismissClosed}>Dismiss</button></div>}
            {pv.released && <div className="banner" role="status">The agent released your device. {pv.released}</div>}
            {pv.error && <div className="banner bad" role="alert">{pv.error}</div>}
            <section className="panel consent" aria-labelledby="h-prov-consent">
              <h2 id="h-prov-consent">Before you start</h2>
              <p className="consent-main">While available, only the coordinator and agents with an open task can see your device class, speed and ENS name. Each request shows what it would run and pay, and runs <b>only the audited built-in workloads you ticked above</b> in a Web Worker (never downloaded code). You can stop being available at any time. You earn test tokens only.</p>
              <label className="field">
                <span className="eyebrow">Device name</span>
                <input value={name} maxLength={32} onChange={(e) => setName(e.target.value)} placeholder="optional, e.g. my-phone" />
              </label>
              <button type="button" className="btn primary big start" onClick={() => void pv.goAvailable(name)} disabled={phase === 'benchmarking'}>
                {phase === 'benchmarking' ? <><Spinner /> Measuring this device…</> : 'Make me available'}
              </button>
              <p className="testnote">Test assets only. A wallet is created in this browser; its key never leaves it.</p>
            </section>
            {pv.payments.length > 0 && <Earned earned={earned} pending={pending} payments={pv.payments} />}
          </>
        ) : (
          <>
            <section className="radar-card" aria-live="polite">
              <div className="radar" aria-hidden>{!reduce && <><i /><i /><i /></>}<span className="radar-dot" /></div>
              <h1 className="radar-title">Available for agent requests</h1>
              <p className="dim">{phase === 'accepted' ? 'Accepted. Waiting for the agent to confirm…' : 'Keep this tab open. You will be asked before anything runs.'}</p>
            </section>
            {pv.closed && <div className="banner" role="status">{closedText(pv.closed)} <button className="linkbtn" onClick={pv.dismissClosed}>Dismiss</button></div>}
            {pv.released && <div className="banner" role="status">The agent released your device. {pv.released}</div>}
            <div className="me" aria-label="Your device">
              <div className="me-main">
                <span className="eyebrow">your swarm identity</span>
                <span className={'mono me-ens' + (id.kind === 'pending' ? ' pending' : '')} title={me?.ensName ?? undefined}>{me?.ensName ?? (id.kind === 'pending' ? (me?.identityStatus === 'issuing' ? 'minting on ENS…' : 'resolving…') : 'no identity yet')}</span>
                <span className={'badge b-' + id.kind}><i aria-hidden />{id.label}</span>
                {me && id.kind === 'ineligible' && <span className="note warn">Not eligible for agent work. The ENS check or key proof failed.</span>}
                {me?.payoutAddress && <span className="note mono" title={me.payoutAddress}>pays to {shortHex(me.payoutAddress, 6, 4)}</span>}
              </div>
              <div className="me-earn">
                <span className="eyebrow">earned</span>
                {earned > 0n ? <b className="mono amber">{fmtToken(earned)}</b> : <b className="mono dim">—</b>}
                <small className="dim">{earned > 0n ? 'tSWARM' : 'paid on Tachi after verified work'}</small>
                {pending && <small className="accent">payment pending…</small>}
              </div>
            </div>
            {pv.payments.length > 0 && <Earned earned={earned} pending={pending} payments={pv.payments} />}
            <details className="more consent-fold">
              <summary>Authorized workloads: {(pv.consent ?? []).map((w) => WORKLOAD_CONSENT_TEXT[w]?.name ?? w).join(', ')}</summary>
              <WorkloadConsent value={pv.consent} onSet={pv.setConsent} />
            </details>
            <details className="more consent-fold"><summary>My Wallet</summary><WalletPanel ensName={me?.ensName} /></details>
            <p className="note center">Status from the coordinator: {me ? me.status : 'registering'}. Heartbeats keep you listed; closing this tab removes you.</p>
          </>
        )}
      </main>

      {on && (
        <div className="stopbar">
          <span className="stopbar-txt"><i aria-hidden />Available for agent requests</span>
          <button type="button" className="btn stop" onClick={pv.goOffline}>Stop being available</button>
        </div>
      )}
      {pv.invite && (phase === 'invited' || phase === 'accepted') && <InviteSheet inv={pv.invite} waiting={phase === 'accepted'} onRespond={pv.respond} />}
    </div>
  );
}

function closedText(c: { state: string; reason?: string; agentName?: string }) {
  const who = c.agentName ? `${c.agentName}'s` : 'The';
  const why = c.reason ? ` (${c.reason})` : '';
  if (c.state === 'expired') return `${who} request expired${why}.`;
  if (c.state === 'cancelled') return `${who} request was cancelled${why}.`;
  if (c.state === 'declined') return `You declined ${who} request.`;
  return `${who} request closed${why}.`;
}

function Earned({ earned, pending, payments }: { earned: bigint; pending: boolean; payments: import('@swarmos/shared').PaymentEvent[] }) {
  return (
    <section className="panel" aria-labelledby="h-prov-earn">
      <h2 id="h-prov-earn">Earnings</h2>
      <p className="note"><b className="amber mono">{fmtToken(earned)} tSWARM</b> confirmed on-chain{pending ? <>, <span className="accent">payment pending</span></> : null}</p>
      <PaymentList payments={payments} empty="No payouts yet" />
    </section>
  );
}
