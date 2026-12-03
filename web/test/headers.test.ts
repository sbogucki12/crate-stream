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

const FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public/_headers');
const raw = fs.readFileSync(FILE, 'utf8');

/** Minimal Netlify `_headers` parser: path line, then indented `Name: value`. */
function parse(text: string): Map<string, Record<string, string>> {
  const rules = new Map<string, Record<string, string>>();
  let current: Record<string, string> | null = null;
  for (const line of text.split('\n')) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    if (!/^\s/.test(line)) {
      current = {};
      rules.set(line.trim(), current);
      continue;
    }
    const i = line.indexOf(':');
    if (!current || i < 0) throw new Error(`Malformed _headers line: ${line}`);
    const name = line.slice(0, i).trim();
    if (name in current) throw new Error(`Duplicate header ${name}`);
    current[name] = line.slice(i + 1).trim();
  }
  return rules;
}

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
    expect(headers['Permissions-Policy']).toMatch(/camera=\(\)/);
    expect(headers['Strict-Transport-Security']).toBe(HSTS);
    expect(HSTS).toMatch(/max-age=31536000/);
  });

  it("keeps the strict production CSP: script-src 'self', no unsafe-*", () => {
    const csp = headers['Content-Security-Policy'] ?? '';
    expect(csp).toMatch(/(^|; )script-src 'self'(;|$)/);
    expect(csp).toMatch(/(^|; )style-src 'self'(;|$)/);
    expect(csp).toMatch(/(^|; )frame-ancestors 'none'(;|$)/);
    expect(csp).not.toMatch(/unsafe-(inline|eval)|ws:|wss:/);
    // Would break http://localhost API use from an https-hosted PWA.
    expect(csp).not.toContain('upgrade-insecure-requests');
  });
});
