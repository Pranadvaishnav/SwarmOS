import type { AgentLogLine, JobPlan, JobPublic, WorkerPublic } from '@swarmos/shared';
import { plannerLabel } from '../../lib/format';

const PHASE: Record<string, string> = {
  planning: 'Planning: choosing a split, devices and budget',
  recruiting: 'Recruiting: waiting for devices to accept',
  running: 'Running: devices are computing tiles',
  completed: 'Done: all tiles verified',
  failed: 'Stopped: the job did not finish',
  cancelled: 'Cancelled by the owner',
};
const SHOW: AgentLogLine['kind'][] = ['think', 'plan', 'discover', 'assign', 'warn', 'done'];

/** "What the agent is doing", entirely from the job state, the plan and the agent log. Nothing invented. */
export function AgentPanel({ job, plan, log, workers }: { job: JobPublic | null; plan: JobPlan | null; log: AgentLogLine[]; workers: WorkerPublic[] }) {
  if (!job) return (
    <section className="panel flat agentp" aria-labelledby="h-agent">
      <h2 id="h-agent">What the agent is doing</h2>
      <p className="note">Idle. Describe a task and the agent will plan it, find devices and ask them to join.</p>
    </section>
  );
  const recent = log.filter((l) => SHOW.includes(l.kind)).slice(-4).reverse();
  const planner = plan ? plannerLabel({ kind: plan.planner, model: plan.model ?? null }) : null;
  const working = workers.filter((w) => w.activeTasks > 0).length;
  return (
    <section className="panel flat agentp" aria-labelledby="h-agent">
      <h2 id="h-agent">What the agent is doing <small className="mono">{planner ?? 'no plan yet'}</small></h2>
      <p className="agent-now"><i className={'live-dot' + (job.state === 'completed' ? ' done' : '')} aria-hidden />{PHASE[job.state] ?? job.state}{job.state === 'running' && working > 0 ? ` (${working} device${working === 1 ? '' : 's'} busy)` : ''}</p>
      <p className="agent-prompt"><span className="eyebrow">task</span> {job.prompt}</p>
      {plan && <p className="agent-plan"><span className="eyebrow">plan</span> {plan.summary} <span className="dim mono">({plan.strategy}, {plan.allocations.filter((a) => a.weight > 0).length} device{plan.allocations.filter((a) => a.weight > 0).length === 1 ? '' : 's'})</span></p>}
      {recent.length > 0 && (
        <ul className="agent-recent" aria-label="Latest agent reasoning and actions">
          {recent.map((l) => <li key={l.t + l.text} className={'k-' + l.kind}><span className="kind">{l.kind}</span><span>{l.text}</span></li>)}
        </ul>
      )}
    </section>
  );
}
