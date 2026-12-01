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
3. **Stream:** `GET /api/tracks/:id/stream` looks up the id, **re-resolves the stored relative path through the jail**, `stat`s the file, parses `Range`, and pipes `fs.createReadStream(path, {start, end})`.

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

- All `/api/*` routes except `/api/health` sit inside an encapsulated Fastify plugin whose `onRequest` hook enforces `Authorization: Bearer <API_TOKEN>`. A route can't be added there without auth.
- **Timing-safe comparison:** both sides are SHA-256'd to fixed-length digests, then `crypto.timingSafeEqual`. This avoids both early-exit and length leaks.
- The token must be at least 32 characters, and the `.env.example` placeholder is refused at boot (fail closed).
- Rate limiting is registered **before** auth, so failed guesses count against the budget. The default is 300 req/min/IP, and the stream route gets 1200 req/min because players issue many Range requests while seeking.
- `trustProxy` is `false`, so `X-Forwarded-For` can't be spoofed to dodge limits. Enable it explicitly only behind a known reverse proxy.
- Track ids are deterministic hashes of relative paths. They are **identifiers, not secrets**. Authorization never relies on ids being unguessable.

### 2.3 CORS and browser-side attacks

- CORS uses an origin **function** that exactly matches `ALLOWED_ORIGIN`. Other origins get no `Access-Control-Allow-*` headers. Only `GET`/`HEAD`, only the `Authorization`/`Range`/`If-Range` request headers, and no credentials mode (we use bearer tokens, not cookies, so CSRF via ambient cookies doesn't apply).
- `ALLOWED_ORIGIN` must be a bare origin. Paths and wildcards are rejected at boot.
- The API sends Helmet headers plus `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`, since it never serves HTML. `Cross-Origin-Resource-Policy: same-site` lets the PWA on another port of the same host load audio. Revisit this if the API and PWA are deployed on different sites.
- The PWA CSP (`web/csp.ts`) is `script-src 'self'` with **no inline scripts or styles** in production, and `connect-src`/`media-src` are restricted to `'self'` plus the API origin. This matters because tag text (title/artist) is attacker-controllable input that will be rendered in Milestone 2. React escapes it by default, and CSP is the backstop. The dev server relaxes `script-src 'unsafe-inline'` and `ws:` for HMR only.
- Only `VITE_`-prefixed variables reach the browser bundle. `vite.config.ts` loads the root `.env` with that prefix filter, so `API_TOKEN` can't be inlined by accident.

### 2.4 Secret and host-detail hygiene

- No paths, usernames, IPs or secrets in source. Config comes from env or a gitignored `.env`, and `.env.example` has placeholders only.
- `.gitignore` excludes `.env*`, databases, `data/`, and all `*.flac`/`*.mp3`. Test fixtures are **synthesised at runtime** into the OS temp dir.
- The logger redacts `req.headers.authorization`. Scanner warnings log library-relative paths only. Errors never include stack traces or paths in responses.
- `npm run check:secrets` scans the tree for Windows/macOS/Linux home paths, private IPv4s, emails, private keys, and token-shaped strings.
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

## 4. Known design questions (carried into Milestone 2)

- **`<audio>` can't send an `Authorization` header.** A plain `<audio src=…/stream>` will get `401`. Options: (a) short-lived, HMAC-signed, single-track stream URLs (`?sig=&exp=`) issued by an authenticated endpoint. This is preferred because it keeps native Range and seeking in the media element. (b) `fetch` + MediaSource, which is complex for FLAC. (c) A service worker that injects the header. Must decide before building the player.
- **Token storage in the PWA.** It's a long-lived bearer secret, so the decision is between memory-only, IndexedDB, and exchanging it for a short-lived session token.
- **HTTPS on the LAN.** PWAs (service workers, installability) require a secure context off `localhost`.
