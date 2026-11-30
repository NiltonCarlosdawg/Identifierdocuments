import { expect, test } from "@playwright/test";

/**
 * Campos do documento (Fase 1): preencher a outra parte, o NIF, o valor e a validade no painel,
 * ver "Expira em N dias" na lista, filtrar por validade e pesquisar pelo NIF.
 */
const api = process.env.E2E_API_URL || "http://127.0.0.1:3002";
const suffix = `df${Date.now().toString(36)}`;
const email = `e2e-${suffix}@test.docid`;
const password = "testpass123";
const pdf = (title: string) => `%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF ${title}`;

test("preencher os dados do documento, filtrar por validade e pesquisar pelo NIF", async ({ page, request }) => {
  expect((await request.post(`${api}/tenants`, {
    data: { name: `Empresa ${suffix}`, slug: suffix, adminEmail: email, adminPassword: password, identifierPrefix: "DFE", termsAccepted: true },
  })).ok()).toBeTruthy();
  const token = (await (await request.post(`${api}/auth/login`, { data: { email, password } })).json()).data.token;
  const auth = { Authorization: `Bearer ${token}` };
  const idents: string[] = [];
  for (const [cat, name] of [["CPS", "contrato-manutencao.pdf"], ["PROP", "proposta.pdf"]]) {
    const ident = (await (await request.post(`${api}/identifiers/generate`, { headers: auth, data: { categoryId: cat } })).json()).data.identifier;
    idents.push(ident);
    const up = await request.post(`${api}/documents/attach`, { headers: auth, multipart: { identifier: ident, file: { name, mimeType: "application/pdf", buffer: Buffer.from(pdf(name)) } } });
    expect(up.ok()).toBeTruthy();
  }
  const [contract] = idents;
  const in10 = new Date(Date.now() + 10 * 86_400_000);
  const p = (n: number) => String(n).padStart(2, "0");
  const validUntil = `${in10.getFullYear()}-${p(in10.getMonth() + 1)}-${p(in10.getDate())}`;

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

  // Abrir o contrato e preencher os dados.
  await page.getByTestId("document-row").filter({ hasText: contract }).click();
  const fields = page.getByTestId("document-fields");
  await fields.getByTestId("fields-edit").click();
  await fields.getByTestId("fields-counterparty").fill("Construtora Kwanza Norte, Lda");
  await fields.getByTestId("fields-nif").fill("5417 0123 45");
  await fields.getByTestId("fields-amount-input").fill("2.500.000,00");
  await fields.getByTestId("fields-valid-until").fill(validUntil);
  await fields.getByTestId("fields-save").click();
  await expect(fields.getByTestId("fields-amount")).toHaveText("2 500 000,00 Kz");
  await expect(fields).toContainText("5417012345");
  await expect(fields.getByTestId("validity-badge")).toHaveText("Expira em 10 dias");

  // NIF inválido: a API recusa e o painel mostra porquê.
  await fields.getByTestId("fields-edit").click();
  await fields.getByTestId("fields-nif").fill("123");
  await fields.getByTestId("fields-save").click();
  await expect(fields.getByRole("alert")).toContainText("NIF inválido");
  await fields.getByRole("button", { name: "Cancelar" }).click();

  // Na lista: etiqueta da validade, filtro "A expirar" e pesquisa pelo NIF.
  const rows = page.getByTestId("document-row");
  await expect(rows.filter({ hasText: contract }).getByTestId("validity-badge")).toHaveText("Expira em 10 dias");
  await page.getByTestId("documents-filters-toggle").click();
  await page.getByTestId("documents-filter-validity").selectOption("expiring");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(contract);
  await page.getByTestId("documents-filter-validity").selectOption("none");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(idents[1]);
  await page.getByTestId("documents-filter-validity").selectOption("");
  await page.getByTestId("documents-search").fill("5417012345");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(contract);
});
