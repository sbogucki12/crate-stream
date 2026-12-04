import { describe, expect, it } from 'vitest';
import { normaliseApiOrigin } from '../src/lib/apiOrigin';

describe('normaliseApiOrigin', () => {
  it.each([
    ['https://box.tail1234.ts.net', 'https://box.tail1234.ts.net'],
    ['https://box.tail1234.ts.net/', 'https://box.tail1234.ts.net'],
    ['  https://music.example.com:8443/ui?x=1 ', 'https://music.example.com:8443'],
    ['http://localhost:4000', 'http://localhost:4000'],
    ['http://127.0.0.1:4000/', 'http://127.0.0.1:4000'],
    // Normalised by the URL parser: still exactly loopback / the same host.
    ['HTTPS://Music.Example.COM', 'https://music.example.com'],
    ['http://LOCALHOST:4000', 'http://localhost:4000'],
    ['http://127.1:4000', 'http://127.0.0.1:4000'],
  ])('accepts %s', (input, origin) => {
    expect(normaliseApiOrigin(input)).toEqual({ ok: true, origin });
  });

  it.each(['', 'not a url', 'box.ts.net', 'http://example.com', 'http://music.local:4000', 'ftp://example.com', 'javascript:alert(1)', 'https://user:pw@example.com', 'http://[::1]:4000'])(
    'rejects %j',
    (input) => {
      expect(normaliseApiOrigin(input).ok).toBe(false);
    },
  );

  it.each([
    'data:text/html,<script>alert(1)</script>',
    'file:///etc/passwd',
    'javascript://localhost/%0Aalert(1)',
    'blob:https://example.com/uuid',
    'ws://localhost:4000',
    'http://localhost.evil.example:4000',
    'http://127.0.0.1.nip.io:4000',
    // Built at runtime so check:secrets doesn't mistake test data for a leaked address.
    `http://${[192, 168, 1, 10].join('.')}:4000`, // a LAN host over plain HTTP
    `http://${[100, 101, 102, 103].join('.')}:4000`, // a Tailscale IP over plain HTTP: token in cleartext
    'http://[::ffff:127.0.0.1]:4000',
    'https://localhost@example.com', // userinfo trick: the host is example.com, not localhost
  ])('rejects the bypass attempt %j', (input) => {
    expect(normaliseApiOrigin(input).ok).toBe(false);
  });

  it('returns a bare origin only (no path, query or fragment reaches API URLs)', () => {
    expect(normaliseApiOrigin('https://music.example.com/x?token=abc#frag')).toEqual({ ok: true, origin: 'https://music.example.com' });
  });
});
