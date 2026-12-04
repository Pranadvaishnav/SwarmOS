import { LIMITS } from '@swarmos/shared';
import { Spinner } from '../swarm/icons';

interface Props {
  ready: boolean; benching: boolean; bench: number | null;
  sharing: boolean; conc: number; label: string;
  wake: boolean; wakeSupported: boolean; wakeHeld: boolean;
  onBench(): void; onToggle(on: boolean): void; onConc(n: number): void; onLabel(s: string): void; onWake(b: boolean): void;
}

export function ConsentCard(p: Props) {
  return (
    <section className="panel consent" aria-labelledby="h-consent">
      <h2 id="h-consent">What happens if you share</h2>
      <ul className="plain">
        <li><b>Runs:</b> Mandelbrot tiles, in a sandboxed Web Worker inside this tab. Only the built-in routine runs; no code is sent to you.</li>
        <li><b>Never touched:</b> your files, camera, microphone, or other tabs.</li>
        <li><b>Bounded:</b> at most the number of tiles you allow below, at once.</li>
        <li><b>Your call:</b> stop anytime. Computation halts instantly.</li>
      </ul>

      {p.bench == null ? (
        <button type="button" className="btn primary big" onClick={p.onBench} disabled={!p.ready || p.benching}>
          {p.benching ? <><Spinner /> Benchmarking…</> : 'Benchmark this device'}
        </button>
      ) : (
        <p className="benchline">Benchmark: <b className="mono accent">{p.bench.toFixed(0)}</b> <span className="mono">iterations/ms</span></p>
      )}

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

      <label className={'share' + (p.sharing ? ' on' : '') + (p.bench == null ? ' disabled' : '')}>
        <input type="checkbox" checked={p.sharing} disabled={p.bench == null} onChange={(e) => p.onToggle(e.target.checked)} />
        <span className="share-face">
          <span className="share-title">{p.sharing ? 'Sharing compute' : 'Share compute'}</span>
          <span className="share-sub">{p.bench == null ? 'Run the benchmark first' : p.sharing ? 'Your device is available to the agent' : 'I consent to run the tiles described above'}</span>
        </span>
        <span className="share-knob" aria-hidden />
      </label>

      <label className="check">
        <input type="checkbox" checked={p.wake} disabled={!p.wakeSupported} onChange={(e) => p.onWake(e.target.checked)} />
        <span>Keep this screen awake while sharing{!p.wakeSupported ? ' (not supported by this browser)' : p.sharing && p.wake ? (p.wakeHeld ? ' (active)' : ' (waiting)') : ''}</span>
      </label>
      <p className="note">Mobile browsers throttle or pause background tabs. Keep this tab in the foreground for full speed.</p>
    </section>
  );
}
