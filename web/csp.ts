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

export interface CspOptions {
  /** Origin of the crate-stream API, e.g. http://localhost:4000. */
  apiOrigin: string;
  /** Dev-server mode: allows HMR websocket + React Refresh inline preamble. */
  dev?: boolean;
}

export function buildCsp({ apiOrigin, dev = false }: CspOptions): string {
  const origin = new URL(apiOrigin).origin; // normalise & validate
  const directives: Record<string, string[]> = {
    'default-src': ["'self'"],
    // Dev only: @vitejs/plugin-react injects an inline React Refresh preamble.
    'script-src': dev ? ["'self'", "'unsafe-inline'"] : ["'self'"],
    'style-src': ["'self'"],
    'img-src': ["'self'", 'data:', 'blob:'],
    'font-src': ["'self'"],
    // Audio is streamed straight from the API.
    'media-src': ["'self'", origin, 'blob:'],
    // Dev only: Vite's HMR websocket.
    'connect-src': dev ? ["'self'", origin, 'ws:', 'wss:'] : ["'self'", origin],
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
