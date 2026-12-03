import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { redactUrlForLog } from '../src/http/logRedaction.js';
import {
  createStreamTicketSigner,
  DEFAULT_TICKET_TTL_SECONDS,
  deriveTicketKey,
  MAX_TICKET_TTL_SECONDS,
  ticketTtlForDuration,
} from '../src/security/streamTicket.js';

// Clearly-fake test secrets — never real credentials.
const SECRET = `test-secret-${'a'.repeat(40)}`;
const OTHER_SECRET = `test-secret-${'b'.repeat(40)}`;
const TRACK = '0b5e2f3a-1c2d-8e4f-9a0b-1c2d3e4f5a6b';
const OTHER_TRACK = '0b5e2f3a-1c2d-8e4f-9a0b-1c2d3e4f5a6c';
const NOW = 1_800_000_000_000; // fixed clock (ms)

const signer = createStreamTicketSigner(SECRET);

/** Flips one bit in the decoded signature and re-encodes canonically. */
function tamper(sig: string): string {
  const bytes = Buffer.from(sig, 'base64url');
  bytes[0] = bytes[0]! ^ 0x01;
  return bytes.toString('base64url');
}

describe('signStreamTicket', () => {
  it('returns exp = now + ttl (unix seconds) and a 32-byte base64url sig', () => {
    const { exp, sig } = signer.signStreamTicket(TRACK, 600, NOW);
    expect(exp).toBe(String(NOW / 1000 + 600));
    expect(sig).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(sig, 'base64url')).toHaveLength(32);
  });

  it('defaults to a 600-second TTL', () => {
    expect(DEFAULT_TICKET_TTL_SECONDS).toBe(600);
    expect(signer.signStreamTicket(TRACK, undefined, NOW).exp).toBe(String(NOW / 1000 + 600));
  });

  it('is HMAC-SHA256 over "trackId:exp" with an HKDF-derived key, not the raw secret', () => {
    const { exp, sig } = signer.signStreamTicket(TRACK, 600, NOW);
    const expected = crypto.createHmac('sha256', deriveTicketKey(SECRET)).update(`${TRACK}:${exp}`).digest('base64url');
    expect(sig).toBe(expected);
    const withRawSecret = crypto.createHmac('sha256', SECRET).update(`${TRACK}:${exp}`).digest('base64url');
    expect(sig).not.toBe(withRawSecret);
    expect(deriveTicketKey(SECRET).equals(Buffer.from(SECRET))).toBe(false);
  });

  it.each([0, -1, 1.5, MAX_TICKET_TTL_SECONDS + 1, Number.NaN])('rejects invalid ttlSeconds %s', (ttl) => {
    expect(() => signer.signStreamTicket(TRACK, ttl, NOW)).toThrow(RangeError);
  });
});

describe('verifyStreamTicket', () => {
  const { exp, sig } = signer.signStreamTicket(TRACK, 600, NOW);

  it('accepts a valid, unexpired ticket for the same track', () => {
    expect(signer.verifyStreamTicket(TRACK, exp, sig, NOW)).toBe(true);
    expect(signer.verifyStreamTicket(TRACK, exp, sig, NOW + 599_000)).toBe(true);
  });

  it('rejects an expired ticket (at and after exp)', () => {
    expect(signer.verifyStreamTicket(TRACK, exp, sig, NOW + 600_000)).toBe(false);
    expect(signer.verifyStreamTicket(TRACK, exp, sig, NOW + 3_600_000)).toBe(false);
  });

  it('rejects a tampered signature', () => {
    expect(signer.verifyStreamTicket(TRACK, exp, tamper(sig), NOW)).toBe(false);
  });

  it('rejects a ticket presented for a different track id', () => {
    expect(signer.verifyStreamTicket(OTHER_TRACK, exp, sig, NOW)).toBe(false);
  });

  it('rejects an extended exp (exp is covered by the MAC)', () => {
    expect(signer.verifyStreamTicket(TRACK, String(Number(exp) + 60), sig, NOW)).toBe(false);
  });

  it('rejects tickets signed with a different secret', () => {
    const other = createStreamTicketSigner(OTHER_SECRET).signStreamTicket(TRACK, 600, NOW);
    expect(signer.verifyStreamTicket(TRACK, other.exp, other.sig, NOW)).toBe(false);
  });

  it.each([
    ['empty', ''],
    ['negative', '-1'],
    ['signed positive', `+${exp}`],
    ['decimal', `${exp}.0`],
    ['exponent', '1e12'],
    ['hex', '0x6b49d200'],
    ['whitespace', ` ${exp}`],
    ['non-numeric', 'never'],
    ['too long', '9'.repeat(13)],
    ['Infinity', 'Infinity'],
  ])('rejects malformed exp (%s)', (_label, badExp) => {
    expect(signer.verifyStreamTicket(TRACK, badExp, sig, NOW)).toBe(false);
  });

  it('rejects a validly-signed exp beyond the maximum TTL window', () => {
    const farFuture = String(NOW / 1000 + MAX_TICKET_TTL_SECONDS + 1);
    const forged = crypto.createHmac('sha256', deriveTicketKey(SECRET)).update(`${TRACK}:${farFuture}`).digest('base64url');
    expect(signer.verifyStreamTicket(TRACK, farFuture, forged, NOW)).toBe(false);
  });

  it.each([
    ['empty', ''],
    ['truncated', sig.slice(0, -1)],
    ['too short', sig.slice(0, 10)],
    ['extended', `${sig}AA`],
    ['double length', sig + sig],
  ])('rejects a length-mismatched sig (%s) without throwing', (_label, badSig) => {
    expect(() => signer.verifyStreamTicket(TRACK, exp, badSig, NOW)).not.toThrow();
    expect(signer.verifyStreamTicket(TRACK, exp, badSig, NOW)).toBe(false);
  });

  it('rejects non-base64url characters and padded/standard-base64 spellings', () => {
    const standard = Buffer.from(sig, 'base64url').toString('base64'); // may contain + / =
    expect(signer.verifyStreamTicket(TRACK, exp, `${sig}=`, NOW)).toBe(false);
    if (standard !== sig) expect(signer.verifyStreamTicket(TRACK, exp, standard, NOW)).toBe(false);
    expect(signer.verifyStreamTicket(TRACK, exp, `${sig.slice(0, -1)}!`, NOW)).toBe(false);
  });

  it('rejects a non-canonical sig spelling (stray trailing bits)', () => {
    // 43 base64url chars carry 258 bits for 256 bits of data; altering only the
    // 2 spare bits decodes to the same bytes but is not the canonical encoding.
    const last = sig.at(-1)!;
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const idx = alphabet.indexOf(last);
    const variant = sig.slice(0, -1) + alphabet[idx ^ 0b01]!;
    expect(Buffer.from(variant, 'base64url').equals(Buffer.from(sig, 'base64url'))).toBe(true);
    expect(signer.verifyStreamTicket(TRACK, exp, variant, NOW)).toBe(false);
  });

  it('rejects non-string inputs defensively', () => {
    expect(signer.verifyStreamTicket(TRACK, 123 as unknown as string, sig, NOW)).toBe(false);
    expect(signer.verifyStreamTicket(TRACK, exp, [sig] as unknown as string, NOW)).toBe(false);
  });
});

