import { expect, test } from "@playwright/test";
import * as XLSX from "../apps/desktop/node_modules/xlsx/xlsx.mjs";

/** Excel: o ficheiro anexa-se, o texto das folhas entra na pesquisa e abre-se dentro da app. */
const API = process.env.E2E_API_URL || "http://127.0.0.1:3002";
const tag = Date.now().toString(36);
const email = `xlsx-${tag}@test.docid`;
const password = "testpass123";
const SHOTS = process.env.E2E_SHOTS; // pasta para capturas (só ao rever o ecrã)

async function call(path: string, init: RequestInit & { token?: string } = {}) {
  const headers: Record<string, string> = { ...(init.headers as Record<string, string>) };
  if (init.token) headers.Authorization = `Bearer ${init.token}`;
  if (typeof init.body === "string") headers["Content-Type"] = "application/json";
  const res = await fetch(API + path, { ...init, headers });
  const text = await res.text();
  if (!res.ok) throw new Error(`${path} → ${res.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}

function workbook(identifier: string): Uint8Array {
  const wb = XLSX.utils.book_new();
  const rows: (string | number)[][] = [["Mapa de facturas de Dezembro"], ["Referência", "Cliente", "Valor (Kz)", "Estado"]];
  for (let i = 1; i <= 30; i++) rows.push([`FT 2026/${String(i).padStart(4, "0")}`, i % 2 ? "Kianda Comércio" : "Mulemba Serviços", 15000 * i, i % 3 ? "Pago" : "Pendente"]);
  rows.push(["Documento", identifier]);
  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws["!merges"] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 3 } }];
  XLSX.utils.book_append_sheet(wb, ws, "Facturas");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["Observações"], ["Conferido pela contabilidade"]]), "Notas");
  return XLSX.write(wb, { type: "array", bookType: "xlsx" });
}

test("Excel: anexar, pesquisar pelo conteúdo e ver a folha na app", async ({ page }) => {
  await call("/tenants", {
    method: "POST",
    body: JSON.stringify({ name: `Excel E2E ${tag}`, slug: `xlsx-${tag}`, adminEmail: email, adminPassword: password, adminName: "Admin Excel", identifierPrefix: "XL", termsAccepted: true }),
  });
  const login = await call("/auth/login", { method: "POST", body: JSON.stringify({ email, password }) });
  const token = login.data?.token ?? login.token;
  const g = await call("/identifiers/generate", { method: "POST", token, body: JSON.stringify({ categoryId: "PROP", issuedTo: "Kianda Comércio" }) });
  const identifier = g.data?.identifier ?? g.identifier;
  const fd = new FormData();
  fd.append("identifier", identifier);
  fd.append("file", new File([workbook(identifier)], "mapa-facturas.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  await call("/documents/attach", { method: "POST", token, body: fd });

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

  // O texto de dentro da folha (segunda folha incluída) encontra o documento.
  await page.goto("/documentos?q=contabilidade", { waitUntil: "domcontentloaded" });
  const rows = page.getByTestId("document-row");
  await expect(rows).toHaveCount(1);
  await rows.first().click();

  const preview = page.getByTestId("preview-sheet");
  await expect(preview).toBeVisible({ timeout: 15_000 });
  await expect(preview).toContainText("Mapa de facturas de Dezembro");
  await expect(preview).toContainText("Kianda Comércio");
  await expect(page.getByTestId("preview-caption")).toContainText("Facturas · 2 folhas");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/excel-panel.png` });

  await preview.click();
  const view = page.getByTestId("spreadsheet-view");
  await expect(view).toBeVisible();
  await expect(view).toContainText(identifier);
  await expect(view.getByRole("columnheader", { name: "D", exact: true })).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/excel-view.png` });
  await view.getByRole("tab", { name: "Notas" }).click();
  await expect(view).toContainText("Conferido pela contabilidade");
  await page.keyboard.press("Escape");
  await expect(view).toHaveCount(0);
  await expect(page.getByTestId("document-panel")).toBeVisible();
});
