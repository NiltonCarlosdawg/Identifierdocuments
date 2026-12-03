import { expect, test } from "@playwright/test";

/** Integrações: o administrador cria uma chave, um programa arquiva uma factura com ela e a chave é revogada. */
const API = process.env.E2E_API_URL || "http://127.0.0.1:3002";
const tag = Date.now().toString(36);
const email = `integ-${tag}@test.docid`;
const password = "testpass123";
const SHOTS = process.env.E2E_SHOTS;

test("chave de API: criar, arquivar uma factura e revogar", async ({ page, request }) => {
  expect((await request.post(`${API}/tenants`, {
    data: { name: `Integra ${tag}`, slug: `integ-${tag}`, adminEmail: email, adminPassword: password, identifierPrefix: "IT", termsAccepted: true },
  })).ok()).toBeTruthy();

  await page.addInitScript((base) => {
    localStorage.setItem("docid.whatsNew.lastSeenVersion", "999.0.0");
    localStorage.setItem("docid-config", JSON.stringify({
      state: { apiBaseUrl: base, theme: "dark", avatar: null, defaultScanner: null, defaultPrinter: null, notificationPrefs: {} }, version: 0,
    }));
  }, API);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/login", { waitUntil: "domcontentloaded" });
  await page.getByTestId("login-email").fill(email);
  await page.getByTestId("login-password").fill(password);
  await page.getByTestId("login-password").press("Enter");
  await expect(page).not.toHaveURL(/login/);

  await page.goto("/configuracoes", { waitUntil: "domcontentloaded" });
  await page.getByRole("tab", { name: "Integrações" }).click();
  await page.getByTestId("integrations-new-key").click();
  await page.getByTestId("integrations-key-name").fill("SuaFatura");
  await page.getByTestId("integrations-create").click();
  const key = (await page.getByTestId("integrations-key-value").textContent())!.trim();
  expect(key).toMatch(/^did_/);
  await expect(page.getByTestId("integrations-keys")).toContainText("SuaFatura");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/integrations.png`, fullPage: true });

  // O "programa" arquiva uma factura com a chave.
  const res = await request.post(`${API}/integrations/v1/documents`, {
    headers: { Authorization: `Bearer ${key}` },
    multipart: {
      file: { name: "FT_A2026_63.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n% FT A2026/63\n%%EOF") },
      categoryId: "FAT", externalSystem: "SuaFatura", externalRef: "FT A2026/63", counterparty: "Cliente Exemplo, Lda",
    },
  });
  expect(res.status()).toBe(201);
  const identifier = (await res.json()).data.identifier;

  await page.goto(`/documentos?q=${encodeURIComponent(identifier)}`, { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("document-row")).toHaveCount(1);

  await page.goto("/configuracoes", { waitUntil: "domcontentloaded" });
  await page.getByRole("tab", { name: "Integrações" }).click();
  await page.getByRole("button", { name: "Revogar a chave SuaFatura" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Revogar" }).click();
  await expect(page.getByTestId("integrations-keys")).toContainText("Revogada");
  expect((await request.get(`${API}/integrations/v1`, { headers: { Authorization: `Bearer ${key}` } })).status()).toBe(401);
});
