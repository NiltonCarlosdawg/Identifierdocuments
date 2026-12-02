import { expect, test } from "@playwright/test";

/** Aprovações: dois pedidos de acesso decididos de uma vez (seleção + "Aprovar"). */
const api = process.env.E2E_API_URL || "http://127.0.0.1:3002";
const suffix = `ap${Date.now().toString(36)}`;
const email = `e2e-${suffix}@test.docid`;
const password = "testpass123";

test("aprovar dois pedidos de acesso de uma vez", async ({ page, request }) => {
  // A preparação (organização, documentos, membros, pedidos) passa pela API real: no CI demora mais de 30 s.
  test.setTimeout(90_000);
  expect((await request.post(`${api}/tenants`, {
    data: { name: `Empresa ${suffix}`, slug: suffix, adminEmail: email, adminPassword: password, adminName: "Admin Aprovações", identifierPrefix: "APB", termsAccepted: true },
  })).ok()).toBeTruthy();
  const login = async (e: string) => (await (await request.post(`${api}/auth/login`, { data: { email: e, password } })).json()).data;
  const admin = await login(email);
  const auth = { Authorization: `Bearer ${admin.token}` };
  // O setor emitente precisa de supervisor (a administradora).
  const admSector = (await (await request.get(`${api}/sectors`, { headers: auth })).json()).data[0].id;
  expect((await request.patch(`${api}/sectors/${admSector}/supervisor`, { headers: auth, data: { supervisorId: admin.user.id } })).ok()).toBeTruthy();
  const compras = (await (await request.post(`${api}/sectors`, { headers: auth, data: { name: "Compras", code: "CMP" } })).json()).data.id;

  const idents: string[] = [];
  for (const i of [1, 2]) {
    const ident = (await (await request.post(`${api}/identifiers/generate`, { headers: auth, data: { categoryId: "PROP", visibility: "sector_only", issuedTo: `Cliente ${i}` } })).json()).data.identifier;
    idents.push(ident);
    expect((await request.post(`${api}/documents/attach`, { headers: auth, multipart: { identifier: ident, file: { name: `p${i}.txt`, mimeType: "text/plain", buffer: Buffer.from(`${ident}\nproposta ${i}`) } } })).ok()).toBeTruthy();
    const memberEmail = `m${i}-${suffix}@test.docid`;
    expect((await request.post(`${api}/users`, { headers: auth, data: { email: memberEmail, password, fullName: `Membro ${i}`, sectorId: compras } })).ok()).toBeTruthy();
    const member = await login(memberEmail);
    const req = await request.post(`${api}/documents/${ident}/request-access`, { headers: { Authorization: `Bearer ${member.token}` }, data: { reason: "Preciso para a compra" } });
    expect(req.ok(), await req.text()).toBeTruthy();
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
  await page.getByTestId("sidebar").getByRole("link", { name: "Aprovações" }).click(); // o Dashboard também tem um atalho com este nome

  for (const ident of idents) await page.getByRole("checkbox", { name: `Selecionar ${ident}` }).check();
  await expect(page.getByTestId("approvals-bulk-bar")).toContainText("2 selecionados");
  await page.getByTestId("bulk-approve").click();
  // O CI é lento: espera pela resposta do lote (e mostra-a se falhar) antes de ler a mensagem.
  const [batchRes] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith("/approvals/batch") && r.request().method() === "POST", { timeout: 30_000 }),
    page.getByTestId("bulk-confirm").click(),
  ]);
  expect(batchRes.status(), await batchRes.text()).toBe(200);
  await expect(page.getByTestId("approvals-bulk-result")).toContainText("2 pedidos aprovados", { timeout: 20_000 });
  await expect(page.getByText("Nenhuma aprovação pendente.")).toBeVisible();
});
