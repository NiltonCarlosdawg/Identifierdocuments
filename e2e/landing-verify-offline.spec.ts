import { expect, test } from "@playwright/test";

/**
 * QR, semana 6: a página /v/ guarda-se no telemóvel (service worker) e, sem rede, verifica a
 * assinatura com as chaves e os revogados guardados (packages/qr-verify). Precisa da API de
 * teste com chave de assinatura (ci.yml: scripts/qr-keygen.mjs).
 */
const api = process.env.E2E_API_URL || "http://127.0.0.1:3002";
const suffix = `vo${Date.now().toString(36)}`;

test("verificar com rede, depois sem rede pela cópia guardada no telemóvel", async ({ page, request, context }) => {
  const email = `e2e-${suffix}@test.docid`, password = "testpass123";
  expect((await request.post(`${api}/tenants`, { data: { name: `Escola ${suffix}`, slug: suffix, adminEmail: email, adminPassword: password, identifierPrefix: "VOE", termsAccepted: true } })).ok()).toBeTruthy();
  const token = (await (await request.post(`${api}/auth/login`, { data: { email, password } })).json()).data.token;
  const auth = { Authorization: `Bearer ${token}` };
  const ident = (await (await request.post(`${api}/identifiers/generate`, { headers: auth, data: { categoryId: "PROP" } })).json()).data.identifier;
  const qrRes = await request.post(`${api}/identifiers/${ident}/qr`, { headers: auth, data: {} });
  expect(qrRes.status(), "a API do E2E precisa de chave de assinatura").toBe(200);
  const { url, payload } = (await qrRes.json()).data as { url: string; payload: string };
  // O endereço do QR é …/v#… (sem barra): o Apache de produção redirecciona para /v/; o servidor
  // de pré-visualização do Vite não, por isso a primeira visita (com rede) é por /v/.
  const hash = url.slice(url.indexOf("#"));

  // 1. Com rede: o estado vem da API, e a página fica guardada (service worker + chaves).
  await page.goto(`/v/${hash}`);
  await expect(page.getByTestId("verify-status")).toHaveAttribute("data-status", "no_document");
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await expect.poll(() => page.evaluate(() => !!localStorage.getItem("docid.v.trust"))).toBe(true);
  await expect(page.getByTestId("scan-button")).toBeVisible();

  // 2. Sem rede, pelo endereço exacto do QR (/v#…, sem barra): o service worker apanha-o.
  await context.setOffline(true);
  await page.goto(`/v${hash}`);
  await expect(page.getByTestId("verify-status")).toHaveAttribute("data-status", "offline-valid", { timeout: 15_000 });
  await expect(page.getByText(ident)).toBeVisible();

  // 3. Um carácter alterado, sem rede: inválido.
  const i = 80, bad = payload.slice(0, i) + (payload[i] === "A" ? "B" : "A") + payload.slice(i + 1);
  await page.goto(`/v/#${encodeURIComponent(bad)}`);
  await expect(page.getByTestId("verify-status")).toHaveAttribute("data-status", "offline-invalid", { timeout: 15_000 });
  await context.setOffline(false);
});

test("manifesto da aplicação e service worker publicados", async ({ request }) => {
  const m = await request.get("/v/manifest.webmanifest");
  expect(m.ok()).toBeTruthy();
  expect(await m.json()).toMatchObject({ start_url: "/v/", scope: "/v/", display: "standalone" });
  const sw = await (await request.get("/v-sw.js")).text();
  expect(sw).toContain('const CACHE = "docid-v-');
  expect(sw).toMatch(/"\/assets\/verify-[^"]+\.js"/);
});
