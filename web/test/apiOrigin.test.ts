import { describe, expect, it } from 'vitest';
import { normaliseApiOrigin } from '../src/lib/apiOrigin';

describe('normaliseApiOrigin', () => {
  it.each([
    ['https://box.tail1234.ts.net', 'https://box.tail1234.ts.net'],
    ['https://box.tail1234.ts.net/', 'https://box.tail1234.ts.net'],
    ['  https://music.example.com:8443/ui?x=1 ', 'https://music.example.com:8443'],
    ['http://localhost:4000', 'http://localhost:4000'],
    ['http://127.0.0.1:4000/', 'http://127.0.0.1:4000'],
  ])('accepts %s', (input, origin) => {
    expect(normaliseApiOrigin(input)).toEqual({ ok: true, origin });
  });

  it.each(['', 'not a url', 'box.ts.net', 'http://example.com', 'http://music.local:4000', 'ftp://example.com', 'javascript:alert(1)', 'https://user:pw@example.com', 'http://[::1]:4000'])(
    'rejects %j',
    (input) => {
      expect(normaliseApiOrigin(input).ok).toBe(false);
    },
  );
});
