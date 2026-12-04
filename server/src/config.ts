/**
 * Environment-driven configuration.
 *
 * WHY: This repo is public. Every machine-specific or secret value (library
 * location, token, origin) comes from the environment / a gitignored `.env`
 * file, never from source. We validate eagerly at startup and refuse to boot
 * with weak or placeholder settings — failing closed is safer than running
 * with, say, an empty API token.
 */
import fs from 'node:fs';
import path from 'node:path';

export interface AppConfig {
  musicRoot: string;
  host: string;
  port: number;
  apiToken: string;
  allowedOrigin: string;
  dbPath: string;
}

/** Minimum token length. 32 chars of base64url ≈ 192 bits of entropy. */
export const MIN_TOKEN_LENGTH = 32;

/** Placeholder values from `.env.example` that must never be used for real. */
const PLACEHOLDER_TOKENS = new Set(['replace-with-a-long-random-token', 'changeme', 'change-me']);

export class ConfigError extends Error {
  override name = 'ConfigError';
}

function required(env: NodeJS.ProcessEnv, key: string): string {
  const value = env[key]?.trim();
  if (!value) throw new ConfigError(`Missing required environment variable ${key}. See .env.example.`);
  return value;
}

/**
 * Loads `.env` (if present) into `process.env` without overriding variables
 * that are already set, so real environment variables win over the file.
 * Uses Node's built-in loader to avoid an extra dependency.
 */
export function loadDotEnv(file = '.env'): void {
  const candidates = [path.resolve(file), path.resolve('..', file)];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      process.loadEnvFile(candidate);
      return;
    }
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const musicRootRaw = required(env, 'MUSIC_ROOT');
  const musicRoot = path.resolve(musicRootRaw);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(musicRoot);
  } catch {
    throw new ConfigError('MUSIC_ROOT does not exist or is not readable.');
  }
  if (!stat.isDirectory()) throw new ConfigError('MUSIC_ROOT must be a directory.');

  const apiToken = required(env, 'API_TOKEN');
  if (apiToken.length < MIN_TOKEN_LENGTH || PLACEHOLDER_TOKENS.has(apiToken)) {
    // Deliberately do not echo the token value back into logs.
    throw new ConfigError(
      `API_TOKEN must be a random secret of at least ${MIN_TOKEN_LENGTH} characters (and not the placeholder).`,
    );
  }

  const portRaw = env.PORT?.trim() || '4000';
  const port = Number(portRaw);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new ConfigError('PORT must be 1–65535.');

  const allowedOrigin = required(env, 'ALLOWED_ORIGIN');
  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(allowedOrigin);
  } catch {
    throw new ConfigError('ALLOWED_ORIGIN must be a valid origin such as http://localhost:5173.');
  }
  // An origin is scheme://host[:port] only. Rejecting paths/wildcards prevents
  // accidentally widening CORS to "*" or to a whole domain. WHATWG URL accepts
  // `*` inside a hostname (`https://*.ts.net` parses), so reject it explicitly:
  // CORS matching is exact, so a "wildcard" would silently match nothing.
  if (
    (parsedOrigin.protocol !== 'https:' && parsedOrigin.protocol !== 'http:') ||
    allowedOrigin.includes('*') ||
    parsedOrigin.origin !== allowedOrigin.replace(/\/$/, '')
  ) {
    throw new ConfigError('ALLOWED_ORIGIN must be a bare origin (scheme://host[:port]) with no path or wildcard.');
  }

  return {
    musicRoot,
    host: env.HOST?.trim() || '127.0.0.1',
    port,
    apiToken,
    allowedOrigin: parsedOrigin.origin,
    dbPath: path.resolve(env.DB_PATH?.trim() || './data/crate-stream.db'),
  };
}
