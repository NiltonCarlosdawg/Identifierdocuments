import { expect, test } from "@playwright/test";

/**
 * Página pública do estado do serviço (/estado/): com a API de teste (sem sondagens: 90 dias
 * sem dados) e com dados simulados (cores, disponibilidade, quebras).
 */
test("estado do serviço com a API real: 90 dias, sem dados", async ({ page }) => {
  await page.goto("/estado/");
  await expect(page.getByRole("heading", { name: "Estado do serviço" })).toBeVisible();
  await expect(page.getByTestId("status-state")).toHaveAttribute("data-state", "unknown");
  await expect(page.getByTestId("status-bars").locator("span")).toHaveCount(90);
});

test("estado do serviço com dados: cores por dia, disponibilidade e quebras", async ({ page }) => {
  const today = new Date();
  const days = Array.from({ length: 90 }, (_, i) => {
    const d = new Date(today.getTime() - (89 - i) * 86_400_000).toISOString().slice(0, 10);
    return { day: d, uptime: i < 60 ? null : i === 88 ? 97.5 : i === 80 ? 99.5 : 100, downMinutes: i === 88 ? 36 : 0, incidents: i === 88 ? 1 : 0, maintenanceMinutes: 0 };
  });
  await page.route("**/public/status", (route) => route.fulfill({
    json: { data: {
      state: "operational", checkedAt: new Date().toISOString(), uptime90: 99.876, days,
      incidents: [{ start: new Date(today.getTime() - 86_400_000).toISOString(), end: new Date().toISOString(), durationMinutes: 36, maintenance: false }],
    } },
  }));
  await page.goto("/estado/");
  await expect(page.getByTestId("status-state")).toContainText("Todos os sistemas a funcionar");
  await expect(page.getByTestId("status-uptime")).toContainText("99,876 % nos últimos 90 dias");
  const bars = page.getByTestId("status-bars").locator("span");
  await expect(bars.nth(88)).toHaveClass(/bg-docid-error/);
  await expect(bars.nth(80)).toHaveClass(/bg-docid-tertiary/);
  await expect(bars.nth(89)).toHaveClass(/bg-docid-secondary/);
  await expect(bars.nth(10)).toHaveClass(/bg-docid-border/);
  await expect(bars.nth(88)).toHaveAttribute("title", /36 min em baixo/);
  await expect(page.getByTestId("status-incidents")).toContainText("36 min");
});
