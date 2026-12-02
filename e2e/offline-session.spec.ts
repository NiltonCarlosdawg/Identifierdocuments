import { expect, test } from "@playwright/test";

/** 48 horas sem ligação ao servidor: aviso nas últimas 12 horas, depois a sessão termina. */
const api = process.env.E2E_API_URL || "http://127.0.0.1:3002";
const suffix = `of${Date.now().toString(36)}`;
const email = `e2e-${suffix}@test.docid`;
const password = "testpass123";

test("sem ligação: aviso perto das 48 horas e logout ao fim delas", async ({ page, request }) => {
  expect((await request.post(`${api}/tenants`, {
    data: { name: `Empresa ${suffix}`, slug: suffix, adminEmail: email, adminPassword: password, identifierPrefix: "OFS", termsAccepted: true },
  })).ok()).toBeTruthy();
  await page.clock.install({ time: new Date() });
  await page.addInitScript((base) => {
    localStorage.setItem("docid.whatsNew.lastSeenVersion", "999.0.0");
    localStorage.setItem("docid-config", JSON.stringify({
      state: { apiBaseUrl: base, theme: "dark", avatar: null, defaultScanner: null, defaultPrinter: null, notificationPrefs: {} }, version: 0,
    }));
  }, api);
  await page.goto("/login");
  await page.getByTestId("login-email").fill(email);
  await page.getByTestId("login-password").fill(password);
  await page.getByTestId("login-submit").click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId("offline-session-banner")).toHaveCount(0);

  // Sem ligação ao servidor a partir daqui (depois de o Dashboard acabar de carregar: uma resposta
  // que chegasse depois de o relógio avançar contava como contacto com o servidor).
  await page.waitForLoadState("networkidle");
  await page.route(`${api}/**`, (route) => route.abort("internetdisconnected"));

  await page.clock.fastForward("37:00:00");
  await expect(page.getByTestId("offline-session-banner")).toContainText("a sessão termina dentro de 11 horas");

  await page.clock.fastForward("12:00:00");
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByTestId("login-offline-notice")).toContainText("48 horas sem ligação ao servidor");
});
