import { useEffect, useRef } from 'react';
import type { AgentLogLine } from '@swarmos/shared';

export function AgentLog({ lines }: { lines: AgentLogLine[] }) {
  const ref = useRef<HTMLOListElement>(null);
  useEffect(() => { const e = ref.current; if (e) e.scrollTop = e.scrollHeight; }, [lines.length]);
  return (
    <section className="panel" aria-labelledby="h-log">
      <h2 id="h-log">Agent log</h2>
      {lines.length === 0 && <p className="empty-line">The agent&apos;s reasoning will stream here.</p>}
      <ol className="log" ref={ref} role="log" aria-live="polite" aria-relevant="additions" tabIndex={0} aria-label="Agent log">
        {lines.map((l, i) => (
          <li key={i} className={'k-' + l.kind}>
            <time className="mono">{new Date(l.t).toLocaleTimeString([], { hour12: false })}</time>
            <b className="kind mono">{l.kind}</b>
            <span>{l.text}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
