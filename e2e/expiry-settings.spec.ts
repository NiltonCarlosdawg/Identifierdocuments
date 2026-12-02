import { expect, test } from "@playwright/test";

/** Avisos de validade: o administrador define 90 dias para uma categoria e a escolha fica guardada. */
const api = process.env.E2E_API_URL || "http://127.0.0.1:3002";
const suffix = `ex${Date.now().toString(36)}`;
const email = `e2e-${suffix}@test.docid`;
const password = "testpass123";

test("exceção de 90 dias para uma categoria, guardada e lida de novo", async ({ page, request }) => {
  expect((await request.post(`${api}/tenants`, {
    data: { name: `Empresa ${suffix}`, slug: suffix, adminEmail: email, adminPassword: password, identifierPrefix: "EXP", termsAccepted: true },
  })).ok()).toBeTruthy();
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

  const open = async () => {
    await page.goto("/configuracoes");
    await page.getByRole("tab", { name: "Organização" }).click();
    return page.getByTestId("expiry-settings");
  };
  let panel = await open();
  await panel.getByLabel("Primeiro aviso por omissão").selectOption("60");
  await panel.getByTestId("expiry-add-rule").click();
  await panel.getByLabel("Categoria").selectOption({ label: "Contrato de Prestação de Serviços" });
  await panel.getByLabel(/Primeiro aviso para CPS/).selectOption("90");
  await panel.getByTestId("expiry-save").click();
  await expect(panel.getByRole("status")).toContainText("Guardado");

  panel = await open();
  await expect(panel.getByLabel("Primeiro aviso por omissão")).toHaveValue("60");
  await expect(panel.getByLabel("Categoria")).toHaveValue("CPS");
  await expect(panel.getByLabel(/Primeiro aviso para CPS/)).toHaveValue("90");
});
