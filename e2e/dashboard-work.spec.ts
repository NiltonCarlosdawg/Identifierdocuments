import { expect, test } from "@playwright/test";

/** Dashboard centrado no trabalho: o número gerado aparece em "Por anexar" e "Anexar" abre a janela com ele. */
const api = process.env.E2E_API_URL || "http://127.0.0.1:3002";
const suffix = `dw${Date.now().toString(36)}`;
const email = `e2e-${suffix}@test.docid`;
const password = "testpass123";

test("o meu trabalho: por anexar, últimos números e anexar a partir do dashboard", async ({ page, request }) => {
  expect((await request.post(`${api}/tenants`, {
    data: { name: `Empresa ${suffix}`, slug: suffix, adminEmail: email, adminPassword: password, identifierPrefix: "DSW", termsAccepted: true },
  })).ok()).toBeTruthy();
  const token = (await (await request.post(`${api}/auth/login`, { data: { email, password } })).json()).data.token;
  const auth = { Authorization: `Bearer ${token}` };
  const ident = (await (await request.post(`${api}/identifiers/generate`, { headers: auth, data: { categoryId: "PROP", issuedTo: "Cliente do Dashboard" } })).json()).data.identifier;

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

  const toAttach = page.getByTestId("work-to-attach");
  await expect(toAttach).toContainText(ident);
  await expect(toAttach).toContainText("Cliente do Dashboard");
  await expect(page.getByTestId("work-recent")).toContainText(ident);
  await expect(page.getByTestId("work-expiring")).toContainText("Nenhum documento expira");
  await expect(page.getByTestId("work-approvals")).toBeVisible(); // administrador

  await toAttach.getByRole("link", { name: `Anexar documento a ${ident}` }).click();
  await expect(page).toHaveURL(/\/documentos/);
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByRole("dialog")).toContainText(ident);
});
