import { LIMITS } from '@swarmos/shared';
import { Spinner } from '../swarm/icons';

interface Props {
  ready: boolean; benching: boolean; bench: number | null;
  sharing: boolean; conc: number; label: string;
  wake: boolean; wakeSupported: boolean; wakeHeld: boolean;
  onStart(): void; onConc(n: number): void; onLabel(s: string): void; onWake(b: boolean): void;
}

/** One consent, one action. Everything else lives behind the "Settings" disclosure. */
export function ConsentCard(p: Props) {
  if (p.sharing) return <SettingsBody {...p} />;
  return (
    <section className="panel consent" aria-labelledby="h-consent">
      <h2 id="h-consent">Before you start</h2>
      <p className="consent-main">This runs <b>only the built-in workloads you ticked above</b> in a Web Worker in this tab. No code is sent to your device, nothing else on it is touched, and you can stop anytime. You earn test tokens only.</p>
      {!p.sharing && (
        <button type="button" className="btn primary big start" onClick={p.onStart} disabled={!p.ready || p.benching}>
          {p.benching ? <><Spinner /> Measuring this device…</> : 'Start sharing'}
        </button>
      )}
      {p.bench != null && <p className="note">Device speed: <b className="mono accent">{p.bench.toFixed(0)}</b> <span className="mono">iterations/ms</span></p>}
      <details className="more">
        <summary>Settings</summary>
        <SettingsBody {...p} />
      </details>
    </section>
  );
}

function SettingsBody(p: Props) {
  return (
    <div className="more-body">
          <div className="field">
            <span className="eyebrow" id="conc-l">Max concurrent tiles</span>
            <div className="seg" role="radiogroup" aria-labelledby="conc-l">
              {Array.from({ length: LIMITS.maxConcurrentTilesPerWorker }, (_, i) => i + 1).map((n) => (
                <button key={n} type="button" role="radio" aria-checked={p.conc === n} className={p.conc === n ? 'on' : ''} onClick={() => p.onConc(n)}>{n}</button>
              ))}
            </div>
          </div>
          <label className="field">
            <span className="eyebrow">Device name</span>
            <input value={p.label} maxLength={32} onChange={(e) => p.onLabel(e.target.value)} placeholder="optional, e.g. my-phone" disabled={p.bench != null} />
          </label>
          <label className="check">
            <input type="checkbox" checked={p.wake} disabled={!p.wakeSupported} onChange={(e) => p.onWake(e.target.checked)} />
            <span>Keep this screen awake while sharing{!p.wakeSupported ? ' (not supported by this browser)' : p.sharing && p.wake ? (p.wakeHeld ? ' (active)' : ' (waiting)') : ''}</span>
          </label>
          <p className="note">Phones throttle background tabs, so keep this one in front. The wake lock is released when you stop.</p>
        </div>
  );
}
