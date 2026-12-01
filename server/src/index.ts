/**
 * Server entry point: load config → open DB → scan library → listen.
 */
import { buildApp } from './app.js';
import { ConfigError, loadConfig, loadDotEnv } from './config.js';
import { openDatabase, TrackRepository } from './db.js';
import { scanLibrary } from './scanner.js';
import { PathJail } from './security/pathJail.js';

async function main(): Promise<void> {
  loadDotEnv();
  const config = loadConfig();

  const db = openDatabase(config.dbPath);
  const repo = new TrackRepository(db);
  const jail = new PathJail(config.musicRoot);

  const app = await buildApp({
    apiToken: config.apiToken,
    allowedOrigin: config.allowedOrigin,
    repo,
    jail,
  });

  // Scan in the background so the API is reachable immediately; existing
  // index rows remain servable while the rescan runs.
  scanLibrary(jail, repo, { warn: (msg) => app.log.warn(msg) })
    .then((summary) => app.log.info({ summary }, 'Library scan complete'))
    .catch((err: unknown) => app.log.error({ err }, 'Library scan failed'));

  await app.listen({ host: config.host, port: config.port });

  const shutdown = async () => {
    await app.close();
    db.close();
    process.exit(0);
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

main().catch((err: unknown) => {
  // Config errors are expected operator mistakes: print the message only.
  if (err instanceof ConfigError) console.error(`Configuration error: ${err.message}`);
  else console.error(err);
  process.exit(1);
});
