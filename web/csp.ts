/**
 * Content-Security-Policy for the PWA — single source of truth.
 *
 * WHY: CSP is the main browser-side defence against XSS. If an attacker
 * manages to inject markup (say, via a malicious ID3 tag rendered in the UI),
 * a strict CSP stops it from loading scripts or exfiltrating data — critical
 * because the page holds an API token.
 *
 * PARITY: `vite preview` serves exactly the production policy, so
 * `npm run build && npm run preview` reproduces what users get. Whatever
 * host serves `dist/` in production must send these same headers
 * (see ARCHITECTURE.md). The dev server needs two documented relaxations
 * for Hot Module Replacement only.
 */

/**
 * API origins the PWA may talk to, beyond the build-time default.
 *
 * WHY: the server URL is chosen by the user at runtime (Connect screen) and
 * stored in localStorage, so the CSP can't name it in advance. We allow:
 *   - `https:`: any TLS origin (Tailscale Serve `*.ts.net`, a reverse proxy…).
 *   - loopback over plain HTTP, on any port: a server on the same machine.
 *     (IPv6 `[::1]` is omitted: CSP host-sources can't express IPv6
 *     literals, and Chrome logs an error and ignores them.)
 * Plain-HTTP LAN or public hosts are deliberately NOT allowed: the bearer
 * token would cross the network in cleartext. The Connect screen enforces the
 * same rule (`isAllowedApiOrigin` in src/lib/apiOrigin.ts) so users get a clear
 * message instead of a silent CSP block.
 *
 * This only widens `connect-src` and `media-src` (where data may be fetched
 * from). `script-src` stays `'self'` with no `'unsafe-inline'`, so injected
 * markup still can't run code, which is what actually protects the token.
 */
export const USER_API_SOURCES: readonly string[] = [
  'https:',
  'http://localhost:*',
  'http://127.0.0.1:*',
];

/**
 * Powerful features the PWA never uses, disabled for this page and any frame.
 * Audio playback, Media Session and install need no permission here.
 *
 * Deliberately NOT listed: `interest-cohort` (FLoC) and `browsing-topics`
 * (Topics). Both APIs are retired; current Chrome reports them as
 * "Unrecognized feature" console warnings, so they would add noise and
 * protect nothing. Every feature below is recognized (verified in headless Chrome).
 */
export const PERMISSIONS_POLICY = [
  'camera=()',
  'microphone=()',
  'geolocation=()',
  'payment=()',
  'usb=()',
  'serial=()',
  'hid=()',
  'bluetooth=()',
  'midi=()',
  'display-capture=()',
].join(', ');

/** Build-time API origin when `VITE_API_ORIGIN` is unset. */
export const DEFAULT_API_ORIGIN = 'http://localhost:4000';

/**
 * HSTS for HTTPS hosts only (Netlify, Tailscale Serve). Not sent by
 * `vite preview`: browsers ignore HSTS over plain-HTTP localhost anyway.
 */
export const HSTS = 'max-age=31536000; includeSubDomains';

export interface CspOptions {
  /** Default origin of the crate-stream API, e.g. http://localhost:4000. */
  apiOrigin: string;
  /** Dev-server mode: allows HMR websocket + React Refresh inline preamble. */
  dev?: boolean;
}

export function buildCsp({ apiOrigin, dev = false }: CspOptions): string {
  const origin = new URL(apiOrigin).origin; // normalise & validate
  const apiSources = [...new Set([origin, ...USER_API_SOURCES])];
  const directives: Record<string, string[]> = {
    'default-src': ["'self'"],
    // Dev only: @vitejs/plugin-react injects an inline React Refresh preamble.
    'script-src': dev ? ["'self'", "'unsafe-inline'"] : ["'self'"],
    'style-src': ["'self'"],
    'img-src': ["'self'", 'data:', 'blob:'],
    'font-src': ["'self'"],
    // Audio is streamed straight from the (user-chosen) API; blob: is the
    // demo crate's locally synthesised tones.
    'media-src': ["'self'", ...apiSources, 'blob:'],
    // Dev only: Vite's HMR websocket.
    'connect-src': dev ? ["'self'", ...apiSources, 'ws:', 'wss:'] : ["'self'", ...apiSources],
    'manifest-src': ["'self'"],
    'worker-src': ["'self'"],
    'object-src': ["'none'"],
    // No <base> and no real form submissions (the Connect form is handled in
    // JS with preventDefault), so neither needs any source at all.
    'base-uri': ["'none'"],
    'form-action': ["'none'"],
    'frame-ancestors': ["'none'"],
  };
  return Object.entries(directives)
    .map(([name, values]) => `${name} ${values.join(' ')}`)
    .join('; ');
}

/** Full set of security headers served alongside the CSP. */
export function securityHeaders(opts: CspOptions): Record<string, string> {
  return {
    'Content-Security-Policy': buildCsp(opts),
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Permissions-Policy': PERMISSIONS_POLICY,
  };
}

/** Production headers for a deployed HTTPS host: the preview policy + HSTS. */
export function productionHostHeaders(apiOrigin: string = DEFAULT_API_ORIGIN): Record<string, string> {
  return { ...securityHeaders({ apiOrigin }), 'Strict-Transport-Security': HSTS };
}

/**
 * Netlify `_headers` file contents (web/public/_headers, copied into dist/ by
 * Vite). Generated from this module so the deployed policy can't drift from
 * the one `vite preview` serves: regenerate with `npm run headers -w web`;
 * `web/test/headers.test.ts` fails if the committed file is stale.
 *
 * No `upgrade-insecure-requests`: it would rewrite a user's
 * `http://localhost` API calls to https and break local use, and it adds no
 * protection here: every same-origin resource is already HTTPS, and
 * connect-src/media-src only allow `https:` plus loopback.
 */
export function renderNetlifyHeaders(apiOrigin: string = DEFAULT_API_ORIGIN): string {
  const lines = [
    '# GENERATED from web/csp.ts by `npm run headers -w web`. Do not edit by hand:',
    '# web/test/headers.test.ts fails if this file drifts from csp.ts.',
    '/*',
    ...Object.entries(productionHostHeaders(apiOrigin)).map(([name, value]) => `  ${name}: ${value}`),
  ];
  return `${lines.join('\n')}\n`;
}
