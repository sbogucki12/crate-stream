/**
 * Guards web/public/_headers (served by Netlify) against drifting from
 * web/csp.ts (served by `vite preview`). Fix a failure with:
 *   npm run headers -w web
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DEFAULT_API_ORIGIN, HSTS, productionHostHeaders, renderNetlifyHeaders, securityHeaders } from '../csp';
import { parseHeaders as parse } from './helpers/parseHeaders';

const FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public/_headers');
const raw = fs.readFileSync(FILE, 'utf8');

describe('web/public/_headers', () => {
  it('is byte-for-byte what csp.ts generates (run `npm run headers -w web` to fix)', () => {
    expect(raw).toBe(renderNetlifyHeaders());
  });

  it('uses LF line endings and a single catch-all rule', () => {
    expect(raw).not.toContain('\r');
    expect([...parse(raw).keys()]).toEqual(['/*']);
  });

  const headers = parse(raw).get('/*') ?? {};

  it('carries every header vite preview sends, with identical values', () => {
    for (const [name, value] of Object.entries(securityHeaders({ apiOrigin: DEFAULT_API_ORIGIN }))) {
      expect(headers[name], name).toBe(value);
    }
    expect(headers).toEqual(productionHostHeaders());
  });

  it('has the required hardening headers', () => {
    expect(headers['X-Content-Type-Options']).toBe('nosniff');
    expect(headers['X-Frame-Options']).toBe('DENY');
    expect(headers['Referrer-Policy']).toBe('no-referrer');
    expect(headers['Cross-Origin-Opener-Policy']).toBe('same-origin');
    for (const f of ['camera', 'microphone', 'geolocation', 'payment', 'usb', 'serial', 'hid', 'bluetooth', 'midi', 'display-capture']) {
      expect(headers['Permissions-Policy']).toContain(`${f}=()`);
    }
    // Retired APIs: Chrome logs "Unrecognized feature" for these.
    expect(headers['Permissions-Policy']).not.toMatch(/interest-cohort|browsing-topics/);
    // Never restrict what the player needs.
    expect(headers['Permissions-Policy']).not.toMatch(/autoplay|encrypted-media|fullscreen/);
    expect(headers['Strict-Transport-Security']).toBe(HSTS);
    expect(HSTS).toBe('max-age=31536000; includeSubDomains');
  });

  it("keeps the strict production CSP: script-src 'self', no unsafe-*", () => {
    const csp = headers['Content-Security-Policy'] ?? '';
    expect(csp).toMatch(/(^|; )script-src 'self'(;|$)/);
    expect(csp).toMatch(/(^|; )style-src 'self'(;|$)/);
    expect(csp).toMatch(/(^|; )frame-ancestors 'none'(;|$)/);
    expect(csp).toMatch(/(^|; )object-src 'none'(;|$)/);
    expect(csp).toMatch(/(^|; )base-uri 'none'(;|$)/);
    expect(csp).toMatch(/(^|; )form-action 'none'(;|$)/);
    expect(csp).not.toMatch(/unsafe-(inline|eval)|ws:|wss:/);
    // Would break http://localhost API use from an https-hosted PWA.
    expect(csp).not.toContain('upgrade-insecure-requests');
  });
});
