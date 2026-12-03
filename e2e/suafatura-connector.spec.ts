import { expect, test } from "@playwright/test";
import { createHmac, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/** SuaFatura: ligar no ecrã, receber uma factura por webhook e encontrá-la em Documentos. */
const API = process.env.E2E_API_URL || "http://127.0.0.1:3002";
const tag = Date.now().toString(36);
const email = `sfui-${tag}@test.docid`;
const password = "testpass123";
const SF_KEY = "sf_e2e_" + "k".repeat(24);
const SECRET = "whsec_e2e_" + "s".repeat(20);
const SHOTS = process.env.E2E_SHOTS;

let server: Server;
let sfUrl = "";
test.beforeAll(async () => {
  // SuaFatura falso (a API de teste corre com NODE_ENV=test e aceita endereços locais).
  server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (url.pathname === "/mcp") {
      if (req.headers.authorization !== `Bearer ${SF_KEY}`) { res.writeHead(401).end("{}"); return; }
      let body = ""; for await (const c of req) body += c;
      const rpc = JSON.parse(body);
      const result = rpc.method === "tools/list"
        ? { tools: [{ name: "documents_get_pdf" }] }
        : { structuredContent: { url: `${sfUrl}/pdf/${rpc.params.arguments.id}` } };
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result }));
      return;
    }
    res.writeHead(200, { "content-type": "application/pdf" }).end(`%PDF-1.4\n% ${url.pathname}\n%%EOF`);
  });
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  sfUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
test.afterAll(() => { server?.close(); });

test("SuaFatura: ligar, receber uma factura e vê-la em Documentos", async ({ page, request }) => {
  expect((await request.post(`${API}/tenants`, {
    data: { name: `SF UI ${tag}`, slug: `sfui-${tag}`, adminEmail: email, adminPassword: password, identifierPrefix: "SU", termsAccepted: true },
  })).ok()).toBeTruthy();
  await page.addInitScript((base) => {
    localStorage.setItem("docid.whatsNew.lastSeenVersion", "999.0.0");
    localStorage.setItem("docid-config", JSON.stringify({
      state: { apiBaseUrl: base, theme: "dark", avatar: null, defaultScanner: null, defaultPrinter: null, notificationPrefs: {} }, version: 0,
    }));
  }, API);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/login", { waitUntil: "domcontentloaded" });
  await page.getByTestId("login-email").fill(email);
  await page.getByTestId("login-password").fill(password);
  await page.getByTestId("login-password").press("Enter");
  await expect(page).not.toHaveURL(/login/);

  await page.goto("/configuracoes", { waitUntil: "domcontentloaded" });
  await page.getByRole("tab", { name: "Integrações" }).click();
  const card = page.getByTestId("suafatura-settings");
  await card.getByTestId("suafatura-url").fill(sfUrl);
  await card.getByTestId("suafatura-key").fill(SF_KEY);
  await card.getByTestId("suafatura-save").click();
  const webhookUrl = (await card.getByTestId("suafatura-webhook-url").textContent())!.trim();
  expect(webhookUrl).toContain("/integrations/hooks/suafatura/");
  await expect(card).toContainText("Falta o webhook");

  await card.getByRole("button", { name: "Colar o segredo" }).click();
  await card.getByTestId("suafatura-secret").fill(SECRET);
  await card.getByTestId("suafatura-save").click();
  await expect(card).toContainText("Ligado");

  // O SuaFatura avisa que emitiu uma factura.
  const raw = JSON.stringify({ id: "evt-e2e-1", type: "document.issued", data: { document: {
    id: randomUUID(), typeCode: "FT", code: "FT A2026/101", currency: "AOA", issueDate: "2026-12-03",
    client: { name: "Kianda Comércio, Lda", nif: "5417000000" }, totals: { total: "114000.00" },
  } } });
  const t = Math.floor(Date.now() / 1000);
  const res = await request.post(webhookUrl, {
    headers: { "content-type": "application/json", "suafatura-event": "document.issued", "suafatura-event-id": "evt-e2e-1",
      "suafatura-signature": `t=${t},v1=${createHmac("sha256", SECRET).update(`${t}.${raw}`).digest("hex")}` },
    data: raw,
  });
  expect(res.status()).toBe(200);
  const identifier = (await res.json()).identifier;

  await page.reload();
  await page.getByRole("tab", { name: "Integrações" }).click();
  await expect(page.getByTestId("suafatura-events")).toContainText("FT A2026/101");
  await expect(page.getByTestId("suafatura-events")).toContainText("Arquivado");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/suafatura.png`, fullPage: true });

  await page.goto(`/documentos?q=${encodeURIComponent(identifier)}`, { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("document-row")).toHaveCount(1);
  await expect(page.getByTestId("document-row")).toContainText("FT_A2026_101.pdf");
});
