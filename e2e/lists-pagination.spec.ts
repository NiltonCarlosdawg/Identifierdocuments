import { expect, test } from "@playwright/test";

/** Listas com página e pesquisa no servidor: antes só se viam (e pesquisavam) os 20 primeiros. */
const api = process.env.E2E_API_URL || "http://127.0.0.1:3002";
const suffix = `pg${Date.now().toString(36)}`;
const email = `e2e-${suffix}@test.docid`;
const password = "testpass123";

test("utilizadores: 22 numa organização → duas páginas e pesquisa fora da primeira", async ({ page, request }) => {
  expect((await request.post(`${api}/tenants`, {
    data: { name: `Empresa ${suffix}`, slug: suffix, adminEmail: email, adminPassword: password, adminName: "Admin Paginação", identifierPrefix: "PGN", termsAccepted: true },
  })).ok()).toBeTruthy();
  const token = (await (await request.post(`${api}/auth/login`, { data: { email, password } })).json()).data.token;
  const auth = { Authorization: `Bearer ${token}` };

  // O período de teste permite 5 utilizadores: a provedora sobe o limite desta licença.
  const licenseNumber = (await (await request.get(`${api}/tenants/me/license`, { headers: auth })).json()).data.licenseNumber;
  const provider = (await (await request.post(`${api}/provider/login`, { data: { email: "admin@docid.local", password: "testpass123" } })).json()).token;
  expect((await request.patch(`${api}/provider/licenses/${licenseNumber}`, { headers: { Authorization: `Bearer ${provider}` }, data: { maxUsers: 40 } })).ok()).toBeTruthy();

  const sectorId = (await (await request.get(`${api}/sectors`, { headers: auth })).json()).data[0].id;
  for (let i = 1; i <= 21; i++) {
    const name = i === 21 ? "Zacarias Último" : `Pessoa ${String(i).padStart(2, "0")}`;
    const res = await request.post(`${api}/users`, { headers: auth, data: { email: `u${i}-${suffix}@test.docid`, password, fullName: name, sectorId } });
    expect(res.ok(), await res.text()).toBeTruthy();
  }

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
  await page.getByRole("link", { name: "Utilizadores" }).click();

  const pager = page.getByTestId("pagination");
  await expect(pager).toContainText("22 utilizadores");
  await expect(pager).toContainText("Página 1 de 2");
  await expect(page.locator("tbody tr")).toHaveCount(20);
  await expect(page.getByText("Zacarias Último")).toHaveCount(0); // por ordem alfabética, está na página 2
  await pager.getByRole("button", { name: "Página seguinte" }).click();
  await expect(pager).toContainText("Página 2 de 2");
  await expect(page.locator("tbody tr")).toHaveCount(2);
  await pager.getByRole("button", { name: "Página anterior" }).click();
  await expect(pager).toContainText("Página 1 de 2");

  // A pesquisa vai ao servidor: encontra quem está na página 2.
  await page.getByPlaceholder("Pesquisar utilizador...").fill("zacarias");
  await expect(page.locator("tbody tr")).toHaveCount(1);
  await expect(page.getByText("Zacarias Último")).toBeVisible();
  await expect(pager).toContainText("1 utilizador");
});
