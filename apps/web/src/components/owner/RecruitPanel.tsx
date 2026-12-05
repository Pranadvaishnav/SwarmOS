import { useEffect, useState } from 'react';
import type { InvitationState, JobState, ProviderPublic, RecruitmentSummary } from '@swarmos/shared';

const STATE_LABEL: Record<InvitationState, string> = { pending: 'waiting for answer', accepted: 'accepted', declined: 'declined', expired: 'expired', cancelled: 'cancelled' };

function useLeft(until: number | null | undefined, on: boolean) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { if (!on) return; const t = setInterval(() => setNow(Date.now()), 500); return () => clearInterval(t); }, [on]);
  return until && on ? Math.max(0, Math.ceil((until - now) / 1000)) : null;
}

/** Live recruitment: directory count + the job's counters and invitations, all from server events. */
export function RecruitPanel({ recruitment: r, directory, state }: { recruitment: RecruitmentSummary | null; directory: { count: number; providers: ProviderPublic[] } | null; state: JobState | undefined }) {
  const left = useLeft(r?.windowEndsAt, state === 'recruiting');
  if (!r && !directory) return null;
  const n = directory?.count ?? 0;
  const counters: [string, number, string?][] = r ? [
    ['discovered', r.discovered], ['selected', r.selected], ['invited', r.invited], ['accepted', r.accepted],
    ['declined', r.declined], ['expired', r.expired + r.cancelled], ['recruited', r.recruited, 'hot'],
  ] : [];
  return (
    <section className="panel flat recruitp" aria-labelledby="h-recruit">
      <h2 id="h-recruit">Recruitment <small className="mono">{n} device{n === 1 ? '' : 's'} available for agents</small>
        {left != null && <small className="mono accent">window closes in {left}s</small>}</h2>
      {r ? (
        <>
          <ul className="rcount" aria-label="Recruitment counters">
            {counters.map(([k, v, c]) => <li key={k} className={c}><b className="mono">{v}</b><span>{k}</span></li>)}
          </ul>
          <ul className="invites">
            {r.invitations.map((i) => (
              <li key={i.invitationId} className={'inv s-' + i.state}>
                <i aria-hidden /><span className="mono ens">{i.targetEnsName}</span>
                <span className="inv-state">{STATE_LABEL[i.state]}{i.reason ? `: ${i.reason}` : ''}</span>
              </li>
            ))}
            {r.invitations.length === 0 && <li className="dim">No invitations were sent{r.discovered === 0 ? ': no eligible devices are available right now.' : '.'}</li>}
          </ul>
        </>
      ) : <p className="note">Run a task and the agent will ask available devices to join. Each device accepts or declines.</p>}
    </section>
  );
}
