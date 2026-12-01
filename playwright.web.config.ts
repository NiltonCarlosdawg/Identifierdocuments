import { defineConfig, devices } from "@playwright/test";

const PORT = 4175;
const BASE_URL = `http://127.0.0.1:${PORT}`;

// Versão web (app.docid.milvendas.ao): a build de apps/desktop com VITE_PLATFORM=web, em dist-web/.
// Construir antes com "bun run build:web" (em apps/desktop); a API de teste em E2E_API_URL.
export default defineConfig({
  testDir: "./e2e",
  testMatch: "web-*.spec.ts",
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: process.env.CI ? "github" : "list",
  use: { baseURL: BASE_URL, trace: "on-first-retry" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `npx vite preview --outDir dist-web --host 127.0.0.1 --port ${PORT} --strictPort`,
    cwd: "apps/desktop",
    url: BASE_URL,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
