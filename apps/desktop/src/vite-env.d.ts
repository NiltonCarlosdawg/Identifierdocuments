/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Só para correr localmente (bun run build:local): API local em vez da de produção. */
  readonly VITE_API_URL?: string;
  /** "web" na versão web (bun run build:web); ausente no desktop. */
  readonly VITE_PLATFORM?: string;
}