describe('redactUrlForLog', () => {
  it.each([
    ['/api/tracks/x/stream?exp=123&sig=abc', '/api/tracks/x/stream?exp=[REDACTED]&sig=[REDACTED]'],
    ['/api/tracks/x/stream?sig=abc&exp=123', '/api/tracks/x/stream?sig=[REDACTED]&exp=[REDACTED]'],
    ['/api/tracks/x/stream?%73ig=abc', '/api/tracks/x/stream?%73ig=[REDACTED]'],
    ['/api/tracks/x/stream?SIG=abc', '/api/tracks/x/stream?SIG=[REDACTED]'],
    ['/api/tracks/x/stream?sig', '/api/tracks/x/stream?sig=[REDACTED]'],
    ['/api/tracks/x/stream?%E0%A4%A=abc', '/api/tracks/x/stream?%E0%A4%A=[REDACTED]'],
    ['/api/tracks?search=night&limit=5', '/api/tracks?search=night&limit=5'],
    ['/api/tracks', '/api/tracks'],
  ])('%s → %s', (input, expected) => {
    expect(redactUrlForLog(input)).toBe(expected);
  });
});

describe('ticketTtlForDuration', () => {
  it.each([
    [null, 600],
    [undefined, 600],
    [0, 600],
    [3, 600], // short fixture: floor wins
    [299.5, 600], // ceil(599) still below the floor
    [300, 600], // exactly 2x = 600
    [300.2, 601], // ceil(600.4)
    [420.5, 841], // 7-min extended mix
    [1799.6, 3600], // ceil(3599.2) = 3600
    [1800, 3600], // exactly at the cap
    [5400, 3600], // 90-min DJ set: capped
  ])('duration %s s -> %i s', (duration, expected) => {
    expect(ticketTtlForDuration(duration)).toBe(expected);
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -100])(
    'falls back to the default for nonsensical duration %s',
    (duration) => {
      expect(ticketTtlForDuration(duration)).toBe(DEFAULT_TICKET_TTL_SECONDS);
    },
  );

  it('always yields a TTL the signer accepts and the verifier honours', () => {
    for (const d of [0, 1, 299, 300.2, 1234.5, 1800, 99_999]) {
      const ttl = ticketTtlForDuration(d);
      expect(ttl).toBeGreaterThanOrEqual(DEFAULT_TICKET_TTL_SECONDS);
      expect(ttl).toBeLessThanOrEqual(MAX_TICKET_TTL_SECONDS);
      const { exp, sig } = signer.signStreamTicket(TRACK, ttl, NOW);
      expect(signer.verifyStreamTicket(TRACK, exp, sig, NOW + (ttl - 1) * 1000)).toBe(true);
      expect(signer.verifyStreamTicket(TRACK, exp, sig, NOW + ttl * 1000)).toBe(false);
    }
  });
});
