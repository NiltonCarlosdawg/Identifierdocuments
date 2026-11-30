import { expect, test } from "@playwright/test";

/**
 * Sugestões para os campos do documento: com a IA desligada (por omissão), as regras lêem o NIF
 * e o total no texto guardado; a pessoa vê de onde veio cada valor e confirma. O administrador
 * liga o assistente de IA em Configurações → Organização.
 */
const api = process.env.E2E_API_URL || "http://127.0.0.1:3002";
const suffix = `af${Date.now().toString(36)}`;
const email = `e2e-${suffix}@test.docid`;
const password = "testpass123";

test("sugerir os campos a partir do texto do documento e ligar o assistente de IA", async ({ page, request }) => {
  expect((await request.post(`${api}/tenants`, {
    data: { name: `Empresa ${suffix}`, slug: suffix, adminEmail: email, adminPassword: password, identifierPrefix: "AFE", termsAccepted: true },
  })).ok()).toBeTruthy();
  const token = (await (await request.post(`${api}/auth/login`, { data: { email, password } })).json()).data.token;
  const auth = { Authorization: `Bearer ${token}` };
  const ident = (await (await request.post(`${api}/identifiers/generate`, { headers: auth, data: { categoryId: "FAT" } })).json()).data.identifier;
  const factura = `FACTURA ${ident}\nCliente: Construtora Kwanza Norte, Lda\nNIF: 5417 0123 45\nSubtotal: 2.000.000,00 Kz\nTotal a pagar: 2.280.000,00 Kz\n`;
  const up = await request.post(`${api}/documents/attach`, {
    headers: auth, multipart: { identifier: ident, file: { name: "factura.txt", mimeType: "text/plain", buffer: Buffer.from(factura) } },
  });
  expect(up.ok(), await up.text()).toBeTruthy();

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
  await page.getByRole("link", { name: "Documentos" }).click();
  await page.getByTestId("document-row").filter({ hasText: ident }).click();

  const fields = page.getByTestId("document-fields");
  await fields.getByTestId("fields-suggest").click();
  await expect(fields.getByTestId("fields-suggest-note")).toContainText("por regras automáticas");
  await expect(fields.getByTestId("fields-suggest-note")).toContainText("Configurações → Organização");
  await expect(fields.getByTestId("fields-nif")).toHaveValue("5417012345");
  await expect(fields.getByTestId("fields-amount-input")).toHaveValue("2280000,00");
  await expect(fields.getByTestId("fields-hint").first()).toContainText("NIF: 5417 0123 45");
  // A outra parte, as regras não a sabem: escreve-a a pessoa.
  await fields.getByTestId("fields-counterparty").fill("Construtora Kwanza Norte, Lda");
  await fields.getByTestId("fields-save").click();
  await expect(fields.getByTestId("fields-amount")).toHaveText("2 280 000,00 Kz");
  await expect(fields).toContainText("5417012345");

  // Configurações → Organização: o administrador liga o assistente de IA (fica guardado).
  await page.goto("/configuracoes");
  await page.getByRole("button", { name: "Organização" }).click();
  const box = page.getByTestId("ai-document-text");
  await expect(box).toBeEnabled(); // já leu o estado da organização
  await expect(box).not.toBeChecked();
  await expect(page.getByTestId("ai-privacy")).toContainText("Groq, nos Estados Unidos");
  const saved = page.waitForResponse(r => r.url().endsWith("/tenants/me") && r.request().method() === "PATCH");
  await box.check();
  await expect(box).toBeChecked();
  expect((await saved).ok()).toBeTruthy();
  const me = await (await request.get(`${api}/tenants/me`, { headers: auth })).json();
  expect(me.data.aiDocumentText).toBe(true);
});
