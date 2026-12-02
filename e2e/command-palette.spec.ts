import { expect, test } from "@playwright/test";

/** Pesquisa global (Ctrl+K): identificadores, documentos e páginas; setas + Enter para abrir. */
const api = process.env.E2E_API_URL || "http://127.0.0.1:3002";
const suffix = `cp${Date.now().toString(36)}`;
const email = `e2e-${suffix}@test.docid`;
const password = "testpass123";

test("Ctrl+K encontra um identificador pelo cliente e abre-o; também leva a uma página", async ({ page, request }) => {
  expect((await request.post(`${api}/tenants`, {
    data: { name: `Empresa ${suffix}`, slug: suffix, adminEmail: email, adminPassword: password, identifierPrefix: "CMK", termsAccepted: true },
  })).ok()).toBeTruthy();
  const token = (await (await request.post(`${api}/auth/login`, { data: { email, password } })).json()).data.token;
  const auth = { Authorization: `Bearer ${token}` };
  const ident = (await (await request.post(`${api}/identifiers/generate`, { headers: auth, data: { categoryId: "PROP", issuedTo: "Pescas do Namibe" } })).json()).data.identifier;
  await request.post(`${api}/identifiers/generate`, { headers: auth, data: { categoryId: "PROP", issuedTo: "Outro cliente" } });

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
  // O atalho é do Layout: esperar que esteja montado (o URL muda antes).
  await expect(page.getByTestId("open-search")).toBeVisible();

  await page.keyboard.press("Control+k");
  const palette = page.getByTestId("command-palette");
  await expect(palette).toBeVisible();
  await page.getByTestId("global-search").fill("namibe");
  const option = palette.getByRole("option", { name: new RegExp(ident) });
  await expect(option).toBeVisible();
  // A primeira opção é "Procurar em documentos"; desce até ao identificador.
  for (let i = 0; i < 5 && (await option.getAttribute("aria-selected")) !== "true"; i++) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/identificadores\?q=/);
  await expect(palette).toHaveCount(0);
  await expect(page.locator("tbody tr")).toHaveCount(1);
  await expect(page.getByText(ident)).toBeVisible();

  // Ir para uma página pelo nome.
  await page.getByTestId("open-search").click();
  await page.getByTestId("global-search").fill("verificar");
  await palette.getByRole("option", { name: /Verificar QR/ }).click();
  await expect(page).toHaveURL(/\/verificar$/);
});
