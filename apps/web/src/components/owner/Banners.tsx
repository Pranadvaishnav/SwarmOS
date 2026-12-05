import type { AgentLogLine, JobPublic, WorkerPublic } from '@swarmos/shared';
import type { Conn } from '../../lib/useOwnerRoom';

interface Props { conn: Conn; error: string; job: JobPublic | null; workers: WorkerPublic[]; log: AgentLogLine[] }

export function Banners({ conn, error, job, workers, log }: Props) {
  const sharing = workers.filter((w) => w.sharing);
  const active = job?.state === 'running';
  const noneEligible = sharing.length > 0 && sharing.every((w) => w.identity && !w.identity.eligible);
  const reasons = [...new Set(sharing.map((w) => w.identity?.reason).filter(Boolean))].join('; ');
  const lastWarn = [...log].reverse().find((l) => l.kind === 'warn')?.text;
  return (
    <div className="banners">
      {conn === 'reconnecting' && <div className="banner bad" role="status"><span className="dot" />Connection lost. Reconnecting to the coordinator…</div>}
      {conn === 'connecting' && <div className="banner" role="status"><span className="dot" />Connecting to the coordinator…</div>}
      {conn === 'error' && <div className="banner bad" role="alert">Cannot open this swarm: {error}. <a href="#/">Create a new swarm</a></div>}
      {job?.state === 'failed' && <div className="banner bad" role="alert">Job failed.{lastWarn ? ` ${lastWarn}` : ''}</div>}
      {job?.state === 'recruiting' && <div className="banner" role="status"><span className="dot" />Recruiting: the agent is asking available devices to join. Each one accepts or declines.</div>}
      {job?.state === 'cancelled' && <div className="banner" role="status">Job cancelled.</div>}
      {noneEligible && <div className="banner warn" role="status">No eligible workers: every sharing device failed ENS eligibility{reasons ? ` (${reasons})` : ''}.</div>}
      {active && sharing.length === 0 && <div className="banner warn" role="status">Waiting for a worker. Nobody is sharing compute yet, so tiles stay queued. Devices that offered compute are invited automatically; you can also invite one directly.</div>}
    </div>
  );
}
