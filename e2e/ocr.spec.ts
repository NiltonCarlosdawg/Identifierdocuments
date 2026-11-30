import { expect, test } from "@playwright/test";

/**
 * OCR no desktop (Fase 1): um digitalizado sem texto (PNG) enviado pela API fica "à espera de
 * OCR"; a app reserva-o, lê-o com o Tesseract em português (no navegador, sem rede para fora) e
 * devolve o texto; a pesquisa passa a encontrá-lo pelas palavras da imagem.
 */
const suffix = `oc${Date.now().toString(36)}`;
const email = `e2e-${suffix}@test.docid`;
const password = "testpass123";
const api = process.env.E2E_API_URL || "http://127.0.0.1:3002";

test("digitalizado lido por OCR em segundo plano e encontrado na pesquisa", async ({ page, request, browser }) => {
  test.setTimeout(120_000);
  expect((await request.post(`${api}/tenants`, {
    data: { name: `Empresa ${suffix}`, slug: suffix, adminEmail: email, adminPassword: password, identifierPrefix: "OCE", termsAccepted: true },
  })).ok()).toBeTruthy();
  const token = (await (await request.post(`${api}/auth/login`, { data: { email, password } })).json()).data.token;
  const auth = { Authorization: `Bearer ${token}` };
  const ident = (await (await request.post(`${api}/identifiers/generate`, { headers: auth, data: { categoryId: "FAT", origin: "physical" } })).json()).data.identifier;

  // Uma "digitalização": texto desenhado numa imagem, sem nenhum texto que o servidor consiga ler.
  const scanPage = await browser.newPage({ viewport: { width: 1100, height: 600 } });
  await scanPage.setContent(`<body style="margin:40px;background:#fff;color:#111;font:36px/1.5 Arial,sans-serif">
    <div>FACTURA ${ident}</div><div>Cliente: Construtora Kwanza Norte</div><div>Total a pagar: 125 000,00 Kz</div></body>`);
  const png = await scanPage.screenshot({ type: "png" });
  await scanPage.close();
  const up = await request.post(`${api}/documents/attach`, {
    headers: auth, multipart: { identifier: ident, file: { name: "factura-digitalizada.png", mimeType: "image/png", buffer: png } },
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
  await expect(page.getByRole("link", { name: "Documentos" })).toBeVisible();

  // Antes do OCR, a palavra só existe dentro da imagem.
  const search = async (q: string) => (await (await request.get(`${api}/documents?q=${encodeURIComponent(q)}`, { headers: auth })).json()).data;
  expect(await search("kwanza")).toHaveLength(0);

  // Configurações → Pastas Vigiadas: desligar e ligar o OCR corre já uma volta.
  await page.goto("/configuracoes");
  await page.getByRole("button", { name: "Pastas Vigiladas" }).click();
  const box = page.getByTestId("ocr-enabled");
  await box.uncheck();
  await box.check();
  await expect(page.getByTestId("ocr-settings")).toContainText("1 lido", { timeout: 90_000 });

  const hits = await search("kwanza norte");
  expect(hits.map((d: any) => d.identifier.identifier)).toEqual([ident]);
  expect(hits[0]).toMatchObject({ matchedInText: true, textSource: "ocr" });

  // E na lista da app, com a indicação de que foi encontrado no texto.
  await page.getByRole("link", { name: "Documentos" }).click();
  await page.getByTestId("documents-search").fill("construtora kwanza");
  await expect(page.getByTestId("matched-in-text").first()).toBeVisible({ timeout: 15_000 });
});
