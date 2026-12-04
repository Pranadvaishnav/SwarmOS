/** Redact error text before it reaches room-visible logs / payment events (RPC URLs often carry API keys). */
export function safeErr(e: unknown, max = 160): string {
  const raw = e instanceof Error ? e.message : String(e);
  const first = raw.split('\n')[0] ?? '';
  return first
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '[url]')
    .replace(/\b(api[_-]?key|key|token|secret|authorization)\s*[=:]\s*(?:bearer\s+)?\S+/gi, '$1=[redacted]')
    .replace(/\bbearer\s+\S+/gi, 'bearer [redacted]')
    .slice(0, max);
}
