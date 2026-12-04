import type { PaymentEvent } from '@swarmos/shared';
import { fmtToken, shortHex } from '../../lib/format';
import { motion, useReducedMotion } from 'motion/react';
import { ExternalIcon, Spinner } from './icons';

function Row({ p }: { p: PaymentEvent }) {
  const reduce = useReducedMotion();
  return (
    <motion.li layout={!reduce} initial={reduce ? false : { opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} className={'pay p-' + p.state}>
      <span className="pay-state" aria-label={p.state}>
        {p.state === 'pending' && <Spinner />}
        {p.state === 'confirmed' && <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>}
        {p.state === 'failed' && <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" aria-hidden><path d="M6 6l12 12M18 6 6 18" /></svg>}
      </span>
      <span className="pay-main">
        <span className="pay-top"><span className="pay-amt mono">{fmtToken(p.amount)} tSWARM</span><span className="pay-to">to {p.ensName || shortHex(p.recipient)}</span></span>
        <span className="pay-sub mono">
          <span className="pay-word">{p.state === 'pending' ? 'pending: awaiting receipt' : p.state}</span>
          {p.txHash && (p.explorerUrl
            ? <a className="txchip" href={p.explorerUrl} target="_blank" rel="noreferrer" title={p.txHash} aria-label={`View transaction ${p.txHash} on the Tachi explorer`}>{shortHex(p.txHash, 8, 6)} <ExternalIcon /></a>
            : <span title={p.txHash}>{shortHex(p.txHash, 8, 6)}</span>)}
          {p.state === 'failed' && p.error && <span className="pay-err">{p.error}</span>}
        </span>
      </span>
    </motion.li>
  );
}

export function PaymentList({ payments, empty = 'No payouts yet' }: { payments: PaymentEvent[]; empty?: string }) {
  if (!payments.length) return <p className="empty-line">{empty}</p>;
  return <ul className="pays" aria-live="polite">{payments.slice().reverse().map((p) => <Row key={p.paymentId} p={p} />)}</ul>;
}
