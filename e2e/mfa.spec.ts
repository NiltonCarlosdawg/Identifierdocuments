import { expect, test } from "@playwright/test";
import { createHmac } from "node:crypto";

/** Verificação em dois passos: ligar no Perfil (QR/chave), guardar os códigos, entrar com o código. */
const api = process.env.E2E_API_URL || "http://127.0.0.1:3002";
const suffix = `mf${Date.now().toString(36)}`;
const email = `e2e-${suffix}@test.docid`;
const password = "testpass123";

// O que a app do telemóvel faz (RFC 6238).
function totp(secretB32: string, offset = 0): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0, value = 0; const bytes: number[] = [];
  for (const c of secretB32.replace(/\s/g, "")) { value = (value << 5) | alphabet.indexOf(c); bits += 5; if (bits >= 8) { bytes.push((value >>> (bits - 8)) & 255); bits -= 8; } }
  const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + offset));
  const mac = createHmac("sha1", Buffer.from(bytes)).update(counter).digest();
  const o = mac[mac.length - 1] & 15;
  return String((((mac[o] & 127) << 24) | (mac[o + 1] << 16) | (mac[o + 2] << 8) | mac[o + 3]) % 1_000_000).padStart(6, "0");
}

test("ligar a verificação em dois passos e entrar com o código e com um de recuperação", async ({ page, request }) => {
  expect((await request.post(`${api}/tenants`, {
    data: { name: `Empresa ${suffix}`, slug: suffix, adminEmail: email, adminPassword: password, identifierPrefix: "MFA", termsAccepted: true },
  })).ok()).toBeTruthy();
  await page.addInitScript((base) => {
    localStorage.setItem("docid.whatsNew.lastSeenVersion", "999.0.0");
    localStorage.setItem("docid-config", JSON.stringify({
      state: { apiBaseUrl: base, theme: "dark", avatar: null, defaultScanner: null, defaultPrinter: null, notificationPrefs: {} }, version: 0,
    }));
  }, api);
  const signIn = async () => {
    await page.goto("/login");
    await page.getByTestId("login-email").fill(email);
    await page.getByTestId("login-password").fill(password);
    await page.getByTestId("login-submit").click();
  };
  await signIn();
  await expect(page).toHaveURL(/\/$/);

  // Ligar no Perfil.
  await page.goto("/perfil");
  const panel = page.getByTestId("mfa-settings");
  await panel.getByTestId("mfa-start").click();
  const secret = (await panel.getByTestId("mfa-secret").innerText()).replace(/\s/g, "");
  await panel.getByTestId("mfa-code").fill(totp(secret));
  await panel.getByTestId("mfa-enable").click();
  const recovery = panel.getByTestId("mfa-recovery");
  await expect(recovery).toBeVisible();
  const firstRecovery = (await recovery.locator("li").first().innerText()).trim();
  await expect(panel).toContainText("Ligada");

  // Sair e entrar: pede o código.
  await page.getByRole("button", { name: /Conta de/ }).click();
  await page.getByRole("button", { name: "Sair", exact: true }).click();
  await signIn();
  await expect(page.getByTestId("login-mfa")).toBeVisible();
  await page.getByTestId("login-mfa-code").fill("000000");
  await page.getByTestId("login-mfa-submit").click();
  await expect(page.getByTestId("login-mfa")).toContainText(/errado|já usado/i);
  await page.getByTestId("login-mfa-code").fill(totp(secret, 1)); // o atual foi usado ao ligar
  await page.getByTestId("login-mfa-submit").click();
  await expect(page).toHaveURL(/\/$/);

  // E com um código de recuperação.
  await page.getByRole("button", { name: /Conta de/ }).click();
  await page.getByRole("button", { name: "Sair", exact: true }).click();
  await signIn();
  await page.getByTestId("login-mfa-code").fill(firstRecovery);
  await page.getByTestId("login-mfa-submit").click();
  await expect(page).toHaveURL(/\/$/);
});
