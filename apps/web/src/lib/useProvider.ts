import { useCallback, useEffect, useRef, useState } from 'react';
import { EV, providerProofScope } from '@swarmos/shared';
import type { InvitationPublic, InvitationState, PaymentEvent, ProviderPublic, RoomState, WorkloadId } from '@swarmos/shared';
import { getSocket } from '../socket';
import { myPayments } from './myPayments';
import { PREFETCH_DECLARED, runBenchmark } from '../worker/pool';
import { loadConsent, saveConsent } from '../worker/task';
import { loadOrCreateWallet, loadStoredEns, signProof, storeEns } from '../wallet';
import { upsertPayment } from './useOwnerRoom';

/** Server-confirmed worker session produced by recruit:confirmed. */
export interface Session { invitationId: string; roomId: string; workerId: string; sessionToken: string; jobId: string; state: RoomState }

/**
 * idle: not available. benchmarking/connecting: opting in. available: listed, waiting.
 * invited: invitation on screen. accepted: said yes, waiting for the agent. entering: recruit:confirmed received (brief transition). recruited: running as a worker.
 */
export type Phase = 'idle' | 'benchmarking' | 'available' | 'invited' | 'accepted' | 'entering' | 'recruited';

export interface Closed { state: InvitationState; reason?: string; agentName?: string }

const CONC = Math.max(1, Math.min(2, (navigator.hardwareConcurrency || 2) - 1));
const caps = (b: number) => ({
  cores: Math.max(1, Math.min(64, navigator.hardwareConcurrency || 1)),
  userAgentClass: (/Mobi|Android|iPhone/i.test(navigator.userAgent) ? 'mobile' : 'desktop') as 'mobile' | 'desktop',
  benchItersPerMs: b, maxConcurrent: CONC, prefetch: PREFETCH_DECLARED,
});

