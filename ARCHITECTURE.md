# Architecture

## 1. Topology

```
┌──────────────────────────┐        HTTPS (recommended)        ┌───────────────────────────────┐
│  PWA (web/)              │  ───────────────────────────────▶  │  API server (server/)         │
│  Pixel / Chrome          │  Authorization: Bearer <token>     │  Fastify                      │
│  origin = ALLOWED_ORIGIN │  Range: bytes=…                    │   ├─ helmet / CORS / ratelimit│
│  strict CSP              │  ◀───────────────────────────────  │   ├─ auth hook (/api/*)       │
└──────────────────────────┘   JSON  |  206 audio/flac|mpeg     │   ├─ routes/tracks.ts         │
                                                                │   │    └─ PathJail.resolve()  │
                                                                │   ├─ SQLite index (DB_PATH)   │
                                                                │   └─ scanner (read-only)      │
                                                                └───────────────┬───────────────┘
                                                                                │ read-only
                                                                        ┌───────▼────────┐
                                                                        │  MUSIC_ROOT    │
                                                                        │  *.flac *.mp3  │
                                                                        └────────────────┘
```

- **`shared/`** holds wire types only. Nothing in it can represent a filesystem path.
- **`server/`** owns the index and the files. `app.ts` builds the app without side effects (so tests can `inject()`), and `index.ts` handles env, scanning and listening.
- **`web/`** is a static SPA/PWA. Any host that serves `web/dist` must send the headers produced by `web/csp.ts`. `vite preview` sends exactly these.

### Data flow

1. **Scan:** `scanner.ts` walks `MUSIC_ROOT` with `opendir`, canonicalises every entry through `PathJail.assertInside`, skips dotfiles and links that escape, parses tags with `music-metadata` (read-only), and upserts rows keyed by `id = UUIDv8(sha256(relativePath))`. Unchanged files (same size and mtime) are only touched. Rows not seen in a scan are pruned.
2. **List:** `GET /api/tracks` validates the query with a JSON schema, runs parameterised SQL, and maps rows through `toPublicTrack()`, the single function that shapes public output. It drops `relPath`.
3. **Ticket:** `POST /api/tracks/:id/stream-ticket` (bearer only) checks the id exists and returns a short-lived signed URL `/api/tracks/:id/stream?exp=…&sig=…` (see §4).
4. **Stream:** `GET /api/tracks/:id/stream` authenticates with **either** the bearer token **or** a ticket bound to that `:id`, looks up the id, **re-resolves the stored relative path through the jail**, `stat`s the file, parses `Range`, and pipes `fs.createReadStream(path, {start, end})`.

## 2. Threat model

**Assets:** the audio library (copyrighted, private), the host filesystem, the API token, and metadata about the host (paths, usernames, OS).

**Adversaries:** (a) anyone on the network who can reach the port; (b) a malicious web page open in the user's browser; (c) malicious files placed in the library (crafted tags, symlinks); (d) someone reading the public repo.

### 2.1 Path traversal → arbitrary file read

*Attack:* coax the server into opening `../../etc/shadow`, `..\..\Windows\win.ini`, `C:\…`, `\\attacker\share\…`, `song.flac\0../x`, a symlink or junction inside the library pointing out of it, or a tampered DB row.

