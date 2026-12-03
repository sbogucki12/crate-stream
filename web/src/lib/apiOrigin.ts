/**
 * Validates the user-entered server URL. Mirrors `USER_API_SOURCES` in
 * web/csp.ts: HTTPS anywhere, or plain HTTP on loopback only. Anything else
 * would either be blocked by the CSP or send the bearer token in cleartext.
 */
// No IPv6 [::1]: CSP host-sources can't express it, so the browser would block it.
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1']);

export type OriginCheck = { ok: true; origin: string } | { ok: false; reason: string };

export function normaliseApiOrigin(input: string): OriginCheck {
  const raw = input.trim();
  if (!raw) return { ok: false, reason: 'Enter your server URL.' };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: 'That is not a valid URL. Include the scheme, e.g. https://' };
  }
  if (url.username || url.password) return { ok: false, reason: 'Do not put credentials in the URL. Use the token field.' };
  if (url.protocol === 'https:') return { ok: true, origin: url.origin };
  if (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname)) return { ok: true, origin: url.origin };
  if (url.protocol === 'http:') {
    return { ok: false, reason: 'Plain HTTP is only allowed for localhost. Use HTTPS (e.g. Tailscale Serve) so your token is encrypted.' };
  }
  return { ok: false, reason: 'Use an https:// (or http://localhost) URL.' };
}
