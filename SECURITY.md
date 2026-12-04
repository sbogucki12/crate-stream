# Security Policy

crate-stream is a **single-user, self-hosted** music server and PWA. It was designed on the assumption that it will face hostile input, because file servers usually do. This document covers the intended deployment, what the threat model does and doesn't defend against, and how to report a vulnerability.

The full threat model lives in [`ARCHITECTURE.md`](./ARCHITECTURE.md) §2.

## Supported versions

Only the latest commit on `main` is supported. There are no release branches, and fixes land on `main`.

## Intended deployment

| Component | Intended posture |
| --- | --- |
| **API server** (`server/`) | Runs on hardware you own and binds to `127.0.0.1` (the default). Remote access goes through **Tailscale Serve**: HTTPS, tailnet-only, **no router port open, nothing exposed to the public internet**. |
| **PWA** (`web/`) | Static files on any HTTPS host (the reference deployment is Netlify) with the headers generated from `web/csp.ts`. It holds no secrets. The user enters the server URL and token at runtime. |
| **Explainer site** (`explainer_site/`) | Static HTML/CSS/JS under `default-src 'none'`. It makes no network requests and has no third-party content. |
| **Music library** | Read-only to the server. It never writes, renames or retags a file. |

**Do not** expose the API directly to the public internet, run it over plain HTTP off `localhost`, or set `HOST=0.0.0.0` without an HTTPS front end. In each case the bearer token would cross a network in cleartext, or the server would be reachable by anyone.

## Security model at a glance

- **Path traversal:** every file open goes through a filesystem jail (`server/src/security/pathJail.ts`). It does lexical rejection (`..`, absolute, drive, UNC and device paths, NUL and control characters, NTFS streams), then a `path.relative` containment check (no prefix bugs), then `realpath` plus a second check (symlink and junction escapes). The jail re-runs on **every** stream request. It never percent-decodes.
- **Authentication:** `Authorization: Bearer <API_TOKEN>` (at least 32 characters, placeholder values refused at boot). The comparison is constant-time over SHA-256 digests.
- **Audio playback:** `<audio>` can't send headers, so it uses short-lived **HMAC-SHA256 stream tickets**. The key is derived with HKDF from the token, and each ticket is bound to one track id and its expiry. Lifetime is 10–60 minutes, with a hard cap enforced on verify. Tickets can't unlock any other route.
- **Rate limiting:** applied before authentication is checked, so failed tokens and forged tickets count against the budget (regression-tested).
- **CORS:** exactly one configured origin, exact match. Wildcards, paths, `null` and non-HTTP schemes are refused at boot.
- **Headers:** the API sends `default-src 'none'` CSP, `nosniff`, HSTS and `Referrer-Policy: no-referrer`. `Cross-Origin-Resource-Policy` is `same-origin` everywhere except authenticated audio streams. Both sites send strict CSP, `X-Frame-Options: DENY`, COOP, HSTS and a restrictive `Permissions-Policy`.
- **Leakage:** responses never contain filesystem paths, stack traces or library internals. Bearer tokens and ticket signatures are redacted from every log line.
- **Browser:** the PWA's CSP is `script-src 'self'` with no inline code. Tag text is rendered by React (escaped). The service worker caches only the same-origin app shell, never API responses or stream URLs.
- **Repo hygiene:** `npm run check:secrets` fails on personal paths, private and Tailscale IPs, MagicDNS hostnames, emails and secret-shaped strings. GitHub Secret Protection and Push Protection are enabled.

## Accepted residual risks

These are deliberate trade-offs for a single-user, tailnet-only deployment:

1. **The token lives in `localStorage`.** Any script running on the PWA origin could read it, so the strict CSP carries this risk. Rotating `API_TOKEN` revokes it and every outstanding ticket.
2. **Stream tickets are bearer URLs.** Anyone who obtains one can stream that one track until it expires. There is no per-ticket revocation.
3. **TOCTOU in the jail.** Someone with write access to the library could swap a file for a symlink between the check and the open. Keep the library read-only to untrusted accounts.
4. **Rate limits are per client IP.** Behind Tailscale Serve, every request appears to come from loopback, so all of your devices share one budget. That's acceptable for one user, and the limits leave generous headroom for seeking and skipping.
5. **No accounts, roles or audit trail.** It is a single-user server by design.

**Verification status:** playback, seeking, lock-screen and Bluetooth controls, Shuffle/Repeat and mid-track filter changes have been verified on a real Pixel 10 Pro over Tailscale Serve. **Deferred:** a 10-minute Repeat One live soak across a stream-ticket expiry. The recovery path is covered by analysis and by an earlier 401-recovery test, but it hasn't been run live end to end.

## Reporting a vulnerability

Please report security issues **privately**. Don't open a public issue or pull request.

1. Go to the repository's **Security** tab and choose **Report a vulnerability** (GitHub private vulnerability reporting).
2. Include the affected component (`server/`, `web/`, `explainer_site/`), the steps to reproduce, and the impact you expect.
3. Never include real credentials, tokens, hostnames or personal library details in a report. Use synthetic data.

This is a personal project maintained by one person. Reports are handled on a best-effort basis: an acknowledgement is the goal within a week, and a fix or mitigation as soon as practical after that. Good-faith research against **your own** deployment is welcome. Please don't test against anyone else's server or tailnet.

### In scope

Path traversal or file disclosure, authentication or ticket bypass, CORS or CSP weaknesses, token or ticket leakage (logs, URLs, caches), and XSS in the PWA or explainer site.

### Out of scope

Findings that need the attacker to already hold the API token or a valid ticket, or to have write access to the music library or the host. Also out of scope: deployments that ignore the posture above (for example, a public plain-HTTP server), and denial of service by an authenticated user against their own server.