*Defences (`security/pathJail.ts`):*
1. **No user-supplied paths at all.** Clients only send UUIDs, validated by the regex `^[0-9a-f]{8}-…$`. Paths come from the DB.
2. **Lexical rejection** (no "sanitising"): null bytes, control characters, POSIX *or* Win32 absolute paths, drive-relative `C:foo`, UNC/device paths, any `..` segment (with `/` **and** `\` both treated as separators on every OS), dot/space-only segments that Win32 normalises to `..`, and NTFS alternate data streams (`:`) on Windows.
3. **Containment via `path.relative`**, not `startsWith`. That rules out the `/music` vs `/music-evil` prefix bug. Comparison is case-insensitive on Windows and rejects cross-drive results.
4. **`realpathSync.native` and a second containment check.** This catches symlink and junction escapes. The root itself is canonicalised once at startup.
5. **Defence in depth at stream time:** the jail runs on every request, so a tampered DB or a file swapped for a link after the scan still can't escape. Every failure returns the same generic `404`, so callers can't tell "jail rejected it" apart from "doesn't exist".

*Residual risk:* a TOCTOU race in which someone with **write access to MUSIC_ROOT** swaps a file for a link between the check and the `open`. The mitigation is operational: keep the library read-only to untrusted users (ideally mount it read-only for the server's account). A future hardening option is to open the file first and verify the resulting fd's real path (`/proc/self/fd` on Linux).

### 2.2 Unauthorized streaming and enumeration

- All `/api/*` routes except `/api/health` sit inside an encapsulated Fastify plugin whose `preParsing` hook enforces `Authorization: Bearer <API_TOKEN>`. A route can't be added there without auth. The hook runs before body parsing and schema validation, so unauthenticated requests never reach either.
- The one exception to "bearer only" is opt-in per route: a route whose config sets `acceptsStreamTicket` (today only `GET /api/tracks/:id/stream`) may instead present a signed ticket for its own `:id`. Tickets can't unlock listing, stats, or minting more tickets (all tested).
- **Timing-safe comparison:** both sides are SHA-256'd to fixed-length digests, then `crypto.timingSafeEqual`. This avoids both early-exit and length leaks.
- The token must be at least 32 characters, and the `.env.example` placeholder is refused at boot (fail closed).
- Rate limiting runs **before** auth, so failed guesses count against the budget. The default is 300 req/min/IP, and the stream route gets 1200 req/min because players issue many Range requests while seeking (300 back-to-back seeks and 200 ticket mints a minute are tested to pass untouched).
  - *IOC fix:* until the IOC audit, auth was a plugin-level `onRequest` hook. `@fastify/rate-limit` attaches its limiter as a **route-level** `onRequest` hook, and Fastify runs plugin-level hooks first, so bad tokens got a `401` before the limiter counted them, and token or ticket brute force was unthrottled. Auth now runs at `preParsing`, after every `onRequest` hook. Regression tests send 25 bad tokens (the 21st+ get `429`) and 1210 forged tickets (`429` appears), and both fail if auth moves back to `onRequest`.
- `trustProxy` is `false`, so `X-Forwarded-For` can't be spoofed to dodge limits. Enable it explicitly only behind a known reverse proxy.
- Track ids are deterministic hashes of relative paths. They are **identifiers, not secrets**. Authorization never relies on ids being unguessable.

### 2.3 CORS and browser-side attacks

- CORS uses an origin **function** that exactly matches `ALLOWED_ORIGIN`. Other origins get no `Access-Control-Allow-*` headers. Only `GET`/`HEAD`/`POST` (`POST` exists solely for bodiless ticket minting), only the `Authorization`/`Range`/`If-Range` request headers, and no credentials mode (we use bearer tokens, not cookies, so CSRF via ambient cookies doesn't apply).
- `ALLOWED_ORIGIN` must be a bare `http(s)` origin. Paths, queries, `null`, non-HTTP schemes, comma lists and any `*` are rejected at boot (`server/test/config.test.ts`). The `*` check is explicit because WHATWG `URL` happily parses `https://*.ts.net`. That would never have matched a real origin, since CORS matching is exact, but it would fail silently instead of at boot.
- The API sends Helmet headers plus `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`, since it never serves HTML. `Cross-Origin-Resource-Policy` is `same-origin` on every route **except** the authenticated audio stream (`GET`/`HEAD /api/tracks/:id/stream`), which sends `cross-origin`. `<audio src>` is a `no-cors` load, and the PWA (`*.netlify.app`) and API (`*.ts.net`) are on different sites, so any stricter CORP makes Chrome abort the stream after the first `206` (`MEDIA_ERR_SRC_NOT_SUPPORTED`). Relaxing it there is safe because a response only exists after the bearer or single-track ticket check passes. A `401` keeps `same-origin`. JSON routes are unaffected by CORP for the PWA's own `fetch()` calls, which are CORS-mode. See §2.3.1 for why this only showed up on a real device.
- The PWA CSP (`web/csp.ts`) is `script-src 'self'` with **no inline scripts or styles** in production. Because the user picks the server at runtime (M2B), `connect-src`/`media-src` allow `'self'`, the build-time API origin, **any `https:` origin**, and **plain-HTTP loopback** (`http://localhost:*`, `http://127.0.0.1:*`), plus `blob:` media for the demo crate. Plain-HTTP LAN hosts are deliberately excluded (the token would cross the network in cleartext), and the Connect screen enforces the same rule. IPv6 `[::1]` is left out because CSP host-sources can't express IPv6 literals. Widening *where data may be fetched from* doesn't weaken the XSS defence, which rests on `script-src 'self'`. Tag text (title/artist) is attacker-controllable input: React escapes it, and CSP is the backstop. The dev server relaxes `script-src 'unsafe-inline'` and `ws:` for HMR only.
- Both static sites send `Permissions-Policy` disabling camera, microphone, geolocation, payment, USB, serial, HID, Bluetooth, MIDI and display capture. The retired `interest-cohort` (FLoC) and `browsing-topics` (Topics) features are deliberately omitted: current Chrome logs "Unrecognized feature" warnings for both, so they would add console noise and protect nothing. The PWA CSP sets `base-uri 'none'` and `form-action 'none'` (the Connect form is handled in JS). It has no `upgrade-insecure-requests`, which would break `http://localhost` API use and adds nothing when every allowed source is already `https:` or loopback.
- Only `VITE_`-prefixed variables reach the browser bundle. `vite.config.ts` loads the root `.env` with that prefix filter, so `API_TOKEN` can't be inlined by accident.

#### 2.3.1 Lesson from the real-device test: same-site vs. cross-site (M2C)

Every local test passed with CORP set to `same-site`, yet on the Pixel the first `206` arrived and playback then died with `MEDIA_ERR_SRC_NOT_SUPPORTED`. The difference is the browser's notion of a **site** (scheme + registrable domain), which is coarser than an origin:

| Setup | PWA origin | API origin | Same site? | `same-site` CORP on `<audio>` |
| --- | --- | --- | --- | --- |
| Local dev / E2E | `http://localhost:5173` | `http://localhost:4000` | **Yes.** Ports don't count toward a site. | Allowed |
| Production | `https://crate-stream-app.netlify.app` | `https://<host>.<tailnet>.ts.net` | **No.** Different registrable domains (`netlify.app` and `ts.net` are both on the Public Suffix List, so each subdomain is its own site). | Blocked |

`<audio src>` is a `no-cors` request, so Chrome enforces CORP on the response. Same-site local testing couldn't reproduce it. Only the real cross-site topology could. The fix sends `Cross-Origin-Resource-Policy: cross-origin` on `GET`/`HEAD /api/tracks/:id/stream`, and only after auth passes (bearer or a ticket bound to that track). Every other route, and a `401` from the stream route, keeps `same-origin`. Integration tests pin all of these cases (manifest ADR 32). The takeaway for future work: any check that depends on the site boundary (CORP, `SameSite` cookies, COEP, storage partitioning) needs a test across two registrable domains, not just two ports.

### 2.4 Secret and host-detail hygiene

- No paths, usernames, IPs or secrets in source. Config comes from env or a gitignored `.env`, and `.env.example` has placeholders only.
- `.gitignore` excludes `.env*`, databases, `data/`, and all `*.flac`/`*.mp3`. Test fixtures are **synthesised at runtime** into the OS temp dir.
- The logger redacts `req.headers.authorization`, and a custom `req` serializer replaces `exp`/`sig` query values with `[REDACTED]` (matched after percent-decoding), so ticket URLs never reach logs. `buildApp` always applies both, even when a caller customises the logger. Scanner warnings log library-relative paths only. Errors never include stack traces or paths in responses.
- `npm run check:secrets` scans the tree for Windows/macOS/Linux home paths, private IPv4s, **Tailscale CGNAT IPs (`100.64/10`) and MagicDNS hostnames**, emails, private keys, and token-shaped strings. It fails if any public doc (`README`, `SECURITY`, `ARCHITECTURE`, `manifest`, the explainer site, both `_headers`) stops being scanned.
- Error responses are generic envelopes (`{ error: { code, message } }`). A 500 caused by, say, a corrupt database returns `INTERNAL` / `Internal server error` with no stack, path or SQL text. The real cause goes to the server log, where ticket signatures and tokens are still redacted (`server/test/hardening.test.ts`). Fastify sends no `X-Powered-By` or `Server` header.
- Default bind address is `127.0.0.1`. LAN exposure is an explicit opt-in.

### 2.5 Malicious media files

- Tag values are length-capped (512 chars) and stored as data. The Mixed In Key parser is anchored, uses bounded regexes, and validates ranges (keys 1–12 A/B, energy 1–10).
- Cover art is skipped during parsing (`skipCovers`), which reduces parser attack surface and memory use.
- Parse failures don't stop the scan. The file is indexed with a basename title so it stays playable.

## 3. HTTP 206 Range streaming design

Implemented in `server/src/http/range.ts` (pure parser) and `server/src/routes/tracks.ts` (response).

| Request | Result |
| --- | --- |
| No `Range` | `200`, `Content-Length: size`, full body |
| `bytes=a-b` (a ≤ b, a < size) | `206`, `Content-Range: bytes a-min(b,size-1)/size` |
| `bytes=a-` (a < size) | `206`, to end of file |
| `bytes=-n` (n > 0) | `206`, last `min(n,size)` bytes |
| `bytes=a-…` with a ≥ size, `bytes=-0`, any range on a 0-byte file | `416`, `Content-Range: bytes */size` |
| Malformed, unknown unit, `b < a`, >15 digits, >200 chars | Ignored → `200` (RFC 9110 permits ignoring an unparseable Range) |
| Multiple ranges (`bytes=0-1,5-6`) | Ignored → `200`. Multipart responses add complexity and a known overlapping-range amplification DoS, and players never need them. |
| `If-Range` not equal to current `Last-Modified` | Range ignored → `200` (the file changed, so the client's partial copy is stale) |

Every stream response carries `Accept-Ranges: bytes`, the correct `Content-Type` (`audio/flac` / `audio/mpeg`, from the indexed format), `Last-Modified`, and `Cache-Control: private, no-cache` (never stored by shared caches). `HEAD` returns identical headers with no body. File size is read from a fresh `stat`, not the DB, so `Content-Range` is always accurate even if the file changed after the scan.

## 4. Playback auth: signed stream tickets (decided in M2A)

**Problem:** `<audio>` can't send an `Authorization` header, so a plain `<audio src=…/stream>` gets `401`. The alternatives were `fetch` + MediaSource (complex for FLAC, loses native seeking) or a service worker that injects the header (fragile, and the token would have to live in SW scope). **Chosen:** short-lived, HMAC-signed, single-track URLs, which keep native Range and seeking in the media element.

Implemented in `server/src/security/streamTicket.ts`, `security/auth.ts`, and `routes/tracks.ts`.

| Property | Design |
| --- | --- |
| Issuance | `POST /api/tracks/:id/stream-ticket`, **bearer only**, `404` if the id isn't indexed. Returns `{ url, expiresAt, ttlSeconds }` with `Cache-Control: no-store`. |
| Signature | `sig = base64url(HMAC-SHA256(K, "<trackId>:<exp>"))`, `exp` = unix seconds. Both the id and the expiry are inside the MAC, so a ticket can't be moved to another track or extended. |
| Key | `K = HKDF-SHA256(ikm = API_TOKEN, salt = "crate-stream:ticket:v1")`. The raw token is never the HMAC key, and changing the salt version invalidates every outstanding ticket. |
| Lifetime | Duration-aware (M2B): `min(3600, max(600, ceil(2 × durationSec)))`, so a 7-minute extended mix gets 841 s and a 90-minute set is capped at 3600 s; unknown durations get 600 s. The 3600 s hard cap is enforced on **both** signing and verification (a validly-signed ticket claiming a longer life is still refused). |
| Verification | `exp` must be 1–12 ASCII digits and in the future; `sig` must be canonical unpadded base64url decoding to exactly 32 bytes; then `crypto.timingSafeEqual`. Repeated `exp`/`sig` params are rejected. Every failure is the same generic `401`. |
| Scope | Only routes with `acceptsStreamTicket` honour tickets. The bearer header still works on the stream route, for `fetch()`-based offline pinning later. |
| Leakage | Ticket query values are redacted from logs; Helmet's `Referrer-Policy: no-referrer` stops them leaking via `Referer`. |

*Residual risk:* tickets are stateless bearer URLs, so anyone who obtains one can stream that one track until it expires; there is no per-ticket revocation. Mitigations: the short TTL, single-track binding, and rotating `API_TOKEN` (which revokes all tickets at once).

## 5. PWA client (M2B)

`web/src/` is a React SPA with no router and no state library.

| Concern | Design |
| --- | --- |
| Credentials | The user enters the server URL and token on the Connect screen. Both live **only** in `localStorage` (`lib/storage.ts`); nothing is compiled into the bundle. **Disconnect** removes the token; **Clear saved token** also forgets the URL. A `401` from the API drops the token and returns to Connect. |
| Server URL | `lib/apiOrigin.ts` accepts `https://` anywhere or `http://localhost` / `127.0.0.1`, normalised to an origin, and rejects URLs with embedded credentials. It mirrors the CSP allow-list. |
| Library | `fetchAllTracks` pages `GET /api/tracks` (500 per page) once, then search, Camelot key, **Harmonic Match** (`getCompatibleCamelotKeys` from `shared/`), min energy, and format all filter on-device, so filtering is instant. Rows use `content-visibility: auto` so large crates stay cheap to render. |
| Playback | `lib/usePlayer.ts` owns one `<audio>` element and the queue (the filtered list at tap time). Tapping a track mints a ticket and sets `src`, and the browser handles Range/seeking. **Ticket refresh:** before a resume or seek, if the ticket has < 30 s left, it mints a new one, swaps `src`, and restores `currentTime`. On a media `error` (e.g. a `401` on a seek's Range request) it does the same, at most twice in a row, from the last known-good position. |
| Media Session | Title and artist, plus `Key · Energy · BPM · format` in the album slot (the second line on Android lock screens). Handlers: play, pause, stop, previous, next, seekto, seekbackward, seekforward. `setPositionState` keeps the lock-screen scrubber in sync. |
| Demo crate | Eight synthetic tracks (`lib/demo.ts`). Audio is a chord-and-kick loop rendered on-device with `OfflineAudioContext` in each track's key and BPM, then served as a WAV `blob:` URL. No network and no media in the repo. |
| PWA | `manifest.webmanifest` with 192/512 PNG icons, a maskable icon, and an SVG. The PNGs are generated by `web/scripts/generate-icons.mjs` with zero dependencies. `public/sw.js` caches **only** same-origin shell files (network-first navigation, cache-first hashed `/assets/`) and never intercepts API or audio requests. It registers in production builds in a secure context only. |

### 5.1 Playback queue state machine (M3A)

`lib/queue.ts` is pure (no React, DOM or audio) and generic over anything with an `id`. `usePlayer` holds one `QueueState` and performs whatever action a transition returns: `play(track)`, `restart`, `stop` or `none`.

| State | Meaning |
| --- | --- |
| `source` | The active filtered list, in display order (search, Camelot / Harmonic Match, min energy, format, in demo or live mode). |
| `order` | Play order: `source`, or a Fisher–Yates permutation of it when shuffling. Navigation only moves within `order`, so a filtered-out track is never advanced into. |
| `current`, `index`, `attached` | The loaded track. Normally `order[index]`. If a filter removes it, it keeps playing "detached", and `index` is the slot Next will play. |
| `shuffle`, `repeat` | `boolean`; `'off' → 'crate' → 'one'`. Persisted in `localStorage`, validated on load. |

| Event | Transition |
| --- | --- |
| Tap a track | `source` = visible list; with Shuffle, the tapped track is anchored at 0 and the rest shuffled. |
| Shuffle ON / OFF | ON anchors `current` at 0 and shuffles the rest; OFF restores list order at `current`. No audio change. |
| Filters change (`setSource`) | Rebuild around `current` (re-anchored and reshuffled if shuffling). Same id list = no-op, so the order is stable across re-renders. |
| `next('ended')` | Repeat One → `restart`. Otherwise advance; at the end, Repeat off → `stop`, Repeat crate → wrap (reshuffled, never starting with the track that just ended). |
| `next('manual')` | Buttons, lock screen, headset: same as above, but Repeat One never traps, and it wraps like crate. |
| `prev(elapsed)` | > 3 s in → `restart`; else the previous slot; at slot 0 → `restart`. |

**Tickets on Repeat One.** `restart` re-uses the loaded source: it seeks to 0 and plays. Like any seek, it first checks whether the ticket has < 30 s left and, if so, mints a new one and restarts from 0. A `401` on the replay's Range request still goes through the silent re-mint path. The duration-aware TTL (≥ 2× the track length) means a single replay normally needs no new ticket.

**Media Session.** `lib/mediaSession.ts` builds the action table. `nexttrack`/`previoustrack` call the same `next()`/`prev()` as the on-screen buttons, so Shuffle and Repeat behave identically from the lock screen.

## 6. Known design questions (carried into M3)

Milestone 2 is complete and verified on a Pixel 10 Pro: the Netlify-hosted PWA streams and seeks real tracks from the API over Tailscale Serve (HTTPS, tailnet-only, no router port).

- **HTTPS off `localhost`.** Resolved in M2C: Tailscale Serve terminates HTTPS for the API, and the PWA is served over HTTPS from Netlify, so both are secure contexts.
- **Single `ALLOWED_ORIGIN`.** The API's CORS allows exactly one PWA origin. Wherever the PWA is hosted (Tailscale Serve, or the public Netlify demo), the API's `ALLOWED_ORIGIN` must match it.
- **Token in `localStorage`.** It is readable by any script on the origin, so the strict `script-src 'self'` CSP carries the weight. A future option is exchanging the long-lived token for a short-lived session token.
