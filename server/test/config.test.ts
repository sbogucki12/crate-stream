/**
 * Boot-time configuration fails closed: weak secrets and widened CORS origins
 * stop the server from starting rather than running insecurely.
 */
import fs from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { ConfigError, loadConfig, MIN_TOKEN_LENGTH } from '../src/config.js';
import { makeTempDir } from './helpers/fixtures.js';

const root = makeTempDir('config');
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const TOKEN = 'k'.repeat(MIN_TOKEN_LENGTH);
const env = (over: Record<string, string | undefined> = {}): NodeJS.ProcessEnv => ({
  MUSIC_ROOT: root,
  API_TOKEN: TOKEN,
  ALLOWED_ORIGIN: 'https://crate.example.com',
  ...over,
});

describe('loadConfig', () => {
  it('accepts a valid configuration and binds to loopback by default', () => {
    const c = loadConfig(env());
    expect(c.host).toBe('127.0.0.1');
    expect(c.port).toBe(4000);
    expect(c.allowedOrigin).toBe('https://crate.example.com');
  });

  it('normalises a trailing slash on the origin', () => {
    expect(loadConfig(env({ ALLOWED_ORIGIN: 'http://localhost:5173/' })).allowedOrigin).toBe('http://localhost:5173');
  });

  it.each([
    ['missing', undefined],
    ['too short', 'k'.repeat(MIN_TOKEN_LENGTH - 1)],
    ['the .env.example placeholder', 'replace-with-a-long-random-token'],
  ])('refuses to boot with an API_TOKEN that is %s', (_name, token) => {
    expect(() => loadConfig(env({ API_TOKEN: token }))).toThrow(ConfigError);
  });

  it('never echoes the token in the error message', () => {
    const weak = 'short-but-secret-value';
    try {
      loadConfig(env({ API_TOKEN: weak }));
      expect.unreachable();
    } catch (err) {
      expect((err as Error).message).not.toContain(weak);
    }
  });

  it.each([
    ['bare wildcard', '*'],
    ['wildcard subdomain', 'https://*.ts.net'],
    ['wildcard inside a label', 'https://crate*.example.com'],
    ['a path', 'https://crate.example.com/app'],
    ['a query', 'https://crate.example.com?x=1'],
    ['the opaque "null" origin', 'null'],
    ['a non-HTTP scheme', 'file:///srv/app'],
    ['a javascript: URL', 'javascript:alert(1)'],
    ['two origins', 'https://a.example.com,https://b.example.com'],
    ['missing', undefined],
  ])('fails closed on an ALLOWED_ORIGIN with %s', (_name, origin) => {
    expect(() => loadConfig(env({ ALLOWED_ORIGIN: origin }))).toThrow(ConfigError);
  });

  it.each(['0', '65536', 'abc', '80.5'])('rejects PORT=%s', (port) => {
    expect(() => loadConfig(env({ PORT: port }))).toThrow(ConfigError);
  });

  it('rejects a MUSIC_ROOT that does not exist', () => {
    expect(() => loadConfig(env({ MUSIC_ROOT: `${root}-does-not-exist` }))).toThrow(ConfigError);
  });
});
