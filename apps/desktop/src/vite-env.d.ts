/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Só para correr localmente (bun run build:local): API local em vez da de produção. */
  readonly VITE_API_URL?: string;
}
