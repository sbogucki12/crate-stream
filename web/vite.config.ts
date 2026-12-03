import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';
import { DEFAULT_API_ORIGIN, securityHeaders } from './csp.ts';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export default defineConfig(({ mode }) => {
  // Read the shared root .env, but ONLY `VITE_`-prefixed keys. This is what
  // keeps API_TOKEN / MUSIC_ROOT from ever being inlined into the bundle.
  const env = loadEnv(mode, repoRoot, 'VITE_');
  const apiOrigin = env.VITE_API_ORIGIN || DEFAULT_API_ORIGIN;

  return {
    plugins: [react()],
    envDir: repoRoot,
    envPrefix: 'VITE_',
    server: {
      port: 5173,
      strictPort: true,
      headers: securityHeaders({ apiOrigin, dev: true }),
    },
    preview: {
      port: 5173,
      strictPort: true,
      // Production policy — identical to what the real host must send.
      headers: securityHeaders({ apiOrigin }),
    },
    build: {
      // No source maps in the public build output by default.
      sourcemap: false,
      // Inline nothing as data: URIs for scripts; keeps CSP 'self' meaningful.
      assetsInlineLimit: 0,
    },
  };
});
