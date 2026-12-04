# crate-stream

A **security-first, self-hosted music streaming server** for your own FLAC and MP3 library, paired with a **Pixel-first Progressive Web App**. Built for DJs and collectors who want their crate — with Mixed In Key Camelot keys and energy levels — available on their phone, without handing the library to a third-party service.

> **Status: IOC (Initial Operating Capability) complete.** Read-only indexer, secure byte-range streaming, signed stream tickets, the Pixel-first DJ crate PWA (harmonic Camelot filter, filter-aware Shuffle & Repeat, Media Session lock-screen controls, and a no-server demo crate), and private remote access over Tailscale Serve, verified with real tracks and seeking on a Pixel 10 Pro. A full security audit and hardening pass preceded the public launch: **413 tests**, 0 `npm audit` vulnerabilities, strict CSP on both sites. Next: offline pinning (M3B). Try the demo at [crate-stream-app.netlify.app](https://crate-stream-app.netlify.app). See [`manifest.md`](./manifest.md) for live status, and [`SECURITY.md`](./SECURITY.md) to report a vulnerability.

---

## Why I Built This

I've spent about 20 years collecting electronic music: lossless FLAC and 320 kbps MP3, almost all of it analysed with Mixed In Key for Camelot keys and Energy ratings. That crate is how I prepare the live sets I play on TikTok as **DJ BOGOODSKI**. The best prep happens away from the decks, on a walk or a commute, living with the tracks until I know which ones move into each other.

Streaming services don't have my library and don't know my keys. Syncing gigabytes of FLAC to a phone doesn't scale. So crate-stream lets me bring the whole collection with me, browse it by key and energy, and hear it at full quality. I run it on my own hardware and it never modifies a single file.

## How It Was Built

- **Human-led architecture.** Every milestone starts with my own planning and threat modelling: what can go wrong, what's in scope, what "done" means. The code then gets a first-principles review against that plan. The clearest example is the defense-in-depth filesystem jail in [`server/src/security/pathJail.ts`](./server/src/security/pathJail.ts). It rejects traversal lexically, canonicalises with `realpath`, re-checks containment, and runs again on *every* stream request.
- **Two AI collaborators, clear roles.** Gemini acts as an architectural mentor: it challenges designs and helps write each milestone's spec. Claude Code does disciplined implementation: it writes the code and tests, runs the audit and secret checks, and records decisions in `manifest.md`. I verify and commit.
- **Continuous Rust learning.** The implementation is TypeScript, but each milestone comes with side-by-side Rust mental models compared against C# (.NET) and JavaScript. Examples: ownership vs. GC references, `Result<T, E>` vs. exceptions and discriminated unions (see `RangeParseResult`), `PathBuf`/`Path` vs. `System.IO.Path` vs. Node's `path`, and zero-copy slices (`&[u8]`) vs. `Span<T>` vs. `Buffer.subarray`.
- **Explainer site:** a standalone static site ([`explainer_site/`](./explainer_site)) walks through the story, the architecture, the security model, and those Rust comparisons. It was originally planned for Milestone 3 and shipped early so it can grow with every milestone.

## Design goals

- **Your files, your server.** Nothing leaves your machine except the audio you choose to stream to your own devices.
- **Lossless-friendly.** FLAC is streamed as-is with HTTP Range support, so seeking is instant and nothing is transcoded.
- **DJ metadata first-class.** Camelot key and energy (from Mixed In Key tags) are indexed and filterable.
- **Secure by default.** The server is designed as if it will be exposed to hostile input — because file servers usually are.

## Security model (summary)

| Threat | Defence |
| --- | --- |
| Path traversal (`../`, `..\`, `C:\`, UNC, null bytes, symlink escapes) | Every file open goes through a **filesystem jail** (`server/src/security/pathJail.ts`): lexical rejection, then `realpath` + containment check against the canonical `MUSIC_ROOT`. Re-checked on **every** stream request, not just at scan time. |
| Unauthorized streaming / library enumeration | `Authorization: Bearer <API_TOKEN>` on all `/api/*` except `/api/health`; constant-time comparison (`crypto.timingSafeEqual` over SHA-256 digests). |
| Host layout disclosure | Tracks are addressed by opaque UUIDs. The DB stores only library-relative paths and the API never returns any path. Errors are generic. |
| Cross-origin abuse | CORS locked to exactly one `ALLOWED_ORIGIN`; Helmet security headers; strict CSP on both API and PWA. |
| Brute force / scraping | Per-IP rate limiting that counts failed auth too (bad tokens and forged tickets get `429`, regression-tested), with headroom for rapid seeking and Shuffle skipping. |
| Info leakage | Generic error envelopes (no stacks, paths or SQL); no `X-Powered-By`/`Server` header; tokens and ticket signatures redacted from every log line. |
| Secret leakage | All config via gitignored `.env`; token redacted from logs; weak/placeholder tokens refused at boot; `npm run check:secrets` tripwire. |
| Library tampering | The server is **read-only** with respect to audio. It never writes, renames, or retags files. |

Full threat model: [`ARCHITECTURE.md`](./ARCHITECTURE.md). Deployment posture, accepted residual risks and **vulnerability reporting**: [`SECURITY.md`](./SECURITY.md).

## Repository layout

```
crate-stream/
├─ shared/   # Wire-format TypeScript types (Track, LibraryStats, RangeParseResult, ApiError)
├─ server/   # Fastify + SQLite (better-sqlite3) + music-metadata
│  ├─ src/security/pathJail.ts   # filesystem jail
│  ├─ src/security/auth.ts       # bearer auth (timing-safe)
│  ├─ src/http/range.ts          # RFC 9110 Range parser
│  ├─ src/scanner.ts             # read-only library indexer
│  ├─ src/mixedInKey.ts          # Camelot key / energy parsing
│  └─ test/                      # Vitest unit + integration tests
├─ web/      # Vite + React Pixel-first PWA (strict CSP, demo crate, Media Session)
│  ├─ csp.ts                     # single source of truth for the PWA's security headers
│  └─ public/_headers            # Netlify headers for the PWA site (generated from csp.ts)
├─ explainer_site/               # zero-framework static explainer site (deployed to Netlify)
│  ├─ index.html                 # story, milestone tracker, telemetry, security spotlight
│  ├─ styles.css                 # all styling; no inline styles (strict CSP)
│  ├─ app.js                     # progressive enhancement only (meter count-up)
│  ├─ favicon.svg
│  └─ _headers                   # Netlify headers for the explainer site (strict CSP)
└─ scripts/check-secrets.mjs     # pre-publish leak tripwire (also scans both _headers files)
```

## Explainer site

[`explainer_site/`](./explainer_site) is a self-contained static site that tells the project's story for non-engineers and engineers alike. It has no framework, no build step, no third-party fonts, analytics or scripts, and it runs under a CSP without `'unsafe-inline'`. Netlify publishes the folder as-is (see [Deploying to Netlify](#deploying-to-netlify)).

It is a **living document**, updated at the end of every milestone:

1. **Milestone tracker:** move the `is-complete` / `is-next` / `is-planned` classes (marked with an `UPDATE EACH MILESTONE` comment in `index.html`).
2. **Telemetry strip:** refresh the numbers with **aggregate figures only**. Never put file paths, track titles, IPs or hostnames on the site.
3. Run `npm run check:secrets`. It fails if the site contains personal paths, private IPs, emails or secret-shaped strings.

Preview locally with any static server, for example `npx serve explainer_site`. On Netlify the security headers come from `explainer_site/_headers`.

## Deploying to Netlify

This repo deploys as **two independent Netlify sites**. Each one carries its own security headers in a `_headers` file inside the folder it publishes. There is deliberately **no root `netlify.toml`**: Netlify applies a root config to every site built from the repo, so it would override the PWA site's publish directory and headers. A test (`web/test/explainerHeaders.test.ts`) fails if one reappears.

| Site | Publishes | Build command | Headers | CSP |
| --- | --- | --- | --- | --- |
| Explainer (`crate-stream.netlify.app`) | `explainer_site` | none (leave empty) | `explainer_site/_headers` (hand-written) | `default-src 'none'`: same-origin CSS/JS/SVG only, no network access |
| PWA (`crate-stream-app.netlify.app`) | `web/dist` | `npm run build -w shared && npm run build -w web` | `web/public/_headers`, generated from `web/csp.ts` (`npm run headers -w web`) and copied into `web/dist/` by Vite | `script-src 'self'`; fetch/audio from `https:` or localhost API origins |

Set the base directory (repo root), publish directory and build command in **each site's Netlify UI** (Site configuration → Build & deploy). Both CSPs are free of `'unsafe-inline'`, and tests pin both files: `web/test/headers.test.ts` checks the PWA file against `csp.ts`, and `web/test/explainerHeaders.test.ts` checks the explainer policy. The public PWA works fully in **Try Demo Crate** mode. To point it at a real server, that server's `ALLOWED_ORIGIN` must be the PWA site's origin.

## Setup

**Requirements:** Node.js 22 or 24 LTS (see `.nvmrc`), npm 10+.

```bash
git clone <your-fork-url> crate-stream
cd crate-stream
npm install

# 1. Configure (never commit .env)
cp .env.example .env
#    - set MUSIC_ROOT to your library folder
#    - generate a token and paste it into API_TOKEN:
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"

# 2. Verify
npm test
npm run check:secrets

# 3. Run
npm run scan:report   # read-only dry run: tag-parse stats + samples, in-memory, nothing written
npm run scan          # optional one-shot index (the server also scans on boot)
npm run dev:server    # API on http://127.0.0.1:4000
npm run dev:web       # PWA on http://localhost:5173
```

Production-parity check for the PWA (serves the **exact** production CSP):

```bash
npm run build && npm run preview -w web
```

Open the PWA, enter your **Server URL** (e.g. `http://localhost:4000`) and **API token**, and tap **Connect**. Both are stored only in that browser's `localStorage`; **Disconnect** removes the token. No server? Tap **Try Demo Crate** to explore eight synthetic tracks whose tones are generated in the browser.

### Using the API

```bash
TOKEN=...   # your API_TOKEN
curl http://127.0.0.1:4000/api/health
curl -H "Authorization: Bearer $TOKEN" "http://127.0.0.1:4000/api/tracks?camelotKey=8A&minEnergy=6"
curl -H "Authorization: Bearer $TOKEN" -H "Range: bytes=0-1023" -o head.bin \
     "http://127.0.0.1:4000/api/tracks/<id>/stream"
```

| Endpoint | Auth | Notes |
| --- | --- | --- |
| `GET /api/health` | no | `{ "status": "ok" }` only |
| `GET /api/tracks` | yes | `search`, `camelotKey`, `minEnergy` (1–10), `format` (`flac`/`mp3`), `limit` (≤500), `offset` |
| `GET /api/stats` | yes | `LibraryStats` |
| `GET\|HEAD /api/tracks/:id/stream` | yes | `200` full / `206` partial / `416` unsatisfiable; `Accept-Ranges: bytes` |

### LAN access (phone)

The server binds to `127.0.0.1` by default. To reach it from your phone, set `HOST=0.0.0.0` **deliberately**, set `ALLOWED_ORIGIN` to the PWA's origin, and put it behind HTTPS (e.g. a reverse proxy with a local certificate, or a private tunnel such as Tailscale). Do not expose it directly to the public internet over plain HTTP — the bearer token would travel in cleartext.

The tested setup (Milestone 2) keeps the server on `127.0.0.1` and puts **Tailscale Serve** in front of it, so the API is HTTPS and tailnet-only with no router port open. The PWA comes from Netlify, and `ALLOWED_ORIGIN` is set to the Netlify PWA origin.

### Lesson: cross-site `<audio>` needs `Cross-Origin-Resource-Policy: cross-origin`

The stream route (`GET`/`HEAD /api/tracks/:id/stream`) sends `Cross-Origin-Resource-Policy: cross-origin` once auth passes; every other route sends `same-origin`. This only surfaced on a real phone. Locally, `localhost:5173` → `localhost:4000` is **same-site** (ports don't count), so a `same-site` policy worked. In production, `*.netlify.app` → `*.ts.net` is **cross-site**, and because `<audio src>` is a `no-cors` load, Chrome enforced CORP and aborted playback after the first `206`. The fix is scoped to the authenticated stream response only, so a `401` or any JSON route never gets the relaxed policy. Details: [`ARCHITECTURE.md` §2.3.1](./ARCHITECTURE.md#231-lesson-from-the-real-device-test-same-site-vs-cross-site-m2c).

## Development workflow: Gemini + Claude Code

This project is built iteratively with two AI assistants and a human in the loop:

1. **Plan (Gemini):** milestone scope, security requirements, and acceptance criteria are drafted as a structured prompt.
2. **Build (Claude Code):** implements the milestone in the repo, writes tests, runs `npm test`, `npm audit`, and the secrets check, then updates `manifest.md`.
3. **Verify (human):** BOGOODSKI reviews the diff, runs the tests and the app locally, and answers the *Blog Reflection Prompts* in `manifest.md` in his own words.
4. **Commit:** only after human verification. Nothing is committed or pushed by the assistants without explicit approval.

`manifest.md` is the hand-off document between sessions: any assistant (or human) picking the project up should read it first.

## License

[MIT](./LICENSE) © 2026 BOGOODSKI
