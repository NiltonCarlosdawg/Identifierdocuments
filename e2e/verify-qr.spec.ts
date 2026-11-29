import { expect, test } from "@playwright/test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument, StandardFonts } from "../apps/desktop/node_modules/pdf-lib";
import { stampQr } from "../apps/desktop/src/shared/pdfStamp";

/**
 * QR de autenticidade no desktop (semana 4): verificar com rede (estado da API), sem rede
 * (WebCrypto + chaves guardadas) e ler o QR de um PDF carimbado pela mesma função da app.
 * Precisa de uma API com chave de assinatura (ci.yml: scripts/qr-keygen.mjs).
 */
const suffix = `vq${Date.now().toString(36)}`;
const email = `e2e-${suffix}@test.docid`;
const password = "testpass123";
const api = process.env.E2E_API_URL || "http://127.0.0.1:3002";

test("verificar QR: com rede, sem rede e a partir de um PDF carimbado", async ({ page, request, context }) => {
  expect((await request.post(`${api}/tenants`, {
    data: { name: `Escola ${suffix}`, slug: suffix, adminEmail: email, adminPassword: password, identifierPrefix: "VQE", termsAccepted: true },
  })).ok()).toBeTruthy();
  const token = (await (await request.post(`${api}/auth/login`, { data: { email, password } })).json()).data.token;
  const auth = { Authorization: `Bearer ${token}` };
  const ident = (await (await request.post(`${api}/identifiers/generate`, { headers: auth, data: { categoryId: "PROP", origin: "digital" } })).json()).data.identifier;
  const qrRes = await request.post(`${api}/identifiers/${ident}/qr`, { headers: auth, data: {} });
  expect(qrRes.status(), "a API do E2E precisa de chave de assinatura").toBe(200);
  const qr = (await qrRes.json()).data as { url: string; payload: string };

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
  await page.getByRole("link", { name: "Verificar QR" }).click();

  // 1. Com rede: a assinatura confere localmente e a API dá o estado actual.
  await page.getByTestId("verify-input").fill(qr.url);
  await page.getByTestId("verify-run").click();
  const result = page.getByTestId("verify-result");
  await expect(result).toHaveAttribute("data-offline", "valid");
  await expect(result).toHaveAttribute("data-online", "no_document");
  await expect(result).toContainText(ident);

  // 2. Sem rede: só a verificação local, com as chaves que ficaram guardadas.
  await context.setOffline(true);
  await page.getByTestId("verify-run").click();
  await expect(result).toHaveAttribute("data-offline", "valid");
  await expect(result).toHaveAttribute("data-online", "");
  await expect(result).toContainText("Assinatura válida (sem rede)");

  // Um carácter alterado: inválido, também sem rede.
  const p = qr.payload, i = 80;
  await page.getByTestId("verify-input").fill(p.slice(0, i) + (p[i] === "A" ? "B" : "A") + p.slice(i + 1));
  await page.getByTestId("verify-run").click();
  await expect(result).toHaveAttribute("data-offline", "invalid");
  await context.setOffline(false);

  // 3. PDF carimbado pela função da app: o desktop encontra o QR no canto da página e verifica-o.
  const base = await PDFDocument.create();
  const pg = base.addPage([595, 842]);
  pg.drawText("Declaração de matrícula — documento de teste", { x: 60, y: 760, size: 14, font: await base.embedFont(StandardFonts.Helvetica) });
  const stamped = await stampQr(await base.save(), qr.url, ident);
  const dir = mkdtempSync(join(tmpdir(), "docid-vq-"));
  const file = join(dir, "declaracao-carimbada.pdf");
  writeFileSync(file, stamped);
  await page.getByTestId("verify-input").fill("");
  await page.getByTestId("verify-file").setInputFiles(file);
  await expect(result).toHaveAttribute("data-offline", "valid", { timeout: 20_000 });
  await expect(result).toHaveAttribute("data-online", "no_document");
});
