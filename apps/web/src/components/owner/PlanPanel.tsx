import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import type { JobPlan, WorkerPublic } from '@swarmos/shared';
import type { ReplanDiff } from '../../lib/useOwnerRoom';
import { plannerLabel } from '../../lib/format';

const pct = (n: number) => Math.round(n * 100) + '%';

function Replan({ r }: { r: ReplanDiff }) {
  const reduce = useReducedMotion();
  // Devices joining (nobody dropped) is recruitment, even when existing shares were re-normalised; only a drop is a replan.
  const recruit = r.kind === 'recruited' || (r.gained.length > 0 && r.lost.length === 0);
  return (
    <motion.div className="replan" role="status" key={r.id}
      initial={reduce ? { opacity: 0 } : { opacity: 0, y: -10, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0 }} transition={{ type: 'spring', stiffness: 260, damping: 24 }}>
      <div className="replan-head"><span className="replan-mark" aria-hidden /><strong>{recruit ? (r.gained.length > 1 ? 'Devices recruited' : 'Device recruited') : 'Agent replanned'}</strong><span className="dim">{plannerLabel({ kind: r.planner, model: r.model ?? null })} · {r.strategy}</span></div>
      {r.reason && !recruit && <p className="note">{r.reason.replace(/^replanning \(\d+\/\d+\):\s*/, '')}</p>}
      <ul className="diff">
        {r.gained.map((g) => <li key={'g' + g.name} className="up mono">{recruit ? `Recruited ${g.name} — ${pct(g.weight)} share` : `+ ${g.name} recruited at ${pct(g.weight)}`}</li>)}
        {r.changed.map((c) => <li key={'c' + c.name} className={'mono ' + (c.to > c.from ? 'up' : 'down')}>{c.to > c.from ? '▲' : '▼'} {c.name} {pct(c.from)} → {pct(c.to)}</li>)}
        {r.lost.map((l) => <li key={'l' + l.name} className="down mono">− {l.name} dropped (was {pct(l.weight)})</li>)}
      </ul>
      {!recruit && <p className="note">Only recruitment changed. Spec, budget and payout recipients are pinned by the coordinator.</p>}
    </motion.div>
  );
}

export function PlanPanel({ plan, workers, replan }: { plan: JobPlan | null; workers: WorkerPublic[]; replan: ReplanDiff | null }) {
  if (!plan) return null;
  const by = new Map(workers.map((w) => [w.workerId, w]));
  const allocs = plan.allocations.filter((a) => a.weight > 0);
  const rest = workers.filter((w) => !allocs.some((a) => a.workerId === w.workerId));
  return (
    <section className="panel flat planp" aria-labelledby="h-plan">
      <h2 id="h-plan">Plan <small className="mono">{plannerLabel({ kind: plan.planner, model: plan.model ?? null })} · {plan.strategy}</small></h2>
      <AnimatePresence mode="wait">{replan && <Replan r={replan} />}</AnimatePresence>
      <p className="note">{plan.summary}</p>
      <ul className="alloc">
        {allocs.map((a) => (
          <li key={a.workerId}>
            <div className="alloc-top"><span className="mono ens">{a.ensName || by.get(a.workerId)?.label}</span><b className="mono">{pct(a.weight)}</b></div>
            <div className="bar"><motion.i initial={false} animate={{ width: pct(a.weight) }} transition={{ type: 'spring', stiffness: 120, damping: 20 }} /></div>
            {a.rationale && <span className="alloc-why">{a.rationale}</span>}
          </li>
        ))}
        {rest.map((w) => (
          <li key={w.workerId} className="none">
            <div className="alloc-top"><span className="mono">{w.identity?.ensName ?? w.label}</span><span className="dim">not recruited</span></div>
            <span className="alloc-why">{!w.sharing ? 'not sharing' : w.identity && !w.identity.eligible ? w.identity.reason ?? 'ineligible' : 'the plan gave it no share'}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
