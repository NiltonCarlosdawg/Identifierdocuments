import { expect, test } from "@playwright/test";

/** Janela "Novidades": abre depois de uma actualização, fecha em "Entendi" e reabre pelo menu. */
const suffix = `wn${Date.now().toString(36)}`;
const email = `e2e-${suffix}@test.docid`;
const password = "testpass123";
const apiBaseUrl = process.env.E2E_API_URL || "http://127.0.0.1:3002";

test("abre depois do login com as notas da versão, não volta a abrir e reabre pelo menu", async ({ page, request }) => {
  // Organização própria, criada pela API (o onboarding pela interface está em screens.spec.ts).
  const created = await request.post(`${apiBaseUrl}/tenants`, {
    data: { name: `Org ${suffix}`, slug: suffix, adminEmail: email, adminPassword: password, identifierPrefix: "WNE", termsAccepted: true },
  });
  expect(created.ok()).toBeTruthy();

  await page.addInitScript((base) => {
    // Como quem vinha da 1.2.11: ainda não havia registo da última versão vista.
    if (!sessionStorage.getItem("wn-started")) {
      sessionStorage.setItem("wn-started", "1");
      localStorage.removeItem("docid.whatsNew.lastSeenVersion");
    }
    localStorage.setItem("docid-config", JSON.stringify({
      state: { apiBaseUrl: base, theme: "dark", avatar: null, defaultScanner: null, defaultPrinter: null, notificationPrefs: {} },
      version: 0,
    }));
  }, apiBaseUrl);

  await page.goto("/login");
  await page.getByTestId("login-email").fill(email);
  await page.getByTestId("login-password").fill(password);
  await page.getByTestId("login-submit").click();

  const dialog = page.getByTestId("whats-new");
  await expect(dialog).toBeVisible();
  await expect(page.getByRole("dialog")).toContainText(/Novidades da versão \d+\.\d+\.\d+/);
  await expect(dialog).toContainText("Novidades");
  await page.getByTestId("whats-new-close").click();
  await expect(dialog).toBeHidden();

  // Já vista: recarregar não a volta a abrir.
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(page.getByTestId("whats-new")).toBeHidden();

  // Reabre pelo menu do utilizador.
  await page.getByRole("button", { name: "Administrador" }).click();
  await page.getByTestId("menu-whats-new").click();
  await expect(page.getByTestId("whats-new")).toBeVisible();
});
