export const PRODUCTION_API_URL = "https://didall.milvendas.ao";
/** Build local (VITE_API_URL, ver "build:local"): a API local. A produção não aceita pedidos de um browser em localhost (CORS). */
export const LOCAL_API_URL = import.meta.env.VITE_API_URL?.trim().replace(/\/+$/, "") || null;
export const DEFAULT_API_URL = LOCAL_API_URL ?? PRODUCTION_API_URL;
export const MAX_FILE_SIZE = 52_428_800;
export const POLL_INTERVAL = 15000;
export const SYNC_POLL_INTERVAL = 8000;
export const TOAST_DURATION = 5000;
export type Theme = "light" | "dark";
