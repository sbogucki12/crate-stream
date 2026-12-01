/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Public API origin. Never put secrets in VITE_* variables — they ship to the browser. */
  readonly VITE_API_ORIGIN?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
