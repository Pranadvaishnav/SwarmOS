import { useEffect, useState } from 'react';
import type { JobPublic, WorkerPublic } from '@swarmos/shared';
import { fmtDuration, fmtToken, remaining } from '../../lib/format';

function useNow(on: boolean) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { if (!on) return; const t = setInterval(() => setNow(Date.now()), 250); return () => clearInterval(t); }, [on]);
  return now;
}

export function StatusStrip({ job, workers }: { job: JobPublic | null; workers: WorkerPublic[] }) {
  const running = !!job?.startedAt && !job.finishedAt;
  const now = useNow(running);
  const pct = job && job.totalTiles ? Math.round((job.acceptedTiles / job.totalTiles) * 100) : 0;
  const available = workers.filter((w) => w.sharing).length;
  const working = workers.filter((w) => w.activeTasks > 0).length;
  const wall = job?.metrics ? job.metrics.wallMs : job?.startedAt ? (job.finishedAt ?? now) - job.startedAt : null;
  const budget = job?.plan?.budget;
  // After completion the devices are released; show who actually contributed (coordinator-verified units).
  const contributed = job?.state === 'completed' && job.metrics ? (job.metrics.contributions ?? Object.keys(job.metrics.perWorker)).length : null;

  return (
    <dl className="strip" aria-label="Job status">
      <div className="cell">
        <dt>Budget</dt>
        <dd className="mono">{budget ? <><b className="amber">{fmtToken(job?.spent)}</b> / {fmtToken(budget)} <small>tSWARM</small></> : '—'}</dd>
        {budget && <small className="sub mono">{fmtToken(remaining(budget, job?.spent))} left</small>}
      </div>
      <div className="cell grow">
        <dt>Tiles</dt>
        <dd className="mono"><b>{job?.acceptedTiles ?? 0}</b> / {job?.totalTiles ?? 0} <small>{pct}%</small></dd>
        <div className="bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Tiles accepted"><i style={{ width: pct + '%' }} /></div>
      </div>
      <div className="cell">
        <dt>Workers</dt>
        <dd className="mono">{contributed != null ? <><b className="emerald">{contributed}</b> contributed</> : <><b className={working ? 'accent' : ''}>{working}</b> working / {available} available</>}</dd>
      </div>
      <div className="cell">
        <dt>Wall time</dt>
        <dd className="mono">{wall != null ? fmtDuration(wall) : '—'}</dd>
        <small className="sub">{job ? job.state : 'no job yet'}</small>
      </div>
    </dl>
  );
}
