import type { WorkerPublic } from '@swarmos/shared';
import { identityBadge } from '../../lib/format';

export function IdentityBadge({ w }: { w: Pick<WorkerPublic, 'identityStatus' | 'identity'> }) {
  const b = identityBadge(w);
  const title = w.identity?.reason ? `${b.label}: ${w.identity.reason}` : `ENS identity: ${b.label}`;
  return (
    <span className={'badge b-' + b.kind} title={title}>
      <i aria-hidden />{b.label}
    </span>
  );
}
