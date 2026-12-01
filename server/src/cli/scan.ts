/**
 * One-shot library scan: `npm run scan`. Useful after adding music without
 * restarting the server. Only the library's *relative* structure is ever
 * logged — absolute paths stay out of terminal scrollback and CI logs.
 */
import { ConfigError, loadConfig, loadDotEnv } from '../config.js';
import { openDatabase, TrackRepository } from '../db.js';
import { scanLibrary } from '../scanner.js';
import { PathJail } from '../security/pathJail.js';

try {
  loadDotEnv();
  const config = loadConfig();
  const db = openDatabase(config.dbPath);
  const repo = new TrackRepository(db);
  const summary = await scanLibrary(new PathJail(config.musicRoot), repo, { warn: (m) => console.warn(m) });
  console.log('Scan complete:', summary);
  console.log('Library stats:', repo.stats());
  db.close();
} catch (err) {
  if (err instanceof ConfigError) console.error(`Configuration error: ${err.message}`);
  else console.error(err);
  process.exit(1);
}
