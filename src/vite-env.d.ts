/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly DEV: boolean
  readonly VITE_CRIBL_API_URL?: string
  readonly VITE_CRIBL_BASE_URL?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

/** Injected by Vite's `define` from package.json — see vite.config.ts. */
declare const __APP_VERSION__: string
