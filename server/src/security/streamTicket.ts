/**
 * Short-lived, single-track signed stream tickets.
 *
 * WHY: a native `<audio src>` element cannot send an `Authorization` header,
 * but it handles Range requests and seeking by itself. So an authenticated
 * client asks for a ticket (`POST /api/tracks/:id/stream-ticket`) and gets a
 * URL like `/api/tracks/:id/stream?exp=…&sig=…` that the media element can
 * load directly. The ticket:
 *   - is bound to exactly one track id (the id is inside the MAC),
 *   - expires (`exp` is inside the MAC, so it can't be extended),
 *   - is signed with a key DERIVED from API_TOKEN, never the token itself.
 *
 * KEY DERIVATION: HKDF-SHA256(ikm = API_TOKEN, salt = "crate-stream:ticket:v1").
 * Domain separation means a ticket signature is useless as anything else, and
 * the raw bearer secret is never the HMAC key. Bumping the salt's version
 * invalidates every outstanding ticket at once.
 *
 * Tickets are stateless: there is no revocation list. The short TTL is the
 * revocation mechanism, and rotating API_TOKEN kills all tickets immediately.
 */
import crypto from 'node:crypto';

const KEY_SALT = 'crate-stream:ticket:v1';
const KEY_INFO = 'hmac-sha256 stream ticket signing key';
const KEY_BYTES = 32;
const SIG_BYTES = 32; // SHA-256 output

export const DEFAULT_TICKET_TTL_SECONDS = 600;
/** Upper bound for both issuing and accepting tickets. */
export const MAX_TICKET_TTL_SECONDS = 3600;

/**
 * Duration-aware ticket lifetime: twice the track's length, so a listener can
 * pause, scrub back, or replay an extended mix or a long DJ set without the
 * ticket expiring mid-listen. Clamped to [DEFAULT, MAX]: short tracks still get
 * the default 600 s, and nothing ever exceeds the 3600 s hard cap that
 * `verifyStreamTicket` enforces. Unknown, non-finite, or negative durations
 * fall back to the default.
 */
export function ticketTtlForDuration(durationSec: number | null | undefined): number {
  const d = typeof durationSec === 'number' && Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0;
  return Math.min(MAX_TICKET_TTL_SECONDS, Math.max(DEFAULT_TICKET_TTL_SECONDS, Math.ceil(d * 2)));
}

/** `exp` is unix seconds: digits only, no sign, no exponent, no leading `+`. */
const EXP_PATTERN = /^[0-9]{1,12}$/;
/** base64url, unpadded. */
const SIG_PATTERN = /^[A-Za-z0-9_-]+$/;

export interface SignedTicket {
  /** Expiry as unix seconds, stringified exactly as it was signed. */
  exp: string;
  /** base64url(HMAC-SHA256(key, `${trackId}:${exp}`)). */
  sig: string;
}

export interface StreamTicketSigner {
  signStreamTicket(trackId: string, ttlSeconds?: number, nowMs?: number): SignedTicket;
  verifyStreamTicket(trackId: string, exp: string, sig: string, nowMs?: number): boolean;
}

/** HKDF-derived signing key. Exported for unit tests only. */
export function deriveTicketKey(apiToken: string): Buffer {
  return Buffer.from(crypto.hkdfSync('sha256', apiToken, KEY_SALT, KEY_INFO, KEY_BYTES));
}

/**
 * Builds a signer bound to one derived key. A factory (rather than module
 * state) keeps the key out of globals and lets tests use independent keys.
 */
export function createStreamTicketSigner(apiToken: string): StreamTicketSigner {
  if (!apiToken) throw new Error('createStreamTicketSigner requires a non-empty secret');
  const key = deriveTicketKey(apiToken);

  const mac = (trackId: string, exp: string): Buffer =>
    crypto.createHmac('sha256', key).update(`${trackId}:${exp}`, 'utf8').digest();

  return {
    signStreamTicket(trackId, ttlSeconds = DEFAULT_TICKET_TTL_SECONDS, nowMs = Date.now()) {
      if (!Number.isInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > MAX_TICKET_TTL_SECONDS) {
        throw new RangeError(`ttlSeconds must be an integer between 1 and ${MAX_TICKET_TTL_SECONDS}`);
      }
      const exp = String(Math.floor(nowMs / 1000) + ttlSeconds);
      return { exp, sig: mac(trackId, exp).toString('base64url') };
    },

    verifyStreamTicket(trackId, exp, sig, nowMs = Date.now()) {
      if (typeof exp !== 'string' || typeof sig !== 'string') return false;
      if (!EXP_PATTERN.test(exp) || !SIG_PATTERN.test(sig)) return false;

      const expSec = Number(exp);
      const nowSec = Math.floor(nowMs / 1000);
      // Expired (exp is the first second the ticket is NO longer valid).
      if (expSec <= nowSec) return false;
      // Defence in depth: even a validly-signed ticket can't claim to live
      // longer than we would ever issue.
      if (expSec > nowSec + MAX_TICKET_TTL_SECONDS) return false;

      const provided = Buffer.from(sig, 'base64url');
      // Lenient base64 decoders ignore stray trailing bits; require the
      // canonical encoding so each ticket has exactly one valid spelling.
      if (provided.length !== SIG_BYTES || provided.toString('base64url') !== sig) return false;

      // Length is checked above (it's public: always 32 bytes), so
      // timingSafeEqual can't throw and leaks nothing about the expected MAC.
      return crypto.timingSafeEqual(provided, mac(trackId, exp));
    },
  };
}
