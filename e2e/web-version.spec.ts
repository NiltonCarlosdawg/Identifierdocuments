import { expect, test } from "@playwright/test";

/**
 * Versão web (build:web): a mesma app, só online. Sem o que depende do computador (Digitalizar,
 * fila de sincronização, pastas vigiadas, endereço do servidor); as rotas abrem por endereço direto.
 */
const api = process.env.E2E_API_URL || "http://127.0.0.1:3002";
const suffix = `wb${Date.now().toString(36)}`;
const email = `e2e-${suffix}@test.docid`;
const password = "testpass123";

test("versão web: login, menu sem funções do computador, rotas diretas e pesquisa", async ({ page, request }) => {
  expect((await request.post(`${api}/tenants`, {
    data: { name: `Empresa ${suffix}`, slug: suffix, adminEmail: email, adminPassword: password, identifierPrefix: "WEB", termsAccepted: true },
  })).ok()).toBeTruthy();
  const token = (await (await request.post(`${api}/auth/login`, { data: { email, password } })).json()).data.token;
  const auth = { Authorization: `Bearer ${token}` };
  const ident = (await (await request.post(`${api}/identifiers/generate`, { headers: auth, data: { categoryId: "CPS" } })).json()).data.identifier;
  expect((await request.post(`${api}/documents/attach`, { headers: auth, multipart: { identifier: ident, file: { name: "contrato.txt", mimeType: "text/plain", buffer: Buffer.from(`${ident}\nContrato de limpeza da sede no Talatona.`) } } })).ok()).toBeTruthy();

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

  // Sem as funções do computador.
  const nav = page.getByRole("navigation", { name: "Menu principal" });
  await expect(nav.getByRole("link", { name: "Documentos" })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Digitalizar" })).toHaveCount(0);
  await expect(page.getByTestId("sidebar-sync-status")).toHaveCount(0);

  // Configurações: leitura de digitalizações em vez de pastas vigiadas; sem "Avançado".
  await page.goto("/configuracoes");
  await expect(page.getByRole("tab", { name: "Leitura de digitalizações" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Pastas vigiadas" })).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Avançado" })).toHaveCount(0);

  // Este navegador conta como dispositivo (e é marcado como tal na lista).
  await page.getByRole("tab", { name: "Dispositivos" }).click();
  await expect(page.getByText("Este navegador")).toBeVisible();

  // Rotas por endereço direto (recarregar a página não pode dar 404) e /digitalizar volta ao início.
  await page.goto("/utilizadores");
  await expect(page.getByRole("heading", { level: 1, name: "Utilizadores" })).toBeVisible();
  await page.goto("/digitalizar");
  await expect(page).toHaveURL(/\/$/);

  // Pesquisa do cabeçalho encontra o documento pelo texto.
  await page.getByTestId("open-search").click();
  await page.getByTestId("global-search").fill("limpeza talatona");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/documentos\?q=/);
  await expect(page.getByText(ident).first()).toBeVisible({ timeout: 15_000 });
});

test("versão web no telemóvel: barra de baixo, gaveta do menu e janelas como folha", async ({ browser, request }) => {
  const sfx = `wm${Date.now().toString(36)}`;
  const mail = `e2e-${sfx}@test.docid`;
  expect((await request.post(`${api}/tenants`, {
    data: { name: `Empresa ${sfx}`, slug: sfx, adminEmail: mail, adminPassword: password, identifierPrefix: "WEM", termsAccepted: true },
  })).ok()).toBeTruthy();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  await page.addInitScript((base) => {
    localStorage.setItem("docid.whatsNew.lastSeenVersion", "999.0.0");
    localStorage.setItem("docid-config", JSON.stringify({
      state: { apiBaseUrl: base, theme: "dark", avatar: null, defaultScanner: null, defaultPrinter: null, notificationPrefs: {} }, version: 0,
    }));
  }, api);
  await page.goto("/login");
  await page.getByTestId("login-email").fill(mail);
  await page.getByTestId("login-password").fill(password);
  await page.getByTestId("login-submit").click();
  await expect(page).toHaveURL(/\/$/);

  // O menu lateral não ocupa o ecrã: é uma gaveta fechada; navega-se pela barra de baixo.
  const sidebar = page.getByTestId("sidebar");
  await expect(sidebar).not.toBeInViewport();
  const bottom = page.getByTestId("bottom-nav");
  await bottom.getByRole("link", { name: "Documentos" }).click();
  await expect(page).toHaveURL(/\/documentos/);

  // "Mais" abre a gaveta; escolher uma página fecha-a.
  await bottom.getByRole("button", { name: "Mais opções do menu" }).click();
  await expect(sidebar).toBeInViewport();
  await sidebar.getByRole("link", { name: "Configurações" }).click();
  await expect(page).toHaveURL(/\/configuracoes/);
  await expect(sidebar).not.toBeInViewport();

  // Sem deslize horizontal da página.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await ctx.close();
});
