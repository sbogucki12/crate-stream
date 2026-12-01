/**
 * Placeholder shell. The real UI (library browser, player, auth flow) is
 * Milestone 2. For now this proves the build, the CSP (no inline scripts or
 * styles), and connectivity to the API's public health probe.
 */
import { useEffect, useState } from 'react';
import type { HealthResponse } from '@crate-stream/shared';

const API_ORIGIN = import.meta.env.VITE_API_ORIGIN ?? 'http://localhost:4000';

type Status = 'checking' | 'ok' | 'unreachable';

export function App() {
  const [status, setStatus] = useState<Status>('checking');

  useEffect(() => {
    const controller = new AbortController();
    fetch(`${API_ORIGIN}/api/health`, { signal: controller.signal })
      .then((res) => (res.ok ? (res.json() as Promise<HealthResponse>) : Promise.reject(new Error(String(res.status)))))
      .then((body) => setStatus(body.status === 'ok' ? 'ok' : 'unreachable'))
      .catch(() => {
        if (!controller.signal.aborted) setStatus('unreachable');
      });
    return () => controller.abort();
  }, []);

  return (
    <main className="shell">
      <h1>crate-stream</h1>
      <p className="tagline">Your crate, streamed. UI coming in Milestone 2.</p>
      <p className={`status status-${status}`}>
        API: {status === 'checking' ? 'checking…' : status === 'ok' ? 'online' : 'unreachable'}
      </p>
    </main>
  );
}
