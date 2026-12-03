/**
 * Writes web/public/_headers (Netlify) from web/csp.ts.
 *   npm run headers -w web
 * Runs on Node's built-in TypeScript type stripping (Node >= 22.18 / 23.6).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderNetlifyHeaders } from '../csp.ts';

const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public/_headers');
fs.writeFileSync(out, renderNetlifyHeaders());
console.log('wrote web/public/_headers');