export function useProvider() {
  const wallet = useRef(loadOrCreateWallet()).current;
  const [phase, setPhase] = useState<Phase>('idle');
  const [error, setError] = useState('');
  const [online, setOnline] = useState(true);
  const [me, setMe] = useState<ProviderPublic | null>(null);
  const [invite, setInvite] = useState<InvitationPublic | null>(null);
  const [closed, setClosed] = useState<Closed | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [payments, setPayments] = useState<PaymentEvent[]>([]);
  const [released, setReleased] = useState<string | null>(null);
  const [consent, setConsentState] = useState<WorkloadId[]>(loadConsent);
  const consentRef = useRef(consent); consentRef.current = consent;
  const want = useRef(false);        // user wants to be available
  const bench = useRef<number | null>(null);
  const label = useRef('browser');
  const inv = useRef<InvitationPublic | null>(null);
  inv.current = invite;
  const sessionRef = useRef<Session | null>(null);
  sessionRef.current = session;

  /** hello (fresh nonce) -> set available with a key proof scoped to this provider. */
  const announce = useCallback(() => {
    const s = getSocket();
    if (bench.current == null) return;
    s.emit(EV.providerHello, {}, (h: { ok: boolean; providerId?: string; nonce?: string; error?: string }) => {
      if (!h?.ok || !h.providerId) return setError(h?.error ?? 'could not reach the coordinator');
      const proof = h.nonce ? signProof(providerProofScope(h.providerId), h.nonce) ?? undefined : undefined;
      const ensName = loadStoredEns(wallet.address) ?? undefined;
      s.emit(EV.providerSet, { available: true, label: label.current, capabilities: caps(bench.current!), payoutAddress: wallet.address, workloads: consentRef.current, ...(ensName ? { ensName } : {}), ...(proof ? { proof } : {}) },
        (r: { ok: boolean; provider?: ProviderPublic; error?: string }) => {
          if (!r?.ok) { setError(r?.error ?? 'could not become available'); setPhase('idle'); want.current = false; return; }
          setError(''); if (r.provider) setMe(r.provider);
          setPhase((p) => (p === 'benchmarking' || p === 'idle' ? 'available' : p));
        });
    });
  }, [wallet.address]);

  const goAvailable = useCallback(async (name: string) => {
    want.current = true; setError(''); setReleased(null);
    label.current = name.trim() || 'browser-' + Math.random().toString(36).slice(2, 6);
    if (bench.current == null) { setPhase('benchmarking'); bench.current = await runBenchmark(500); }
    setPhase('benchmarking');
    announce();
  }, [announce]);

  /** Change which workloads this device accepts. Stored locally, sent with provider:set; the server publishes it to ENS (key-proof gated). */
  const setConsent = useCallback((list: WorkloadId[]) => {
    const next = list.length ? list : (['mandelbrot-v1'] as WorkloadId[]);
    saveConsent(next); setConsentState(next); consentRef.current = next;
    if (want.current && bench.current != null) announce();
  }, [announce]);

  const goOffline = useCallback(() => {
    want.current = false;
    const s = getSocket();
    s.emit(EV.providerSet, { available: false, label: label.current, capabilities: caps(bench.current ?? 0), payoutAddress: wallet.address });
    if (inv.current) s.emit(EV.recruitRespond, { invitationId: inv.current.invitationId, accept: false });
    setInvite(null); setPhase('idle'); setMe(null);
  }, [wallet.address]);

  const respond = useCallback((accept: boolean) => {
    const i = inv.current; if (!i) return;
    getSocket().emit(EV.recruitRespond, { invitationId: i.invitationId, accept }, (r: { ok: boolean; state?: InvitationState; error?: string }) => {
      if (!r?.ok) { setClosed({ state: 'expired', reason: r?.error ?? 'could not respond', agentName: i.agentName }); setInvite(null); setPhase('available'); }
    });
    if (accept) setPhase('accepted'); else { setInvite(null); setPhase('available'); }
  }, []);

  useEffect(() => {
    const s = getSocket();
    const onUpd = (p: ProviderPublic) => {
      setMe(p);
      if (p.identityStatus === 'resolved' && p.eligible && p.ensName && p.payoutAddress?.toLowerCase() === wallet.address.toLowerCase()) storeEns(wallet.address, p.ensName);
    };
    const onInvite = (i: InvitationPublic) => {
      if (!want.current || sessionRef.current) return;
      setInvite(i); setClosed(null); setPhase('invited');
      try { navigator.vibrate?.(80); } catch { /* optional */ }
    };
    const onClosed = (c: { invitationId: string; state: InvitationState; reason?: string }) => {
      const i = inv.current;
      if (!i || i.invitationId !== c.invitationId) return;
      setClosed({ state: c.state, reason: c.reason, agentName: i.agentName });
      setInvite(null);
      setPhase((p) => (p === 'invited' || p === 'accepted' ? 'available' : p));
    };
    const onConfirmed = (c: Session) => {
      setSession(c); setInvite(null); setPhase('entering');
      setTimeout(() => setPhase((p) => (p === 'entering' ? 'recruited' : p)), 1600);
    };
    const onReleased = (r: { reason?: string }) => {
      setSession(null); setReleased(r.reason ?? 'The job finished');
      setPhase(want.current ? 'available' : 'idle');
    };
    const onPay = (p: PaymentEvent) => setPayments((ps) => upsertPayment(ps, p));
    const onConnect = () => { setOnline(true); if (want.current && !sessionRef.current) announce(); };
    const onDisc = () => { setOnline(false); setInvite((i) => i); };
    s.on(EV.providerUpdated, onUpd); s.on(EV.recruitInvite, onInvite); s.on(EV.recruitClosed, onClosed);
    s.on(EV.recruitConfirmed, onConfirmed); s.on(EV.recruitReleased, onReleased);
    s.on(EV.paymentPending, onPay); s.on(EV.paymentConfirmed, onPay); s.on(EV.paymentFailed, onPay);
    s.on('connect', onConnect); s.on('disconnect', onDisc);
    const hb = setInterval(() => { if (want.current && s.connected) s.emit(EV.workerHeartbeat); }, 10_000);
    return () => {
      clearInterval(hb);
      s.off(EV.providerUpdated, onUpd); s.off(EV.recruitInvite, onInvite); s.off(EV.recruitClosed, onClosed);
      s.off(EV.recruitConfirmed, onConfirmed); s.off(EV.recruitReleased, onReleased);
      s.off(EV.paymentPending, onPay); s.off(EV.paymentConfirmed, onPay); s.off(EV.paymentFailed, onPay);
      s.off('connect', onConnect); s.off('disconnect', onDisc);
      if (want.current) s.emit(EV.providerSet, { available: false, label: label.current, capabilities: caps(bench.current ?? 0), payoutAddress: wallet.address });
    };
  }, [announce, wallet.address]);

  return { consent, setConsent, wallet, phase, error, online, me, invite, closed, dismissClosed: () => setClosed(null), session, payments: myPayments(payments, wallet.address), released, bench: bench.current, goAvailable, goOffline, respond, benchValue: () => bench.current, conc: CONC };
}
