# crate-stream — Session Manifest

> Hand-off document between work sessions (human, Gemini, Claude Code). Read this first.

**Last updated:** 2026-12-02
**Current milestone:** ✅ M0 + M1 complete, human-verified, and public. ✅ **M2A (signed stream tickets) complete** locally (committed, not pushed).

**Public surfaces:**
- **Source:** https://github.com/sbogucki12/crate-stream. Public. Milestone 1 pushed; local `main` was in sync with `origin/main` when checked on 2026-12-01. **Secret Protection and Push Protection are enabled** (confirmed by the owner; these settings are only visible to repo admins, so the assistant couldn't read them).
- **Explainer site:** https://crate-stream.netlify.app. Live and auto-deployed from `main` via `netlify.toml`. On 2026-12-01 it returned HTTP 200 with the production headers: CSP `default-src 'none'` (no `'unsafe-inline'`), `X-Frame-Options: DENY`, `nosniff`, `no-referrer`.
- **Branding:** the site uses the public **BOGOODSKI** identity (DJ sets on TikTok, **BOGOODSKIRuns**) and links to https://bogoodski.dev and https://bogoodski.com. The legal name appears only in `LICENSE`.
**Next milestone:** M2B: Pixel PWA UI (token onboarding, library browser, player using stream tickets)

**Roadmap** (mirrors the explainer site's tracker; keep both in sync):
- **M0 & M1:** Read-Only Indexer, Path Jail & Range Streaming. ✅ Complete
- **M2:** Signed Stream URLs, Pixel PWA & Zero-Trust Tunnel. 🚧 In progress
  - **M2A:** Short-lived HMAC signed stream tickets. ✅ Complete
  - **M2B:** Pixel PWA UI. ⏭ Next
  - **M2C:** Zero-trust tunnel. 🗓 Planned
- **M3:** Offline Pinning & Production Hardening. 🗓 Planned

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
| Tests | ✅ **184 / 184 passing** (5 files) | `npm test` |
| Real-library read-only smoke test | ✅ | `npm run scan:report` (in-memory index, terminal-only output) |
| MIT `LICENSE`, README narrative | ✅ | |
| `npm audit` | ✅ 0 vulnerabilities | |
| Secrets / hardcoded-path check | ✅ clean; now also covers `explainer_site/`, `netlify.toml`, `.gitattributes`, `LICENSE`, and fails if those stop being scanned | `npm run check:secrets` |
| `.gitattributes` (`* text=auto eol=lf`) | ✅ | repo already LF; `git add --renormalize .` produced no changes |
| Explainer site (`explainer_site/`) + `netlify.toml` | ✅ live | Headless Chrome at 1440px and 375px, served with the exact headers parsed from `netlify.toml`: 0 CSP violations, 0 console errors or warnings, 0 failed or missing assets, **0 third-party requests** (only `/`, `styles.css`, `app.js`, `favicon.svg`), 0 inline styles/scripts/handlers, no horizontal overflow. Re-verified after the BOGOODSKI rebrand. |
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

## Next steps (Milestone 2: Signed Stream URLs, Pixel PWA & Zero-Trust Tunnel)

1. ~~Decide playback auth~~ ✅ Done in M2A (ADR 18). **M2B (next)** is the PWA UI: the player calls `POST /api/tracks/:id/stream-ticket` with the bearer token, sets `<audio src>` to the API origin + `url`, and re-mints shortly before `expiresAt` (or on a mid-track `error`, resuming at `currentTime`).
2. Token onboarding screen: paste the token once and keep it in memory or IndexedDB. Decide and document.
3. Library browser: search, Camelot-key and energy filters, virtualised list (large crates).
4. Player: Media Session API (lock-screen controls on Pixel), gapless queue later.
5. **Zero-trust tunnel:** private remote access without opening a router port (e.g. Tailscale or Cloudflare Tunnel with access policies). This also gives the PWA the HTTPS it needs for service workers and installability.
6. CI (GitHub Actions: `npm ci`, `npm test`, `npm run typecheck`, `npm audit`, `check:secrets`) on every push and PR. ~~Connect Netlify~~ and ~~enable secret scanning/push protection~~ are done.
7. Optional hardening: fd-based realpath re-verification (closes the TOCTOU noted in ARCHITECTURE §2.1), and a file watcher for incremental rescans.

## Blog Reflection Prompts

*For Steve to answer in his own words after verifying Milestone 1. Not to be filled in by an AI.*

1. **Trust boundaries:** Before this milestone, where would you have guessed the riskiest code in a "simple" music server lives? After reading `pathJail.ts` and its tests, which attack (`../`, a planted junction, a tampered DB row, drive letters…) surprised you most, and why does re-checking on *every* stream request matter?

2. **Verifying AI-written code:** What did you personally do to convince yourself the streaming endpoint is correct and safe: run the tests, read them, curl it with your own library, try to break it? Where did you trust the assistant, and where did you insist on evidence?

3. **The `<audio>` tag problem:** The API is locked behind a bearer token, but browsers' `<audio>` elements can't send one. How would you explain this tension between "secure by default" and "it just plays" to a non-engineer friend, and which trade-off do you lean toward for Milestone 2?

_Answers:_

1.
2.
3.
