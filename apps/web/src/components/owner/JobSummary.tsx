import type { DeviceContribution, JobPhaseTimings, JobPublic, PaymentEvent, SettlementSummary, WorkerPublic } from '@swarmos/shared';
import { fmtDuration, fmtToken, shortHex } from '../../lib/format';

const EXPLORER = 'https://signet.tachibtcscan.com/tx/';
const txUrl = (h: string) => EXPLORER + (h.startsWith('0x') ? h : '0x' + h);
function Tx({ hash }: { hash: string }) {
  return <a className="txchip" href={txUrl(hash)} target="_blank" rel="noreferrer" title={hash} aria-label={`View transaction ${hash} on the Tachi explorer`}>{shortHex(hash, 8, 6)}</a>;
}

const PHASES: [keyof JobPhaseTimings, string][] = [['planMs', 'plan'], ['recruitMs', 'recruit'], ['ensVerifyMs', 'ENS verify'], ['escrowMs', 'escrow'], ['computeMs', 'compute'], ['settleMs', 'settle'], ['totalMs', 'total']];

/** Measured phase durations; renders only what the coordinator actually measured. */
export function PhaseTimings({ timings }: { timings: JobPhaseTimings }) {
  const rows = PHASES.filter(([k]) => timings[k] != null);
  if (!rows.length) return null;
  return <ul className="phases" aria-label="Measured phase timings">{rows.map(([k, l]) => <li key={k}><span className="eyebrow">{l}</span><b className="mono">{fmtDuration(timings[k]!)}</b></li>)}</ul>;
}

/** Per-device contribution. `computeMs` is device self-reported; units/ops are coordinator-verified. */
export function ContributionList({ rows }: { rows: DeviceContribution[] }) {
  if (!rows.length) return null;
  return (
    <ul className="contrib" aria-label="Per-device contribution">
      {rows.map((r) => (
        <li key={r.workerId}>
          <span className="mono ens">{r.ensName ?? r.workerId.slice(0, 8)}</span>
          <span className="mono">{r.verifiedUnits} verified units{r.verifiedOps ? ` · ${r.verifiedOps.toLocaleString('en-US')} ops` : ''}</span>
          <span className="mono dim" title="Self-reported by the device">{fmtDuration(r.selfReportedComputeMs)} self-reported compute</span>
          <span className="mono dim" title="Network and queueing time, coordinator measured">{fmtDuration(r.overheadMs)} network + queue</span>
          <b className="mono amber">{fmtToken(r.earned)} tSWARM</b>
        </li>
      ))}
    </ul>
  );
}

/** Worker payouts and the refund of unused budget are separate on-chain transfers; never merged into one number. */
export function SettlementBlock({ settlement, payments }: { settlement?: SettlementSummary; payments: PaymentEvent[] }) {
  const paid = payments.filter((p) => p.state === 'confirmed').reduce((a, p) => { try { return a + BigInt(p.amount); } catch { return a; } }, 0n);
  return (
    <dl className="settle">
      {settlement?.escrowAmount && <div><dt>Escrowed</dt><dd className="mono">{fmtToken(settlement.escrowAmount)} tSWARM{settlement.escrowTx && <> <Tx hash={settlement.escrowTx} /></>}</dd></div>}
      <div><dt>Paid to workers (separate transfers, see Worker payments)</dt><dd className="mono amber">{fmtToken(settlement?.paidTotal ?? paid)} tSWARM</dd></div>
      {settlement?.refundAmount && <div><dt>Unused budget refunded to the escrow funder (one separate transfer)</dt><dd className="mono">{fmtToken(settlement.refundAmount)} tSWARM{settlement.refundTx && <> <Tx hash={settlement.refundTx} /></>}</dd></div>}
      {settlement && <div><dt>Settlement</dt><dd className="mono">{settlement.state}</dd></div>}
    </dl>
  );
}

interface Props {
  job: JobPublic;
  workers: WorkerPublic[];
  payments: PaymentEvent[];
  /** Phase 2: supplied by the data layer once available; the summary degrades to job metrics without them. */
  contributions?: DeviceContribution[];
  settlement?: SettlementSummary;
  timings?: JobPhaseTimings;
}

/** Completed-job summary. Shown only for a completed job. */
export function JobSummary({ job, workers, payments, contributions, settlement, timings }: Props) {
  if (job.state !== 'completed') return null;
  const m = job.metrics;
  const fallback: DeviceContribution[] = !contributions && m ? Object.entries(m.perWorker).map(([id, v]) => {
    const w = workers.find((x) => x.workerId === id);
    return { workerId: id, ensName: w?.identity?.ensName ?? null, verifiedUnits: v.tiles, verifiedOps: 0, selfReportedComputeMs: v.computeMs, overheadMs: 0, earned: w?.earned ?? '0' };
  }) : [];
  return (
    <section className="panel flat summary" aria-labelledby="h-sum">
      <h2 id="h-sum">Job complete</h2>
      <dl className="sum-nums">
        <div><dt>Tiles verified</dt><dd className="mono">{job.acceptedTiles} / {job.totalTiles}</dd></div>
        <div><dt>Wall time</dt><dd className="mono">{m ? fmtDuration(m.wallMs) : '—'}</dd></div>
        <div><dt>Device compute (self-reported)</dt><dd className="mono" title="Sum of device self-reported times">{m ? fmtDuration(m.computeMsTotal) : '—'}</dd></div>
        <div><dt>Spent</dt><dd className="mono amber">{fmtToken(job.spent)} tSWARM</dd></div>
      </dl>
      {timings && <PhaseTimings timings={timings} />}
      <SettlementBlock settlement={settlement} payments={payments} />
      {contributions ? <ContributionList rows={contributions} /> : fallback.length > 0 && (
        <ul className="contrib" aria-label="Per-device contribution">
          {fallback.map((r) => <li key={r.workerId}><span className="mono ens">{r.ensName ?? r.workerId.slice(0, 8)}</span><span className="mono">{r.verifiedUnits} tiles</span><span className="mono dim" title="Self-reported by the device">{fmtDuration(r.selfReportedComputeMs)} self-reported compute</span><b className="mono amber">{fmtToken(r.earned)} tSWARM</b></li>)}
        </ul>
      )}
      <p className="note">Tiles are spot-checked by sampling. That is not a proof of computation, and the coordinator is centralized.</p>
    </section>
  );
}
