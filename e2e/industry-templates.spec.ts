import { expect, test } from "@playwright/test";

/** Modelos por setor: registo com "Construção" → categorias do setor no seletor e departamentos sugeridos. */
const api = process.env.E2E_API_URL || "http://127.0.0.1:3002";
const suffix = `in${Date.now().toString(36)}`;
const email = `e2e-${suffix}@test.docid`;
const password = "testpass123";

test("registo com setor de atividade: categorias e departamentos da Construção", async ({ page }) => {
  await page.addInitScript((base) => {
    localStorage.setItem("docid.whatsNew.lastSeenVersion", "999.0.0");
    localStorage.setItem("docid-config", JSON.stringify({
      state: { apiBaseUrl: base, theme: "dark", avatar: null, defaultScanner: null, defaultPrinter: null, notificationPrefs: {} }, version: 0,
    }));
  }, api);

  await page.goto("/onboarding");
  await page.getByPlaceholder("Ex: Minha Empresa").fill(`Obras ${suffix}`);
  await page.getByPlaceholder("minha-empresa").fill(suffix);
  await page.getByPlaceholder("VL").fill("OBX");
  await page.getByTestId("onboarding-industry").selectOption("construcao");
  await expect(page.getByText(/Direção de Obra/)).toBeVisible();
  await page.getByRole("button", { name: /Avançar/ }).click();
  await page.getByPlaceholder("Ex: João Silva").fill("Eng. Obras");
  await page.getByPlaceholder("admin@empresa.com").fill(email);
  await page.getByPlaceholder("••••••••").first().fill(password);
  await page.getByPlaceholder("••••••••").nth(1).fill(password);
  await page.getByRole("button", { name: /Rever/ }).click();
  await expect(page.getByText("Construção")).toBeVisible();
  await page.getByRole("button", { name: /Aceitar Termos/ }).click();
  await page.getByRole("region", { name: "Termos e Condições de Uso" }).evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await page.locator("#terms-checkbox").check();
  await page.getByRole("button", { name: /Criar organização/ }).click();
  await expect(page).toHaveURL(/login/);

  await page.getByTestId("login-email").fill(email);
  await page.getByTestId("login-password").fill(password);
  await page.getByTestId("login-submit").click();
  await expect(page).toHaveURL(/\/$/);

  // A categoria do setor aparece no seletor e gera identificadores.
  await page.getByRole("link", { name: "Identificadores" }).click();
  await page.getByRole("button", { name: /Gerar identificador/ }).click();
  await page.getByRole("button", { name: /Selecionar categoria/ }).click();
  await page.getByPlaceholder("Pesquisar por nome ou grupo...").fill("Medição");
  await page.getByRole("button", { name: /Auto de Medição/ }).click();
  await page.getByRole("button", { name: "Gerar", exact: true }).click();
  await expect(page.getByText(/OBX-AMD-/)).toBeVisible();
  await page.keyboard.press("Escape");

  // Os departamentos sugeridos foram criados, e o setor aparece nas Configurações.
  await page.getByRole("link", { name: "Setores" }).click();
  await expect(page.getByText("Direção de Obra")).toBeVisible();
  await expect(page.getByText("Segurança no Trabalho")).toBeVisible();
  await page.goto("/configuracoes");
  await page.getByRole("tab", { name: "Organização" }).click();
  await expect(page.getByTestId("industry-construcao")).toBeChecked();
});
