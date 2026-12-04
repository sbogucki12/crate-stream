#!/usr/bin/env node
/**
 * Pre-publish hygiene check: scans tracked-looking source files for things
 * that must never land in a public repo — personal absolute paths, private
 * IPs, and secret-shaped strings. Run with `npm run check:secrets`.
 *
 * This is a tripwire, not a guarantee. It complements .gitignore and review;
 * consider also enabling GitHub secret scanning / push protection.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', 'data', 'coverage']);
const SKIP_FILES = new Set(['.env', 'package-lock.json']);
const TEXT_EXT =
  /\.(ts|tsx|js|mjs|cjs|json|md|html|css|yml|yaml|toml|example|webmanifest|svg|txt)$|^(\.gitignore|\.gitattributes|\.nvmrc|LICENSE|_headers)$/;
/**
 * Public-facing surfaces that MUST be covered. If a refactor ever stops these
 * from being scanned (renamed dir, new skip rule), the check fails loudly
 * instead of silently passing.
 */
const REQUIRED = [
  'explainer_site/index.html',
  'explainer_site/app.js',
  'explainer_site/styles.css',
  'explainer_site/_headers',
  'web/public/_headers',
  'README.md',
  'SECURITY.md',
  'ARCHITECTURE.md',
  'manifest.md',
];

const RULES = [
  { name: 'Windows user profile path', re: /[A-Za-z]:\\+Users\\+(?!Public\\)[A-Za-z0-9._-]+/i },
  { name: 'macOS home path', re: /\/Users\/(?!Shared\/)[A-Za-z0-9._-]+\// },
  { name: 'Linux home path', re: /\/home\/[A-Za-z0-9._-]+\// },
  { name: 'Private IPv4 address', re: /\b(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/ },
  // Tailscale assigns addresses from the CGNAT block 100.64/10 (second octet 64–127).
  { name: 'Tailscale (CGNAT) IPv4 address', re: /\b100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b/ },
  // A real MagicDNS name looks like <host>.tail<hex>.ts.net. Documented
  // placeholders (example / tailnet / tail1234) are allowed.
  {
    name: 'Tailscale MagicDNS hostname',
    re: /\b[a-z0-9-]+\.(?!(?:example|tailnet|tail1234)\.ts\.net\b)[a-z0-9-]+\.ts\.net\b/i,
  },
  { name: 'Email address', re: /\b[A-Za-z0-9._%+-]+@(?!example\.)[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/ },
  { name: 'Private key block', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'GitHub token', re: /\bgh[pousr]_[A-Za-z0-9]{30,}\b/ },
  { name: 'AWS access key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'Generic API key assignment', re: /\b(?:api[_-]?key|secret|password)\s*[:=]\s*['"][^'"\s]{16,}['"]/i },
  { name: 'API_TOKEN with a real-looking value', re: /^API_TOKEN=(?!replace-with-a-long-random-token$).{16,}$/m },
];

/** Lines allowed to match (documented, intentional examples). */
const ALLOW = [/noreply@anthropic\.com/];

const findings = [];
const scanned = new Set();

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(path.join(dir, entry.name));
      continue;
    }
    if (SKIP_FILES.has(entry.name) || !TEXT_EXT.test(entry.name)) continue;
    const file = path.join(dir, entry.name);
    scanned.add(path.relative(ROOT, file).split(path.sep).join('/'));
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    lines.forEach((line, i) => {
      if (ALLOW.some((re) => re.test(line))) return;
      for (const rule of RULES) {
        if (rule.re.test(line)) findings.push(`${path.relative(ROOT, file)}:${i + 1}  [${rule.name}]`);
      }
    });
  }
}

walk(ROOT);
const missing = REQUIRED.filter((rel) => !scanned.has(rel));
if (missing.length) {
  console.error(`✗ Required public files were not scanned (missing or skipped): ${missing.join(', ')}`);
  process.exit(1);
}
if (findings.length) {
  console.error(`✗ ${findings.length} potential leak(s):\n  ${findings.join('\n  ')}`);
  process.exit(1);
}
const siteFiles = [...scanned].filter((f) => f.startsWith('explainer_site/')).length;
console.log(
  `✓ Scanned ${scanned.size} files (incl. ${siteFiles} in explainer_site/, plus both Netlify _headers files): ` +
    'no hardcoded personal paths, private IPs, emails, or secret-shaped strings found.',
);
