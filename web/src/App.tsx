/**
 * Top-level routing: Connect screen ↔ crate (live server or demo).
 * Credentials come only from the user (Connect form → localStorage); the
 * bundle contains no secrets.
 */
import { useCallback, useState } from 'react';
import { ConnectScreen } from './components/ConnectScreen';
import { CrateScreen, type Session } from './components/CrateScreen';
import { clearConnection, loadConnection } from './lib/storage';

export function App() {
  const [session, setSession] = useState<Session | null>(() => {
    const conn = loadConnection();
    return conn ? { kind: 'live', conn } : null;
  });
  const [notice, setNotice] = useState<string | null>(null);

  const exit = useCallback(
    (reason?: string) => {
      // Leaving a live session (Disconnect or token rejected) drops the token.
      if (session?.kind === 'live') clearConnection();
      setSession(null);
      setNotice(reason ?? null);
    },
    [session],
  );

  if (!session) {
    return (
      <ConnectScreen
        key={notice ?? ''}
        notice={notice}
        onConnected={(conn) => setSession({ kind: 'live', conn })}
        onDemo={() => setSession({ kind: 'demo' })}
      />
    );
  }
  return <CrateScreen session={session} onExit={exit} />;
}
