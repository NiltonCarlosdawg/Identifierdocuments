import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";

/** Identificadores: seleção com etiquetas, exportação CSV com os filtros e "Anexar" na linha. */
const api = process.env.E2E_API_URL || "http://127.0.0.1:3002";
const suffix = `ia${Date.now().toString(36)}`;
const email = `e2e-${suffix}@test.docid`;
const password = "testpass123";

test("selecionar, imprimir etiquetas, exportar CSV e anexar a partir da linha", async ({ page, request }) => {
  expect((await request.post(`${api}/tenants`, {
    data: { name: `Empresa ${suffix}`, slug: suffix, adminEmail: email, adminPassword: password, identifierPrefix: "IAC", termsAccepted: true },
  })).ok()).toBeTruthy();
  const token = (await (await request.post(`${api}/auth/login`, { data: { email, password } })).json()).data.token;
  const auth = { Authorization: `Bearer ${token}` };
  const ids: string[] = [];
  for (const who of ["Cliente Alfa", "Cliente Beta", "Fornecedor Gama"]) {
    ids.push((await (await request.post(`${api}/identifiers/generate`, { headers: auth, data: { categoryId: "PROP", issuedTo: who } })).json()).data.identifier);
  }

  await page.addInitScript((base) => {
    localStorage.setItem("docid.whatsNew.lastSeenVersion", "999.0.0");
    localStorage.setItem("docid-config", JSON.stringify({
      state: { apiBaseUrl: base, theme: "dark", avatar: null, defaultScanner: null, defaultPrinter: null, notificationPrefs: {} }, version: 0,
    }));
  }, api);
  const errors: string[] = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.goto("/login");
  await page.getByTestId("login-email").fill(email);
  await page.getByTestId("login-password").fill(password);
  await page.getByTestId("login-submit").click();
  await page.getByRole("link", { name: "Identificadores" }).click();
  await expect(page.locator("tbody tr")).toHaveCount(3);

  // Seleção e etiquetas.
  await page.getByRole("checkbox", { name: `Selecionar ${ids[0]}` }).check();
  await page.getByRole("checkbox", { name: `Selecionar ${ids[1]}` }).check();
  await expect(page.getByTestId("bulk-bar")).toContainText("2 selecionados");
  await page.getByTestId("select-all").check();
  await expect(page.getByTestId("bulk-bar")).toContainText("3 selecionados");
  await page.getByTestId("bulk-print-labels").click();
  await page.waitForTimeout(500);
  expect(errors).toEqual([]);

  // Exportação: respeita a pesquisa.
  await page.getByPlaceholder("Identificador, destinatário, NIF...").fill("cliente");
  await expect(page.locator("tbody tr")).toHaveCount(2);
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("identifiers-export").click()]);
  expect(download.suggestedFilename()).toMatch(/^identificadores-\d{4}-\d{2}-\d{2}\.csv$/);
  const csv = readFileSync((await download.path())!, "utf8");
  expect(csv).toContain("Identificador,Categoria,Estado");
  expect(csv).toContain("Cliente Alfa");
  expect(csv).toContain("Cliente Beta");
  expect(csv).not.toContain("Fornecedor Gama");

  // "Anexar" na linha abre a janela com esse identificador.
  await page.getByRole("link", { name: `Anexar documento a ${ids[0]}` }).click();
  await expect(page).toHaveURL(/\/documentos/);
  await expect(page.getByRole("dialog")).toBeVisible();
});
