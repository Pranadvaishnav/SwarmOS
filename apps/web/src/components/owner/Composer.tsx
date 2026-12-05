import { useState } from 'react';
import { EV, LIMITS } from '@swarmos/shared';
import { getSocket } from '../../socket';

const EXAMPLES = [
  'Render seahorse valley, 1080p, ice palette',
  'Deep zoom into elephant valley, 4k, ember',
  '512x512 quick aurora',
  'Full Mandelbrot overview, 1080p, mono',
];

export function Composer({ active, ready, planSummary, extra }: { active: boolean; ready: boolean; planSummary?: string; extra?: { uploadId?: string; shareDataConsent?: boolean } }) {
  const [prompt, setPrompt] = useState(EXAMPLES[0]);
  const [budget, setBudget] = useState(5); // = the public demo cap (DEMO_MAX_BUDGET); a higher default is rejected by the server on the public site
  const [err, setErr] = useState('');
  const submit = () => {
    setErr('');
    getSocket().emit(EV.jobCreate, { prompt, budget, recruit: true, ...extra }, (r: { ok: boolean; error?: string }) => { if (!r.ok) setErr(r.error ?? 'failed'); });
  };
  return (
    <section className="panel" aria-labelledby="h-compose">
      <h2 id="h-compose">Task the agent</h2>
      <label className="field">
        <span className="sr-only">Prompt</span>
        <textarea value={prompt} maxLength={LIMITS.maxPromptChars} rows={3} onChange={(e) => setPrompt(e.target.value)} placeholder="Describe the task in plain language" />
      </label>
      <div className="chips" role="group" aria-label="Example prompts">
        {EXAMPLES.map((ex) => <button key={ex} type="button" className="chip" onClick={() => setPrompt(ex)}>{ex}</button>)}
      </div>
      <p className="supported" aria-label="Supported workloads">Supported: <span>fractal render</span> &middot; <span>image filter</span> &middot; <span>matrix multiply</span> &middot; <span>Monte Carlo π</span></p>
      <div className="row">
        <label className="field inline">
          <span>Max budget</span>
          <input type="number" className="mono num" min={1} max={LIMITS.maxBudgetUnits} value={budget} onChange={(e) => setBudget(+e.target.value)} />
          <span className="unit">tSWARM</span>
        </label>
        <span className="spacer" />
        {active && <button type="button" className="btn" onClick={() => getSocket().emit(EV.jobCancel)}>Cancel</button>}
        <button type="button" className="btn primary" disabled={active || !ready || !prompt.trim() || !(budget > 0)} onClick={submit}>{active ? 'Running…' : 'Run job'}</button>
      </div>
      {err && <p className="err-line" role="alert">{err}</p>}
      {planSummary && <p className="note"><span className="eyebrow">plan</span> {planSummary}</p>}
    </section>
  );
}
