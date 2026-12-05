import { useRef } from 'react';
import type { CanvasSink } from '../../lib/useOwnerRoom';
import { useOwnerRoom } from '../../lib/useOwnerRoom';
import { SwarmStage } from '../swarm/SwarmStage';
import { Banners } from './Banners';
import { CanvasStage } from './CanvasStage';
import { Composer } from './Composer';
import { JoinPanel } from './JoinPanel';
import { AgentLog } from './AgentLog';
import { PaymentsPanel } from './PaymentsPanel';
import { InfraChips } from './InfraChips';
import { RecruitPanel } from './RecruitPanel';
import { PlanPanel } from './PlanPanel';
import { StatusStrip } from './StatusStrip';
import { AgentPanel } from './AgentPanel';
import { WorkloadBadge } from './WorkloadBadge';
import { JobSummary } from './JobSummary';
import { WorkloadInputs } from './WorkloadInputs';
import { OutputView } from './OutputView';

export function OwnerView({ roomId }: { roomId: string }) {
  const sink = useRef<CanvasSink | null>(null);
  const r = useOwnerRoom(roomId, sink);
  const active = r.job?.state === 'planning' || r.job?.state === 'recruiting' || r.job?.state === 'running';
  const spec = r.plan?.spec.workload === 'mandelbrot-v1' ? r.plan.spec : null;
  const live = r.conn === 'connected';
  const completed = r.job?.state === 'completed';

  return (
    <div className="shell">
      <header className="topbar">
        <a href="#/" className="brand"><span className="mark" aria-hidden />SwarmOS</a>
        <span className="tag">Your agent. A thousand computers.</span>
        <span className="spacer" />
        <span className="room mono">room {roomId}</span>
        <span className={'conn ' + r.conn} role="status"><i aria-hidden />{live ? 'live' : r.conn}</span>
      </header>

      <InfraChips infra={r.infra} />
      <Banners conn={r.conn} error={r.error} job={r.job} workers={r.workers} log={r.log} />

      <main className="owner">
        <div className={'col-main' + (completed ? ' done' : '')}>
          <StatusStrip job={r.job} workers={r.workers} />
          <SwarmStage orchestrator={r.orchestrator} workers={r.workers} active={active} ping={r.ping} pulses={r.pulses} onPulseDone={r.dropPulse} plan={r.job?.plan ?? null} planKey={r.planKey} toasts={r.toasts} arrivals={r.arrivals} payments={r.payments} directory={r.directory} recruitment={r.recruitment} completed={completed} jobState={r.job?.state} />
          <AgentPanel job={r.job} plan={r.plan} log={r.log} workers={r.workers} />
          <RecruitPanel recruitment={r.recruitment} directory={r.directory} state={r.job?.state} />
          <PlanPanel plan={r.job?.plan ?? null} workers={r.workers} replan={r.replan} />
          {r.job && completed && <JobSummary job={r.job} workers={r.workers} payments={r.payments} contributions={r.job.metrics?.contributions} settlement={r.job.settlement} timings={r.job.metrics?.phases} />}
          <section className={'panel flat out' + (completed ? ' out-done' : '')} aria-labelledby="h-out">
            <h2 id="h-out">Output {r.plan && <WorkloadBadge id={r.plan.spec.workload} />} {spec && <small className="mono">{spec.width}×{spec.height} · {spec.palette} · {spec.maxIter} iter · {spec.tileSize}px tiles</small>}</h2>
            {/* Always mounted so the sink exists when job:planned arrives; hidden for non-fractal workloads. */}
            <div className="cv-slot" hidden={!!r.plan && !spec}><CanvasStage ref={sink} spec={spec} done={r.job?.state === 'completed'} /></div>
            <OutputView output={r.output} />
          </section>
        </div>
        <aside className="col-side">
          <Composer active={active} ready={live} extra={r.jobExtra} planSummary={r.plan ? `${r.plan.summary} (${r.plan.planner} planner)` : undefined} />
          <WorkloadInputs api={r} disabled={active} />
          {r.payments.length > 0 && <PaymentsPanel payments={r.payments} infra={r.infra} currentJobId={r.job?.jobId} />}
          <details className="more join-more"><summary>Invite a device directly</summary><JoinPanel roomId={roomId} workerCount={r.workers.length} /></details>
          {r.payments.length === 0 && <PaymentsPanel payments={r.payments} infra={r.infra} currentJobId={r.job?.jobId} />}
          <AgentLog lines={r.log} />
        </aside>
      </main>
    </div>
  );
}
