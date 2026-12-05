import { EV } from '@swarmos/shared';
import { getSocket } from '../../socket';

/**
 * Leave the current job. Tells the coordinator (worker:leave): units still in flight are revoked and re-queued,
 * units already verified stay counted and paid. `onLeft` stops local compute immediately (it does not wait for the ack).
 */
export function LeaveJobButton({ onLeft }: { onLeft: () => void }) {
  return (
    <button type="button" className="btn leave-job" onClick={() => { getSocket().emit(EV.workerLeave, {}); onLeft(); }}
      title="Stop now. Work already verified is still paid; anything unfinished goes to other devices.">
      Leave job
    </button>
  );
}
