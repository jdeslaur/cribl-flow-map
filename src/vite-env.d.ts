/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly DEV: boolean
  readonly VITE_CRIBL_API_URL?: string
  readonly VITE_CRIBL_AUTH_TOKEN?: string
  readonly VITE_CRIBL_BASE_URL?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
