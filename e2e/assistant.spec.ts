import { expect, test } from "@playwright/test";

/**
 * Assistente (IA desligada na organização, como por omissão): a pergunta encontra o documento
 * pelo texto e pela outra parte, mostra-o como fonte, e o link abre-o na tela de Documentos.
 */
const api = process.env.E2E_API_URL || "http://127.0.0.1:3002";
const suffix = `as${Date.now().toString(36)}`;
const email = `e2e-${suffix}@test.docid`;
const password = "testpass123";

test("perguntar ao assistente e abrir a fonte", async ({ page, request }) => {
  expect((await request.post(`${api}/tenants`, {
    data: { name: `Empresa ${suffix}`, slug: suffix, adminEmail: email, adminPassword: password, identifierPrefix: "ASE", termsAccepted: true },
  })).ok()).toBeTruthy();
  const token = (await (await request.post(`${api}/auth/login`, { data: { email, password } })).json()).data.token;
  const auth = { Authorization: `Bearer ${token}` };
  const docs: Record<string, string> = {};
  for (const [cat, name, text] of [
    ["CPS", "contrato.txt", "Contrato de manutenção dos geradores da sede, com visitas mensais e peças incluídas."],
    ["FAT", "factura.txt", "Factura de cimento e ferro para a obra do Talatona, entregue em Novembro."],
  ]) {
    const ident = (await (await request.post(`${api}/identifiers/generate`, { headers: auth, data: { categoryId: cat } })).json()).data.identifier;
    docs[cat] = ident;
    expect((await request.post(`${api}/documents/attach`, { headers: auth, multipart: { identifier: ident, file: { name, mimeType: "text/plain", buffer: Buffer.from(`${ident}\n${text}`) } } })).ok()).toBeTruthy();
  }
  expect((await request.patch(`${api}/identifiers/${docs.CPS}/fields`, { headers: auth, data: { counterparty: "Sonangol Distribuidora, S.A.", validUntil: "2027-03-31" } })).ok()).toBeTruthy();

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
  await page.getByRole("link", { name: "Assistente" }).click();
  await expect(page).toHaveURL(/\/assistente$/);
  await expect(page.getByRole("heading", { name: "Assistente" })).toBeVisible();

  // Pela outra parte e pelo texto ("geradores" só está dentro do ficheiro).
  await page.getByTestId("assistant-question").fill("Que contratos temos com a Sonangol para os geradores?");
  await page.getByTestId("assistant-ask").click();
  const result = page.getByTestId("assistant-result"); // a última resposta da conversa
  const sources = result.getByTestId("assistant-source");
  await expect(result).toHaveAttribute("data-mode", "search");
  await expect(result.getByTestId("assistant-search-note")).toContainText("assistente de IA está desligado");
  await expect(sources).toHaveCount(1);
  await expect(sources.first()).toContainText(docs.CPS);
  await expect(sources.first()).toContainText("Sonangol Distribuidora");

  // Seguimento: "e desse, …" fica no documento já citado; o período é mostrado.
  await page.getByTestId("assistant-question").fill("e desse, qual expira em 2027?");
  await page.getByTestId("assistant-ask").click();
  await expect(page.getByTestId("assistant-turn")).toHaveCount(1);
  await expect(result.getByTestId("assistant-period")).toContainText("em 2027");
  await expect(sources).toHaveCount(1);
  await expect(sources.first()).toContainText(docs.CPS);

  // Nada a ver com nenhum documento (nem com os da conversa).
  await page.getByTestId("assistant-question").fill("Qual é o horário da cantina?");
  await page.getByTestId("assistant-ask").click();
  await expect(result.getByTestId("assistant-empty")).toBeVisible();

  // Nova conversa e a fonte abre o documento na tela de Documentos.
  await page.getByTestId("assistant-new").click();
  await expect(page.getByTestId("assistant-turn")).toHaveCount(0);
  await page.getByTestId("assistant-question").fill("factura do cimento");
  await page.getByTestId("assistant-ask").click();
  await expect(sources).toHaveCount(1);
  await sources.first().click();
  await expect(page).toHaveURL(/\/documentos\?/);
  await expect(page.getByTestId("document-fields")).toBeVisible();
  await expect(page.getByTestId("document-row").filter({ hasText: docs.FAT })).toBeVisible();

  // Resumir: com a IA desligada na organização, diz como a ligar.
  await page.getByTestId("document-summarize").click();
  await expect(page.getByTestId("document-summary")).toContainText("assistente de IA está desligado");
});
