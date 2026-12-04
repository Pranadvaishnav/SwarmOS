import type { InfraStatus } from '@swarmos/shared';
import { shortHex } from '../../lib/format';

function Chip({ ok, children, title }: { ok: boolean; children: React.ReactNode; title?: string }) {
  return <li className={'ichip ' + (ok ? 'ok' : 'off')} title={title}><i aria-hidden />{children}</li>;
}

export function InfraChips({ infra }: { infra: InfraStatus | null }) {
  if (!infra) return null;
  const { ens, settlement: st, planner } = infra;
  return (
    <footer className="infra">
      <ul aria-label="Infrastructure status">
        <Chip ok={ens.enabled} title={ens.reason ?? undefined}>
          {ens.enabled ? <>ENS · Sepolia{ens.parent ? <> · <span className="mono">{ens.parent}</span></> : null}</> : <>ENS offline{ens.reason ? `: ${ens.reason}` : ''}</>}
        </Chip>
        <Chip ok={st.enabled} title={st.settlement ?? st.reason ?? undefined}>
          {st.enabled ? <>Tachi Signet{st.settlement ? <> · contract <span className="mono">{shortHex(st.settlement, 6, 4)}</span></> : null}</> : <>settlement offline{st.reason ? `: ${st.reason}` : ''}</>}
        </Chip>
        <Chip ok={planner.kind === 'llm'} title="Planner output is validated deterministically against budget and limits">
          Planner · <span className="mono">{planner.kind === 'llm' ? planner.model ?? 'llm' : 'deterministic'}</span>
        </Chip>
      </ul>
    </footer>
  );
}
