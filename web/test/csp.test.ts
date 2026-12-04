import { describe, expect, it } from 'vitest';
import { buildCsp, securityHeaders } from '../csp';

const parse = (csp: string) =>
  Object.fromEntries(csp.split('; ').map((d) => {
    const [name, ...values] = d.split(' ');
    return [name, values];
  })) as Record<string, string[]>;

describe('production CSP', () => {
  const csp = parse(buildCsp({ apiOrigin: 'http://localhost:4000' }));

  it("keeps script-src and style-src at 'self' with no unsafe-* anywhere", () => {
    expect(csp['script-src']).toEqual(["'self'"]);
    expect(csp['style-src']).toEqual(["'self'"]);
    expect(buildCsp({ apiOrigin: 'http://localhost:4000' })).not.toMatch(/unsafe-(inline|eval)/);
  });

  it('allows user-configured HTTPS and loopback API origins for fetch and audio only', () => {
    for (const dir of ['connect-src', 'media-src']) {
      expect(csp[dir]).toEqual(expect.arrayContaining(["'self'", 'https:', 'http://localhost:*', 'http://127.0.0.1:*']));
      expect(csp[dir]).not.toContain('http:');
      expect(csp[dir]).not.toContain('*');
      // Chrome rejects IPv6 literals in host-sources (logs a console error).
      expect(csp[dir]!.some((s) => s.includes('['))).toBe(false);
    }
    expect(csp['media-src']).toContain('blob:'); // demo tones
    expect(csp['script-src']).not.toContain('https:');
  });

  it('still includes an explicit non-loopback default origin', () => {
    const c = parse(buildCsp({ apiOrigin: 'https://music.example.ts.net/some/path' }));
    expect(c['connect-src']).toContain('https://music.example.ts.net');
  });

  it('locks down framing, objects, base and forms', () => {
    expect(csp['frame-ancestors']).toEqual(["'none'"]);
    expect(csp['object-src']).toEqual(["'none'"]);
    expect(csp['base-uri']).toEqual(["'none'"]);
    expect(csp['form-action']).toEqual(["'none'"]);
    expect(csp['object-src']).toEqual(["'none'"]);
    expect(csp['frame-ancestors']).toEqual(["'none'"]);
  });

  it('only relaxes script-src in dev mode', () => {
    expect(parse(buildCsp({ apiOrigin: 'http://localhost:4000', dev: true }))['script-src']).toContain("'unsafe-inline'");
    expect(securityHeaders({ apiOrigin: 'http://localhost:4000' })['Content-Security-Policy']).not.toContain('unsafe-inline');
  });
});
