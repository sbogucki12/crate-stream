/**
 * explainer_site/_headers (crate-stream.netlify.app). It replaced the root
 * netlify.toml, which Netlify also applied to the PWA site in this monorepo.
 * Expected values are pinned exactly, so no edit can silently weaken the
 * policy. (IOC tightened Permissions-Policy beyond the netlify.toml original.)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseHeaders } from './helpers/parseHeaders';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const raw = fs.readFileSync(path.join(REPO, 'explainer_site/_headers'), 'utf8');
const rules = parseHeaders(raw);

const EXPECTED_SECURITY = {
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'none'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; upgrade-insecure-requests",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), hid=(), bluetooth=(), midi=(), display-capture=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
};
const ASSET_CACHE = { 'Cache-Control': 'public, max-age=3600, must-revalidate' };

describe('explainer_site/_headers', () => {
  it('serves exactly the pinned security headers on every path', () => {
    expect(rules.get('/*')).toEqual(EXPECTED_SECURITY);
  });

  it("keeps the strictest CSP: default-src 'none', no unsafe-*, no network access", () => {
    const csp = rules.get('/*')?.['Content-Security-Policy'] ?? '';
    expect(csp).toMatch(/^default-src 'none';/);
    expect(csp).toContain("connect-src 'none'");
    expect(csp).not.toMatch(/unsafe-(inline|eval)/);
  });

  it('keeps the revalidating cache rules for the stylesheet and script', () => {
    expect(rules.get('/styles.css')).toEqual(ASSET_CACHE);
    expect(rules.get('/app.js')).toEqual(ASSET_CACHE);
    expect([...rules.keys()].sort()).toEqual(['/*', '/app.js', '/styles.css']);
  });

  it('cache rules target files that exist and are referenced by the page', () => {
    const html = fs.readFileSync(path.join(REPO, 'explainer_site/index.html'), 'utf8');
    for (const file of ['styles.css', 'app.js']) {
      expect(fs.existsSync(path.join(REPO, 'explainer_site', file))).toBe(true);
      expect(html).toContain(`"${file}"`);
    }
  });

  it('uses LF line endings', () => {
    expect(raw).not.toContain('\r');
  });
});

describe('monorepo deploy layout', () => {
  it('has no root netlify.toml (Netlify would apply it to BOTH sites)', () => {
    expect(fs.existsSync(path.join(REPO, 'netlify.toml'))).toBe(false);
  });

  it('each site ships its own _headers', () => {
    expect(fs.existsSync(path.join(REPO, 'explainer_site/_headers'))).toBe(true);
    expect(fs.existsSync(path.join(REPO, 'web/public/_headers'))).toBe(true);
  });
});
