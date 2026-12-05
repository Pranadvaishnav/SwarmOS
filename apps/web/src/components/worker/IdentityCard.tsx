import { AnimatePresence, motion } from 'motion/react';
import type { WorkerPublic } from '@swarmos/shared';
import { shortHex } from '../../lib/format';
import { IdentityBadge } from '../swarm/IdentityBadge';
import { Spinner } from '../swarm/icons';

export function IdentityCard({ me, wallet, stored, onForget }: { me: WorkerPublic | null; wallet: string; stored: string | null; onForget: () => void }) {
  const issuing = me?.identityStatus === 'issuing' || me?.identityStatus === 'resolving';
  return (
    <section className="panel" aria-labelledby="h-id">
      <h2 id="h-id">Your identity <small className="mono">ENS · Sepolia</small></h2>
      {!me ? <p className="empty-line">Benchmark your device to register it with the swarm.</p> : (
        <>
          <AnimatePresence mode="wait">
            {issuing ? (
              <motion.div key="mint" className="minting" role="status" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
                <Spinner size={20} />
                <div><strong>{me.identityStatus === 'issuing' ? 'Minting your swarm identity on ENS…' : 'Resolving your identity…'}</strong>
                  <span className="note">Writing a subname on Sepolia. This takes roughly 15 to 30 seconds.</span></div>
                <span className="mint-bar" aria-hidden />
              </motion.div>
            ) : me.identity?.ensName && me.identityStatus === 'resolved' ? (
              <motion.div key="named" className="named" initial={{ opacity: 0, scale: 0.92 }} animate={{ opacity: 1, scale: 1 }} transition={{ type: 'spring', stiffness: 240, damping: 18 }}>
                <span className="eyebrow">You are</span><span className="mono big-ens">{me.identity.ensName}</span>
              </motion.div>
            ) : null}
          </AnimatePresence>
          <dl className="kv">
            <div><dt>ENS name</dt><dd className="mono">{me.identity?.ensName ?? (me.identityStatus === 'none' ? 'not issued yet' : '…')}</dd></div>
            <div><dt>Status</dt><dd><IdentityBadge w={me} /></dd></div>
            <div><dt>Resolved payout</dt><dd className="mono" title={me.identity?.payoutAddress ?? ''}>{me.identity?.payoutAddress ? shortHex(me.identity.payoutAddress, 8, 6) : '—'}</dd></div>
            {me.identity?.reason && <div><dt>Note</dt><dd>{me.identity.reason}</dd></div>}
          </dl>
        </>
      )}
      {stored && (
        <p className="note">This device remembers <span className="mono">{stored}</span> for this wallet and re-claims it next time. <button type="button" className="linkbtn" onClick={onForget}>Forget identity</button> (the coordinator still maps your proven key to the same name, so no second name is minted).</p>
      )}
    </section>
  );
}
