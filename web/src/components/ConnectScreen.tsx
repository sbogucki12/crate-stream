import { useId, useState, type FormEvent } from 'react';
import { ApiRequestError, probeConnection } from '../lib/api';
import { normaliseApiOrigin } from '../lib/apiOrigin';
import { clearConnection, loadServerUrl, saveConnection, type Connection } from '../lib/storage';
import { Brand } from './Brand';

interface Props {
  onConnected(conn: Connection): void;
  onDemo(): void;
  /** Shown when we were bounced here (e.g. token rejected). */
  notice?: string | null;
}

const DEFAULT_SERVER = import.meta.env.VITE_API_ORIGIN ?? '';

export function ConnectScreen({ onConnected, onDemo, notice }: Props) {
  const ids = { url: useId(), token: useId(), help: useId() };
  const [serverUrl, setServerUrl] = useState(() => loadServerUrl() ?? DEFAULT_SERVER);
  const [token, setToken] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(notice ?? null);
  const [hasSaved, setHasSaved] = useState(() => loadServerUrl() !== null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const origin = normaliseApiOrigin(serverUrl);
    if (!origin.ok) return setMessage(origin.reason);
    if (token.trim().length < 16) return setMessage('Paste the full API token (at least 16 characters).');
    const conn = { serverUrl: origin.origin, token: token.trim() };
    setBusy(true);
    setMessage(null);
    try {
      await probeConnection(conn);
      saveConnection(conn);
      setToken('');
      onConnected(conn);
    } catch (err) {
      setMessage(
        err instanceof ApiRequestError && err.status === 401
          ? 'The server rejected that token.'
          : err instanceof Error
            ? err.message
            : 'Could not connect.',
      );
    } finally {
      setBusy(false);
    }
  }

  function clearSaved() {
    clearConnection({ forgetServer: true });
    setServerUrl(DEFAULT_SERVER);
    setToken('');
    setHasSaved(false);
    setMessage('Saved server URL and token removed from this device.');
  }

  return (
    <main className="connect">
      <header className="connect-head">
        <Brand />
        <h1>Your crate, in your pocket.</h1>
        <p className="muted">Connect to your own crate-stream server. Nothing is stored anywhere but this browser.</p>
      </header>

      <form className="card connect-form" onSubmit={submit} noValidate>
        <label htmlFor={ids.url}>Server URL</label>
        <input
          id={ids.url}
          type="url"
          inputMode="url"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          placeholder="https://your-pc.tailnet.ts.net"
          value={serverUrl}
          onChange={(e) => setServerUrl(e.target.value)}
          aria-describedby={ids.help}
        />
        <p id={ids.help} className="hint">
          HTTPS (e.g. Tailscale Serve), or <code>http://localhost</code> on this device.
        </p>

        <label htmlFor={ids.token}>API token</label>
        <div className="token-row">
          <input
            id={ids.token}
            type={showToken ? 'text' : 'password'}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            placeholder="Paste token"
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
          <button type="button" className="btn ghost" onClick={() => setShowToken((v) => !v)} aria-pressed={showToken}>
            {showToken ? 'Hide' : 'Show'}
          </button>
        </div>

        {message && (
          <p className="form-msg" role="alert">
            {message}
          </p>
        )}

        <button type="submit" className="btn primary block" disabled={busy}>
          {busy ? 'Connecting…' : 'Connect'}
        </button>
        {hasSaved && (
          <button type="button" className="btn danger block" onClick={clearSaved}>
            Disconnect / Clear saved token
          </button>
        )}
      </form>

      <section className="card demo-card" aria-labelledby="demo-h">
        <h2 id="demo-h">No server handy?</h2>
        <p className="muted">
          Browse 8 synthetic tracks with real filters and a working player. Tones are generated on this device; no network, no
          real music.
        </p>
        <button type="button" className="btn cyan block" onClick={onDemo}>
          Try Demo Crate
        </button>
      </section>
    </main>
  );
}
