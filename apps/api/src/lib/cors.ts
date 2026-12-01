/**
 * Origens autorizadas a chamar a API (CORS).
 *
 * O Tauri 2 usa origens diferentes consoante o sistema:
 * - Windows (e Android): `http://tauri.localhost` por defeito (`useHttpsScheme: false`);
 *   `https://tauri.localhost` só se `useHttpsScheme: true`.
 * - macOS / Linux: `tauri://localhost`.
 * Faltava a origem do Windows, por isso o login falhava na app instalada no Windows.
 */
/** Calculada a partir do ambiente (função para os testes poderem passar outro). */
export function allowedOrigins(env: Record<string, string | undefined> = process.env): string[] {
  return [
    "http://localhost:1420", // vite dev
    "http://127.0.0.1:1420",
    "http://tauri.localhost", // Windows (defeito do Tauri 2)
    "https://tauri.localhost", // Windows com useHttpsScheme
    "tauri://localhost", // macOS / Linux
    // Painel admin/landing (docid.milvendas.ao) em produção.
    ...(env.ADMIN_ORIGIN ? [env.ADMIN_ORIGIN] : []),
    // Versão web da app (app.docid.milvendas.ao) em produção.
    ...(env.WEB_APP_ORIGIN ? [env.WEB_APP_ORIGIN] : []),
    // Origens do frontend em modo browser (dev/e2e); em produção não são aceites.
    ...(env.NODE_ENV === "production" ? [] : [
      "http://localhost:4173", "http://127.0.0.1:4173",
      "http://localhost:5173", "http://127.0.0.1:5173",
      "http://localhost:5174", "http://127.0.0.1:5174",
      "http://localhost:4174", "http://127.0.0.1:4174", // landing nos testes E2E
      "http://localhost:4175", "http://127.0.0.1:4175", // versão web nos testes E2E
    ]),
  ];
}

export const ALLOWED_ORIGINS = allowedOrigins();
