import { motion } from 'motion/react';

/**
 * Confirmed-payment effect at a worker node: an amber ripple plus a coin glyph that lifts and fades.
 * No legs, no travel: payment is visually distinct from computation. Mounted only on payment:confirmed.
 */
export function PayBurst({ at, onDone }: { at: { x: number; y: number }; onDone: () => void }) {
  return (
    <span className="pay-burst" style={{ left: at.x + '%', top: at.y + '%' }} aria-hidden>
      {[0, 0.18].map((d) => (
        <motion.i key={d} className="pay-ring" initial={{ scale: 0.3, opacity: 0.9 }} animate={{ scale: 2.6, opacity: 0 }} transition={{ duration: 1.1, delay: d, ease: 'easeOut' }} onAnimationComplete={d ? onDone : undefined} />
      ))}
      <motion.svg className="pay-coin" width="22" height="22" viewBox="0 0 24 24" initial={{ y: 4, scale: 0.4, opacity: 0 }} animate={{ y: -22, scale: [0.4, 1.15, 1], opacity: [0, 1, 1, 0] }} transition={{ duration: 1.1, ease: 'easeOut' }}>
        <circle cx="12" cy="12" r="9.5" fill="#ffb547" stroke="#ffd58a" strokeWidth="1.2" />
        <circle cx="12" cy="12" r="5.2" fill="none" stroke="#1b1200" strokeWidth="1.6" /><circle cx="12" cy="12" r="1.6" fill="#1b1200" />
      </motion.svg>
    </span>
  );
}
