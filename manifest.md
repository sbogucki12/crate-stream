# crate-stream — Session Manifest

> Hand-off document between work sessions (human, Gemini, Claude Code). Read this first.

**Last updated:** 2026-11-30
**Current milestone:** ✅ M0 + M1 **complete and human-verified**. Initial commit created.
**Next milestone:** M2: PWA UI and playback auth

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
| Web PWA scaffold with strict CSP; `build` + `preview` parity | ✅ | `vite preview` verified serving the production CSP |
| Tests | ✅ **123 / 123 passing** (4 files) | `npm test` |
| Real-library read-only smoke test | ✅ | `npm run scan:report` (in-memory index, terminal-only output) |
| MIT `LICENSE`, README narrative | ✅ | |
| `npm audit` | ✅ 0 vulnerabilities | |
| Secrets / hardcoded-path check | ✅ clean | `npm run check:secrets` |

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

## Next steps (Milestone 2: PWA UI and playback)

1. **Decide playback auth** (see ARCHITECTURE §4). Recommendation: `POST /api/tracks/:id/stream-url`, authenticated, returns `/api/s/:id?exp=…&sig=…` with an HMAC-SHA256 signature over (id, exp), 5–15 minute TTL, verified with `timingSafeEqual`. The media element then uses it directly with native Range.
2. Token onboarding screen: paste the token once and keep it in memory or IndexedDB. Decide and document.
3. Library browser: search, Camelot-key and energy filters, virtualised list (large crates).
4. Player: Media Session API (lock-screen controls on Pixel), gapless queue later.
5. Service worker and installability (requires HTTPS on LAN; document a Tailscale or local-CA setup).
6. CI (GitHub Actions: `npm ci`, `npm test`, `npm audit`, `check:secrets`), and enable GitHub secret scanning and push protection.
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
