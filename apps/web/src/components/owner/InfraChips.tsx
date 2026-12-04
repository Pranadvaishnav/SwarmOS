import type { InfraStatus } from '@swarmos/shared';
import { plannerLabel, shortHex } from '../../lib/format';

function Chip({ ok, label, children, title }: { ok: boolean; label: string; children: React.ReactNode; title?: string }) {
  return <li className={'ichip ' + (ok ? 'ok' : 'off')} title={title}><i aria-hidden /><b>{label}</b><span>{children}</span></li>;
}

/** Calm, honest status of ENS, settlement and the planner, straight from RoomState.infra. */
export function InfraChips({ infra }: { infra: InfraStatus | null }) {
  if (!infra) return null;
  const { ens, settlement: st, planner } = infra;
  return (
    <ul className="infra" aria-label="Infrastructure status">
      <Chip ok={ens.enabled} label="Identity" title={ens.reason ?? undefined}>
        {ens.enabled ? <>ENS on Sepolia{ens.parent ? <> · <span className="mono">{ens.parent}</span></> : null}{ens.issuing ? ' · issuing subnames' : ' · resolving only'}</> : <>unavailable{ens.reason ? ` — ${ens.reason}` : ''}</>}
      </Chip>
      <Chip ok={st.enabled} label="Payments" title={st.settlement ?? st.reason ?? undefined}>
        {st.enabled ? <>Tachi Signet{st.settlement ? <> · contract <span className="mono">{shortHex(st.settlement, 6, 4)}</span></> : null}</> : <>unavailable{st.reason ? ` — ${st.reason}` : ''}. Work is still spot-checked; nothing will be paid</>}
      </Chip>
      <Chip ok={planner.kind === 'llm'} label="Planner" title="Planner output is only a proposal: validated against schema, budget and limits before use">
        {plannerLabel(planner)}
      </Chip>
    </ul>
  );
}
