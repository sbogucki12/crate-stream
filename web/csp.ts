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
    'base-uri': ["'self'"],
    'form-action': ["'self'"],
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
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  };
}
