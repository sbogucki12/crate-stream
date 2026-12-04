# crate-stream — Session Manifest

> Hand-off document between work sessions (human, Gemini, Claude Code). Read this first.

**Last updated:** 2026-12-03
**Current milestone:** 🚀 **IOC (Initial Operating Capability) COMPLETE** (2026-12-03): public-launch security audit and hardening pass done (see *IOC security audit* below and [`SECURITY.md`](./SECURITY.md)); awaiting owner review before commit. ✅ M0 + M1 complete, human-verified, and public. ✅ **Milestone 2 (M2A + M2B + M2C) COMPLETE** and verified by the owner on a **Pixel 10 Pro**: real-track playback and seeking from the Netlify PWA to the API over Tailscale Serve (2026-12-03). 🚧 **Milestone 3 in progress:** ✅ **M3A (Shuffle & Repeat)** complete locally (not pushed; awaiting the owner's Pixel test).

**Public surfaces:**
- **Source:** https://github.com/sbogucki12/crate-stream. Public. Milestone 1 pushed; local `main` was in sync with `origin/main` when checked on 2026-12-01. **Secret Protection and Push Protection are enabled** (confirmed by the owner; these settings are only visible to repo admins, so the assistant couldn't read them).
- **Explainer site:** https://crate-stream.netlify.app. Live and auto-deployed from `main` (publish dir `explainer_site`, set in the Netlify UI; headers from `explainer_site/_headers`). On 2026-12-01 it returned HTTP 200 with the production headers: CSP `default-src 'none'` (no `'unsafe-inline'`), `X-Frame-Options: DENY`, `nosniff`, `no-referrer`.
- **PWA site:** https://crate-stream-app.netlify.app. A second, independent Netlify site from this repo: publish `web/dist`, build `npm run build -w shared && npm run build -w web`, headers from `web/public/_headers` (generated from `web/csp.ts`). The root `netlify.toml` was removed because Netlify applied it to this site too (ADR 31). *Not yet re-verified live after the change.*
- **Branding:** the site uses the public **BOGOODSKI** identity (DJ sets on TikTok, **BOGOODSKIRuns**) and links to https://bogoodski.dev and https://bogoodski.com. The legal name appears only in `LICENSE`.
**Next milestone:** M3: ~~(a) Shuffle & Repeat track controls in the UI, respecting the active Camelot/Energy filters~~ ✅ M3A; (b) offline OPFS / Cache API track pinning on the Pixel (**next**); (c) optional MSI background auto-start and final hardening.

**Roadmap** (mirrors the explainer site's tracker; keep both in sync):
- **M0 & M1:** Read-Only Indexer, Path Jail & Range Streaming. ✅ Complete
- **M2:** Signed Stream URLs, Pixel PWA & Zero-Trust Tunnel. ✅ Complete (verified on Pixel 10 Pro)
  - **M2A:** Short-lived HMAC signed stream tickets. ✅ Complete
  - **M2B:** Pixel-first DJ crate PWA. ✅ Complete
  - **M2C:** Tailscale Serve + Netlify PWA + real Pixel test. ✅ Complete
- **M3:** Shuffle & Repeat, Offline Pinning & Hardening. 🚧 In progress
  - **M3A:** Shuffle & Repeat, filter-aware queue. ✅ Complete (verified on Pixel 10 Pro; 10-min Repeat One soak deferred)
  - **M3B:** Offline OPFS / Cache API pinning. ⏭ Next
  - **M3C:** Optional MSI auto-start + final hardening. 🗓 Planned
- **IOC:** Public-launch security audit & hardening (both sites, API, PWA, repo hygiene). ✅ Complete (2026-12-03)

### End-of-milestone SOP
1. Update the **explainer site** tracker classes and telemetry strip (aggregate numbers only) in `explainer_site/index.html`.
2. Update this manifest's status table and ADR log, and the README if the structure changed.
3. Run `npm test`, `npm run typecheck`, `npm run build`, `npm run check:secrets`, `npm audit`.
4. Confirm `git status` shows no `.env`, `data/`, or audio files, then commit.

---

## Status

| Area | State | Evidence |
| --- | --- | --- |
| Monorepo scaffold (npm workspaces: `shared`, `server`, `web`) | ✅ | `npm install`, `npm run build` succeed |
| Governance docs (`README`, `ARCHITECTURE`, this file, `.env.example`, `.gitignore`) | ✅ | |
| Filesystem jail | ✅ | `server/test/pathJail.test.ts` |
| Mixed In Key parsing | ✅ | `server/test/mixedInKey.test.ts` |
| RFC 9110 Range parser | ✅ | `server/test/range.test.ts` |
| Read-only scanner → SQLite | ✅ | integration test indexes synthetic FLAC and MP3 |
| Bearer auth, CORS, Helmet, rate limiting | ✅ | integration tests |
| `/api/health`, `/api/tracks`, `/api/stats`, `/api/tracks/:id/stream` | ✅ | integration tests |
| **M2A:** HMAC-SHA256 stream tickets (`POST /api/tracks/:id/stream-ticket`; stream route accepts Bearer **or** `?exp=&sig=` bound to `:id`) | ✅ | `server/test/streamTicket.test.ts`; ticket suites in `stream.integration.test.ts` (206 with ticket and no Bearer; 401 for expired, tampered, wrong-track, other-secret and over-TTL tickets; tickets can't unlock other routes) |
| **M2A:** ticket query params redacted from request logs | ✅ | integration test captures real log output; mutation-checked (fails with the serializer removed) |
| Web PWA scaffold with strict CSP; `build` + `preview` parity | ✅ | `vite preview` verified serving the production CSP |
| **M2B:** duration-aware ticket TTL `min(3600, max(600, ceil(2 × durationSec)))` | ✅ | `ticketTtlForDuration` unit table (incl. NaN/∞/negative) + integration tests (420.5 s → 841, 5400 s → 3600, null → 600, short fixture → 600) |
| **M2B:** `getCompatibleCamelotKeys` in `shared/` (exact, ±1 with 12↔1 wrap, relative major/minor) | ✅ | `shared/test/camelot.test.ts`: `8A`, `1A`, `12B`, two-digit keys, symmetry over all 24 keys, 17 invalid inputs |
| **M2B:** PWA: Connect screen (URL + token in `localStorage` only, Disconnect / Clear), Try Demo Crate (8 synthetic tracks, Web Audio tones), crate browser (instant search, Camelot key + Harmonic Match, min energy, FLAC/MP3), sticky player (scrub, prev/next, **Remain** countdown), ticket auto-refresh, Media Session | ✅ | headless Chrome E2E (below); `web/test/*` |
| **M2B:** PWA CSP allows user-chosen `https:` / loopback API origins; `script-src 'self'` unchanged, zero `unsafe-inline` | ✅ | `web/test/csp.test.ts`; 0 CSP violations in E2E |
| **M2B:** installable PWA (manifest, 192/512 PNG + maskable + SVG icons, shell-only service worker) | ✅ | Chrome `Page.getInstallabilityErrors` → none; `Page.getAppManifest` → no errors |
| **M2C:** API over Tailscale Serve (HTTPS, tailnet-only, no router port) + PWA on Netlify; CORP `cross-origin` on the authenticated stream route only (ADR 32) | ✅ | Owner verified real-track playback and seeking on a Pixel 10 Pro (2026-12-03); CORP integration tests in `stream.integration.test.ts` |
| **M3A:** pure queue state machine (`web/src/lib/queue.ts`): Fisher–Yates with injected RNG, Shuffle anchoring, filter-aware rebuilds, Repeat `off`/`crate`/`one` | ✅ | `web/test/queue.test.ts` (35 incl. media session); mutation-checked (6 mutants, all caught) |
| **M3A:** Shuffle / Repeat controls (44 px targets, `aria-pressed`, distinct Repeat One glyph), prefs in `localStorage` with validation, Media Session Next/Previous through the same queue | ✅ | `web/test/playerBar.test.ts`, `playbackPrefs.test.ts`, `mediaSession.test.ts`; headless Chrome E2E (below) |
| **IOC:** auth moved to `preParsing` so rate limiting counts failed tokens and forged tickets | ✅ | `server/test/hardening.test.ts` (both brute-force tests fail with auth back on `onRequest`) |
| **IOC:** `ALLOWED_ORIGIN` rejects `*`, `null`, paths, non-HTTP schemes, lists | ✅ | `server/test/config.test.ts` (new; the 2 wildcard cases fail on the old `config.ts`) |
| **IOC:** no stack, path or SQL in 4xx/5xx; error logs redact tickets and token; no `X-Powered-By`/`Server`; encoded traversal rejected at the HTTP layer; body/query bounds; prototype-polluting query keys stripped | ✅ | `server/test/hardening.test.ts`, `pathJail.test.ts` (`C:\Music2` prefix, never percent-decodes) |
| **IOC:** PWA CSP `base-uri`/`form-action 'none'`; tighter `Permissions-Policy` on both sites | ✅ | `web/test/headers.test.ts`, `csp.test.ts`, `explainerHeaders.test.ts`; headless Chrome below |
| **IOC:** Server URL bypass attempts rejected; token only in the `Authorization` header and wiped on Disconnect; SW never intercepts API or stream URLs | ✅ | `web/test/apiOrigin.test.ts`, `tokenHygiene.test.ts`, `serviceWorker.test.ts` (runs the real `sw.js`; mutation-checked) |
| **IOC:** `check:secrets` catches Tailscale CGNAT IPs and MagicDNS hostnames; requires `SECURITY.md`, `ARCHITECTURE.md`, `manifest.md` | ✅ | tripwire file flagged; documented placeholders pass |
| `SECURITY.md` (posture, residual risks, private reporting) | ✅ | |
| Tests | ✅ **413 / 413 passing** (19 files: shared 28, server 262, web 123) | `npm test` |
| Real-library read-only smoke test | ✅ | `npm run scan:report` (in-memory index, terminal-only output) |
| MIT `LICENSE`, README narrative | ✅ | |
| `npm audit` | ✅ 0 vulnerabilities | |
| Secrets / hardcoded-path check | ✅ clean; covers `explainer_site/` (incl. `_headers`), `web/public/_headers`, `.gitattributes`, `LICENSE`, and fails if those stop being scanned | `npm run check:secrets` |
| `.gitattributes` (`* text=auto eol=lf`) | ✅ | repo already LF; `git add --renormalize .` produced no changes |
| Explainer site (`explainer_site/`) + headers (now `explainer_site/_headers`, previously root `netlify.toml`) | ✅ live | Headless Chrome at 1440px and 375px, served with the exact headers then parsed from `netlify.toml` (carried over verbatim; pinned by `web/test/explainerHeaders.test.ts`): 0 CSP violations, 0 console errors or warnings, 0 failed or missing assets, **0 third-party requests** (only `/`, `styles.css`, `app.js`, `favicon.svg`), 0 inline styles/scripts/handlers, no horizontal overflow. Re-verified after the BOGOODSKI rebrand. |
| GitHub push + Secret Protection / Push Protection | ✅ | Repo public; protections enabled by the owner |

### Milestone 1 verification (real library)

The owner's real collection (~4.2k tracks, ~99% 320 kbps MP3, the rest FLAC) was scanned **read-only** into an in-memory index. No files were modified and no index was written. Aggregate results only; no paths or track names are recorded here by design.

| Metric | Result |
| --- | --- |
| Tag parse errors | 0 |
| Skipped by jail / unreadable | 0 |
| BPM parsed | ~100% |
| Camelot key parsed | ~99%. *Every* file that carries any key data resolves; the remainder have no key tag at all (store-purchase comment only). |
| Energy parsed | ~98%. The remainder were never analysed by Mixed In Key. |
| Spot check | 5 sampled tracks' `key`/`energy` matched the owner's Mixed In Key tags (e.g. `7A`/7) |

The smoke test surfaced two real-world key formats beyond MIK comments, both now handled and unit-tested: Beatport musical keys (`Fmin`, `Gbmaj`) and Traktor **Open Key** (`4d` → `11B`).

**Blog highlight: `server/src/security/pathJail.ts`.** It's the clearest example of defense in depth in the codebase. (1) It *rejects* rather than sanitises: `..`, absolute/drive/UNC paths, NUL bytes, Win32 dot-space segments, NTFS streams. (2) It checks containment with `path.relative`, not `startsWith`, which avoids the `/music` vs `/music-evil` bug. (3) It canonicalises with `realpath` and re-checks, which catches symlink and junction escapes. (4) It runs again on *every* stream request, so even a tampered DB row can't escape (proven by an integration test). Against ~4.2k real files it rejected nothing legitimate.

### Milestone 2B verification (headless Chrome, Pixel width)

`npm run build && npm run preview -w web` plus the real API (`node server/dist/index.js`) against a **synthetic** library: three decodable FLACs generated at runtime with sine tones (one 10 minutes long, so seeks need real Range requests), a random throwaway token, and everything in a temp dir. Chrome 158 headless was driven over the DevTools protocol at **412×915 @2.625x, mobile + touch emulation**. **41 / 41 checks passed:**

| Area | Result |
| --- | --- |
| CSP / console / network | Preview sends the production CSP; **0 CSP violations**, **0 console errors or warnings** (other than the one `401` the harness forces on purpose), **0 third-party requests** |
| Layout | **0 px horizontal overflow** on the Connect, demo, demo + player, and live screens; top-bar items don't collide or wrap; every filter and row control is ≥ 44 px tall |
| PWA | Manifest has no errors; Chrome reports **no installability errors**; service worker registered |
| Server TTL (live) | 600 s track → `ttlSeconds` 1200; 30 s and 45 s tracks → 600 |
| Demo crate | 8 tracks; `8A` exact → 1; Harmonic `8A` → `7A 8A 8B 9A` (exact badge amber, compatible keys cyan); + FLAC → 2; energy ≥ 8 → 3; search; synthesized tone plays; Remain countdown; next track; Media Session metadata `8A · Energy 6 · 124 BPM · FLAC` |
| Live | Connect stores the token only in `localStorage`, with no cookies; one ticket mint, then the `<audio>` streams with `206`; a seek to 400 s issues `Range: bytes=…` → `206` and lands at 6:41; pause/resume updates Media Session `playbackState`; tapping the now-playing key badge → harmonic list |
| Ticket expiry | Page clock moved past `expiresAt`, then a seek: exactly **one** re-mint, position restored (2:31 after seeking to 150 s), still playing |
| 401 mid-listen | The harness answers the next stream Range request with `401`: exactly **one** quiet re-mint, resumes at 8:43 (seek target 520 s), **no error shown** |
| Disconnect | Token removed, server URL kept; "Clear saved token" also removes the URL |
| Logs | Server log grepped for the token and for `sig=` values: **0 hits** |

Two bugs were found and fixed during this run: (1) Chrome rejects `http://[::1]:*` as a CSP host-source and logs a console error, so IPv6 loopback was dropped from the CSP and the Connect validator, and a unit test now guards against it; (2) at 412 px the BOGOODSKI tag overlapped the server chip in the top bar, so the brand now stacks and a collision check was added.

*Not covered by this run:* a real Pixel device and HTTPS via Tailscale Serve. Both were then covered by the M2C real-device test below.

### Milestone 2C verification (real Pixel 10 Pro)

The owner rebuilt and restarted the server, then played and seeked **real tracks** on a Pixel 10 Pro: PWA from `crate-stream-app.netlify.app`, API via Tailscale Serve. The first attempt exposed the cross-site CORP bug (ADR 32; ARCHITECTURE §2.3.1), which the Netlify → `*.ts.net` topology hit and same-site `localhost` testing could not. After the fix, playback and seeking worked. No hostnames, track names or tokens are recorded here by design.

### Milestone 3A verification (headless Chrome, demo crate)

`npm run build`, then `vite preview` (production CSP), driven over the DevTools protocol at 412×915 @2.625x with mobile + touch emulation, then 360 and 320 px wide. **44 / 44 checks passed, three runs in a row:** defaults off/off; Shuffle ON mid-track keeps the same `src` and keeps playing; a shuffled pass of 8 visits all 8 once, then Next is disabled (Repeat off); Repeat crate wraps on natural `ended` to a *different* first track; Repeat One replays from 0:00 on `ended` with the **same source** (no re-mint), and manual Next/Previous still move; a Min Energy change mid-track doesn't interrupt playback and the next 6 Nexts stay inside the filter; a search narrowing to one track makes Next land on it; prefs persist across reload, and malformed stored values (`banana`, `forever`) fall back to off/off; Shuffle/Repeat are 44×44 and Prev/Next ≥ 50×50 at every width with no overlap or horizontal overflow; **0 CSP violations, 0 console errors/warnings, 0 third-party requests**.

One pre-existing bug was found and fixed: Previous read the element's `currentTime` while the next track's source was still resolving, which is the *old* track's time, so a quick Next → Previous could restart instead of going back. `prev()` now uses the last known position while a load is pending (E2E check added).

*Not covered by this run:* lock-screen / Bluetooth Next/Previous on a real device, which the owner later verified on the Pixel 10 Pro (below), and Repeat One on a live server across a ticket expiry (it uses the same proactive-refresh check as a seek; see ARCHITECTURE §5.1).

**Owner verification on the Pixel 10 Pro:** lock-screen and Bluetooth Next/Previous controls, and mid-track filter changes, all confirmed working. Only the 10-minute Repeat One live ticket-expiry soak is still deferred.

### IOC security audit (2026-12-03)

Scope: both Netlify sites' headers, the Fastify API, the PWA and service worker, the supply chain, and public-repo hygiene (including git history). The full report went to the owner; summary below.

**Findings fixed:**
1. **High: brute force was not rate-limited.** Auth ran as a plugin-level `onRequest` hook, which Fastify runs *before* `@fastify/rate-limit`'s route-level hook, so bad tokens and forged tickets were rejected without being counted. The old "rate limiting runs before auth" claim was false; the only test exercised the unauthenticated `/api/health`. Auth now runs at `preParsing` (ADR 36).
2. **Low: `ALLOWED_ORIGIN=https://*.ts.net` passed boot validation** (WHATWG `URL` accepts `*` in a hostname). It was harmless at runtime because CORS matching is exact, but it failed silently. It is now rejected, along with non-HTTP schemes. `config.ts` had no tests before this.
3. **Low: `check:secrets` missed Tailscale identifiers** (CGNAT `100.64/10` IPs, MagicDNS hostnames), which are the most likely leaks for this project.
4. **Hardening:** PWA `base-uri`/`form-action` went from `'self'` to `'none'`. `Permissions-Policy` now also disables serial, HID, Bluetooth, MIDI and display capture on both sites. `music-metadata` (it parses untrusted tags), `vite` and `@vitejs/plugin-react` got patch updates (lockfile only).

**Confirmed sound (now with explicit tests):** constant-time bearer and HMAC comparison with safe length handling; tickets bound to `trackId:exp` with a verify-time TTL cap; ticket and token redaction in access *and* 500-error logs; CORS exact-match with no wildcard, credentials or `null`; CORP `cross-origin` only on authenticated stream responses; generic error bodies; the path jail (symlinks, NUL, `..%2F`, UNC, `C:\Music2`); no `dangerouslySetInnerHTML`/`innerHTML`/`eval`/`Function`/`console.*` in client code; the service worker caches only the same-origin shell.

**Deliberate deviations from the audit brief:** (a) no `interest-cohort`/`browsing-topics` in `Permissions-Policy`: headless Chrome 158 reports both as "Unrecognized feature" (both APIs are retired), verified against a positive control. (b) No `upgrade-insecure-requests` on the PWA: it would break `http://localhost` API use and adds nothing when every allowed source is already `https:` or loopback. (c) The brief's `?ticket=` and `CORS_ORIGINS` are `?exp=&sig=` and `ALLOWED_ORIGIN` in this codebase; both were audited under their real names.

**Headless Chrome (both sites served with their real `_headers`): 16 / 16.** 0 CSP violations, 0 console errors/warnings/issues, 0 third-party requests; the Connect form rejects `javascript:` and never navigates under `form-action 'none'`; the token never appears in the URL or page text; demo playback and Media Session are unaffected.

**Deferred, not run:** the 10-minute **Repeat One live ticket-expiry soak test** on the Pixel (the code path is analysed in ARCHITECTURE §5.1, and the 401 recovery itself was E2E-tested in M2B). Everything else in M3A, including lock-screen/Bluetooth controls and mid-track filter changes, was verified by the owner on the Pixel 10 Pro.

**Owner actions recommended (outside the codebase):**
- ~~Commit email in public metadata~~: reviewed by the owner and accepted as is (see below).
- Enable **Private vulnerability reporting** in the repo's Security settings (`SECURITY.md` points to it).
- ~~Legal name outside `LICENSE`~~: replaced with BOGOODSKI in `README.md` and the reflection prompts; it now appears only in `LICENSE`.
- Commit email: the owner reviewed the exposure and chose to **keep** the current commit email and not rewrite history (accepted).

### Verification notes
- On Windows without Developer Mode, **file** symlinks can't be created, so `blocks file symlink escapes` returns early (vacuous pass) there. **Directory junctions** work without admin, so directory-link escape tests *did* run. On Linux/macOS every link test runs.
- Smoke test of the real entry point (`src/index.ts`): a weak token is refused at boot, `/api/health` returns 200, `/api/tracks` without a token returns 401 and with a token returns 200, and the token was not found in the server log.
- Toolchain: Node 25 works, but Vitest 5 officially supports Node 22/24/26 (EBADENGINE warning). `.nvmrc` pins 24 LTS.

## Architecture decisions (ADR log)

1. **npm workspaces** (pnpm was not installed). Swapping to pnpm later only touches the root manifest.
2. **Hand-rolled Range parser** instead of `@fastify/send`: small, fully tested, and security-relevant. Multi-range is deliberately ignored, which RFC 9110 allows.
3. **DB stores library-relative paths only.** The absolute path is rebuilt through the jail on every stream. The DB is portable and leaks no host layout.
4. **Track id = UUIDv8(sha256(relative path)).** Stable across rescans. An identifier, not a secret.
5. **Jail rejects, never sanitises.** Inputs containing `..`, drive letters, UNC paths, NUL, or ADS colons are refused outright.
6. **`/` and `\` are both separators on every OS** inside the jail, so a DB moved between OSes can't smuggle traversal.
7. **Rate limiter runs before auth** so token-guessing is throttled.
8. **API CSP is `default-src 'none'`. PWA CSP has no inline scripts or styles in production.** The dev server alone gets HMR relaxations.
9. **Default bind `127.0.0.1`.** LAN exposure requires an explicit `HOST=0.0.0.0`.
10. **`shared` is a built TS project reference** (`tsc -b`), so the server compiles against real `.d.ts` files with no rootDir hacks.
11. **Test audio is synthesised at runtime** (`server/test/helpers/fixtures.ts`). No media is ever committed.
12. **Key-tag precedence:** Camelot (`7A`), then Open Key (`4d`), then musical (`Am`/`Fmin`), then the Camelot key inside the comment. Open Key is only accepted from the dedicated key tag, never from free-text comments, to avoid false positives.
13. **Smoke tests against real data use an in-memory DB** and print to the terminal only, so personal library details never touch disk or tracked files.
14. **License: MIT.**
15. **Explainer site is zero-framework static HTML/CSS/JS.** No build step, no third-party requests, external `app.js` only (progressive enhancement), and decorative SVGs pre-generated and inlined, so the Netlify CSP can be `default-src 'none'` with no `'unsafe-inline'`. Shipped ahead of M3 so it can grow every milestone.
16. **`.gitattributes` forces LF** for all text files on every OS. Audio and images are marked binary.
17. **Public branding = BOGOODSKI.** The explainer site uses the public persona, not the legal name. External links use `target="_blank" rel="noopener noreferrer"`. Outbound links are navigation only, so they add no network requests and need no CSP changes.
18. **Playback auth = short-lived signed stream tickets (M2A).** `POST /api/tracks/:id/stream-ticket` → `/api/tracks/:id/stream?exp=&sig=`, HMAC-SHA256 over `trackId:exp`, key = HKDF(API_TOKEN, salt `crate-stream:ticket:v1`), 600 s TTL (3600 s cap on sign and verify). Ticket URLs reuse the existing stream route (rather than a separate `/api/s/:id`) so there is one streaming code path; ticket auth is opt-in per route via `acceptsStreamTicket`. Bearer stays valid on the stream route for future `fetch()`-based offline pinning. See ARCHITECTURE §4.
19. **Ticket signer is a factory** (`createStreamTicketSigner(apiToken)`) rather than module-level state, so the derived key is never a global and tests can use independent keys.
20. **Log redaction is non-optional.** `buildApp` always applies the Authorization redaction and the `exp`/`sig` URL serializer on top of any caller-supplied logger options.
21. **Token storage = `localStorage`, user-entered (M2B).** Survives app restarts (essential for an installed PWA), with zero secrets in the bundle. Risk: any script on the origin can read it, so the defence is the strict `script-src 'self'` CSP with no inline code, plus React escaping tag text. Disconnect removes the token, and a `401` from the API removes it automatically. *Rejected:* memory-only (re-paste on every launch), and IndexedDB (same XSS exposure, more code).
22. **PWA CSP widens `connect-src`/`media-src` only, to `https:` + `http://localhost:*` + `http://127.0.0.1:*`.** The server URL is chosen at runtime, so it can't be named at build time. Plain-HTTP non-loopback hosts are excluded on purpose (the bearer token would travel in cleartext) and are also refused by the Connect screen. IPv6 `[::1]` is omitted because CSP can't express it. `script-src` stays `'self'`.
23. **Duration-aware ticket TTL:** `min(3600, max(600, ceil(2 × durationSec)))`. A paused or replayed extended mix doesn't strand the listener, and the 3600 s cap (already enforced at verify time) bounds exposure. Short tracks keep 600 s.
24. **Filtering is client-side.** The whole crate (~4.2k rows ≈ a few hundred KB JSON) loads once in pages of 500, so search and **Harmonic Match** (a multi-key OR the server API doesn't offer) are instant, with no network round-trip per keystroke. `content-visibility: auto` replaces a virtualisation library.
25. **Ticket refresh policy:** proactively re-mint when < 30 s remain *before* a resume or seek; reactively re-mint on a media `error` (a `401` surfaces only as a generic media error), at most twice in a row, restoring the last known-good position. The queue is the filtered list at the moment of the tap.
26. **Camelot compatibility lives in `shared/`** (`getCompatibleCamelotKeys`), so the web filter and any future server-side harmonic query agree. Order: `[exact, −1, +1, relative]`; invalid input → `[]`.
27. **Demo crate is synthesised on-device** (OfflineAudioContext → WAV `blob:`), so there is no media in the repo, no network, and it works for public visitors. It uses obviously synthetic names and an id prefix (`de300000-…`).
28. **Service worker caches the shell only** and never intercepts API or audio requests (they carry credentials). It registers only in production builds and in a secure context.
29. **PNG icons are generated by a zero-dependency script** (`web/scripts/generate-icons.mjs`, supersampled raster + `node:zlib`) from the same geometry as `icon.svg`, so they're reproducible without adding an image toolchain.
30. **`web/public/_headers` is generated from `web/csp.ts`** (`npm run headers -w web`), for deploying `web/` as a second, independent Netlify site. It contains the `vite preview` headers plus HSTS (HTTPS hosts only). `web/test/headers.test.ts` fails on any drift, including a hand-edit (mutation-checked). There is no `upgrade-insecure-requests`, because it would break `http://localhost` API use. `check:secrets` now scans `_headers` and requires it.
31. **Two Netlify sites, per-site `_headers`, no root `netlify.toml`.** Netlify applies a root `netlify.toml` to *every* site built from the repo, so it overrode the PWA site (`crate-stream-app`) with the explainer's publish dir and `default-src 'none'` CSP. Each site's headers now live in the folder it publishes: `explainer_site/_headers` (moved verbatim, including the `/styles.css` and `/app.js` cache rules) and `web/public/_headers`. Publish dir and build command are set per site in the Netlify UI. A test fails if a root `netlify.toml` reappears.
32. **CORP: `same-origin` everywhere, `cross-origin` on the stream route only** (found on a real Pixel: Netlify PWA → Tailscale Serve API). Helmet was set to `same-site`, which Chrome enforces on the `no-cors` `<audio>` load across `*.netlify.app` → `*.ts.net`, aborting playback after the first `206` with `MEDIA_ERR_SRC_NOT_SUPPORTED`. The Helmet default was tightened to `same-origin`; the stream handler sets `cross-origin` after auth (bearer or single-track ticket), so failed auth keeps `same-origin`. Integration tests cover JSON routes, bearer full/ranged, ticket GET/HEAD and `401`; all four fail with the fix reverted.
33. **Queue = pure state machine (M3A).** `web/src/lib/queue.ts` has no React or DOM; `usePlayer` only carries out its `play` / `restart` / `stop` actions. Randomness is injected (`Rng`), so shuffle tests are deterministic. *Rejected:* keeping navigation inside the hook (untestable without a DOM harness, which would mean a new dev dependency).
34. **Shuffle / Repeat semantics.** Shuffle ON anchors the current track at index 0. A filter change rebuilds the queue around the playing track without interrupting it; if the playing track was filtered out it finishes, and Next goes to the next surviving track. Repeat crate + Shuffle reshuffles each pass and never opens with the track that just ended. Repeat One traps only the natural `ended`; manual and lock-screen Next/Previous always navigate (and wrap at the ends). Previous restarts after 3 s and, at the start of a pass, restarts instead of wrapping (a reshuffle drops the previous pass's history).
35. **Shuffle / Repeat persist in `localStorage`** (`crate-stream.shuffle`, `crate-stream.repeat`), validated against exact values on load. They aren't sensitive, so Disconnect keeps them.
36. **Auth runs at `preParsing`, not `onRequest` (IOC).** `@fastify/rate-limit` attaches route-level `onRequest` hooks, which run *after* plugin-level ones, so auth must sit in a later stage for failed attempts to be counted. `preParsing` is the earliest stage after `onRequest`, and it still runs before body parsing and schema validation. Regression-tested in both directions.
37. **`ALLOWED_ORIGIN` is validated as one bare `http(s)` origin with no `*`.** The exact-match CORS check is kept (no reflection, no wildcard, no credentials).
38. **`Permissions-Policy` lists only features current Chrome recognizes.** Retired FLoC/Topics directives produce console warnings and protect nothing. The PWA CSP uses `base-uri 'none'` and `form-action 'none'`, with no `upgrade-insecure-requests` (it would break loopback APIs).
39. **`SECURITY.md` + GitHub private vulnerability reporting** is the disclosure channel. No email address is published.

## Next steps (Milestone 3: Shuffle & Repeat, Offline Pinning & Hardening)

Milestone 2 is done: ~~playback auth~~ ✅ M2A (ADR 18); ~~PWA UI, token onboarding, library browser, Media Session~~ ✅ M2B (ADRs 21–29); ~~Tailscale Serve + Netlify PWA + real Pixel test~~ ✅ M2C (ADRs 31–32).

1. ~~**M3a: Shuffle & Repeat.**~~ ✅ Done (ADRs 33–35). Owner-verified on the Pixel 10 Pro: lock-screen / Bluetooth Next and Previous with Shuffle on, and mid-track filter changes. **Deferred:** Repeat One on a real track left looping past its ticket lifetime (≥ 10 min, or ~2× the track's duration).
2. **M3b: Offline pinning on the Pixel.** Pin selected tracks for offline listening using OPFS or the Cache API, fetched with the bearer token (still valid on the stream route for exactly this, ADR 18). Decide storage format, quota handling and eviction; make sure pinned audio never enters the shell-only service worker cache (ADR 28) and that Disconnect / Clear removes pinned data.
3. **M3c (optional): MSI background auto-start and final hardening.** Run the server always-on (Windows service or scheduled task, `HOST=127.0.0.1`, behind Tailscale Serve). Hardening candidates: fd-based realpath re-verification (closes the TOCTOU in ARCHITECTURE §2.1), CI (GitHub Actions: `npm ci`, `npm test`, `npm run typecheck`, `npm audit`, `check:secrets`), and a file watcher for incremental rescans.
4. Still worth checking on the Pixel: Android "Install app", a long mix past its first ticket (the deferred Repeat One soak covers this), airplane-mode toggle mid-track, and screen-off playback.
5. Later: gapless / pre-buffered next track; a queue view.

## Blog Reflection Prompts

*For BOGOODSKI to answer personally after verifying Milestone 1. Not to be filled in by an AI.*

1. **Trust boundaries:** Before this milestone, where would you have guessed the riskiest code in a "simple" music server lives? After reading `pathJail.ts` and its tests, which attack (`../`, a planted junction, a tampered DB row, drive letters…) surprised you most, and why does re-checking on *every* stream request matter?

2. **Verifying AI-written code:** What did you personally do to convince yourself the streaming endpoint is correct and safe: run the tests, read them, curl it with your own library, try to break it? Where did you trust the assistant, and where did you insist on evidence?

3. **The `<audio>` tag problem:** The API is locked behind a bearer token, but browsers' `<audio>` elements can't send one. How would you explain this tension between "secure by default" and "it just plays" to a non-engineer friend, and which trade-off do you lean toward for Milestone 2?

_Answers:_

1.
2.
3.

### Milestone 2 Blog Reflection Prompts

*For BOGOODSKI to answer personally after verifying Milestone 2. Not to be filled in by an AI.*

4. **Living with the `<audio>` header constraint:** You framed the trade-off in Milestone 1; now you've shipped an answer. Signed, short-lived, single-track URLs keep native seeking but are bearer URLs anyone holding one could use until expiry. Was that the right call over `fetch` + MediaSource or a header-injecting service worker? What would make you revisit it?

5. **The bug only a real phone could find:** Every local test passed, yet the Pixel stopped after the first `206` because `localhost` → `localhost` is same-site while Netlify → Tailscale is cross-site. What does that teach you about the limits of local and headless testing, and what will you test differently before calling Milestone 3 done?

6. **Rust's enums and factories:** The ticket verifier returns one generic `401` for every failure, and the signer is a factory (`createStreamTicketSigner`) rather than global state. How would you model these in Rust: an `enum TicketError { Expired, BadSignature, WrongTrack, … }` with `Result<Claims, TicketError>`, and a `StreamTicketSigner::new(token)` constructor owning its key? Where would Rust's exhaustive `match` and ownership have caught mistakes that TypeScript (or C#) let through?

_Answers:_

4.
5.
6.
