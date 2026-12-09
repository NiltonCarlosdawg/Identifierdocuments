/** Relatórios mensais (P1 nº 13): números do mês, categorias, setores e CSV. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import Elysia from "elysia";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { withTenant } from "../db/withTenant";
import { categories, documents, identifiers, organizations, plans, roles, sectors, userRoles, users } from "../db/schema";
import { authMiddleware } from "../middleware/auth";
import { tenantMiddleware } from "../middleware/tenant";
import { authModule } from "../modules/auth.module";
import { reportsModule } from "../modules/reports.module";
import { hashPassword } from "../lib/password";
import { csvCell, monthRange, reportToCsv } from "../services/reports.service";

const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const password = "testpass123";
let orgId = "", planId = "";
const tokens: Record<string, string> = {};
const month = new Date().toISOString().slice(0, 7);

const app = new (Elysia as any)().use(authMiddleware).use(tenantMiddleware).use(authModule).use(reportsModule);

async function call(path: string, opts: { method?: string; token?: string } = {}) {
  const headers: Record<string, string> = {};
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  const res = await app.handle(new Request(`http://localhost${path}`, { method: opts.method ?? "GET", headers }));
  const isCsv = res.headers.get("content-type")?.includes("csv") ?? false;
  if (isCsv) return { status: res.status, json: null, text: await res.text() };
  return { status: res.status, json: await res.json().catch(() => null), text: null };
}

beforeAll(async () => {
  const [plan] = await db.insert(plans).values({
    name: `Rel ${tag}`, price: 0, maxUsers: 5, monthlyOnlineIdentifiers: 100, offlineBudgetPerMachine: 10,
  }).returning();
  planId = plan.id;
  const [org] = await db.insert(organizations).values({ name: `Rel ${tag}`, slug: `rel-${tag}`, identifierPrefix: "RL", planId }).returning();
  orgId = org.id;
  const hash = await hashPassword(password);
  await withTenant(orgId, async (tx) => {
    const [sector] = await tx.insert(sectors).values({ tenantId: orgId, name: "Financeiro", code: "FIN" }).returning();
    const [adminRole] = await tx.insert(roles).values({ tenantId: orgId, name: "ORG_ADMIN" }).returning();
    const past = new Date(Date.now() - 60_000);
    for (const key of ["admin", "member"]) {
      const [u] = await tx.insert(users).values({
        tenantId: orgId, sectorId: sector.id, email: `rel-${key}-${tag}@test.com`, passwordHash: hash,
        fullName: `Pessoa ${key}`, tokensValidAfter: past,
      }).returning();
      tokens[key] = u.id;
      if (key === "admin") await tx.insert(userRoles).values({ userId: u.id, roleId: adminRole.id });
    }
    const [cat] = await tx.insert(categories).values({ id: `rel-cat-${tag}`, name: "Facturas", group: "fiscal", prefix: `RF${tag.slice(-5).toUpperCase()}` }).returning();
    for (const [i, status] of (["attached", "active"] as const).entries()) {
      const [ident] = await tx.insert(identifiers).values({
        tenantId: orgId, sectorId: sector.id, categoryId: cat.id, identifier: `RL-FIN-2026-1209-00${i + 1}`,
        sequence: i + 1, status, createdBy: tokens.admin,
      }).returning();
      if (status === "attached") {
        await tx.insert(documents).values({ tenantId: orgId, identifierId: ident.id, kind: "primary", uploadedBy: tokens.admin });
      }
    }
  });
  // Login pela própria app (o token vem do authModule).
  for (const key of ["admin", "member"]) {
    const res = await app.handle(new Request("http://localhost/auth/login", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: `rel-${key}-${tag}@test.com`, password }),
    }));
    tokens[key] = (await res.json() as any).data.token;
  }
}, 30_000);

afterAll(async () => {
  await db.update(plans).set({ active: false }).where(eq(plans.id, planId));
});

describe("regras puras", () => {
  test("o mês é validado; sem mês usa o corrente", () => {
    const now = new Date("2026-03-15T10:00:00Z");
    expect(monthRange("2026-01", now).key).toBe("2026-01");
    expect(monthRange("2026-13", now).key).toBe("2026-03");
    expect(monthRange(undefined, now).key).toBe("2026-03");
    const r = monthRange("2026-02", now);
    expect([r.from.toISOString(), r.to.toISOString()]).toEqual(["2026-02-01T00:00:00.000Z", "2026-03-01T00:00:00.000Z"]);
  });

  test("CSV protege vírgulas e aspas", () => {
    expect(csvCell("Facturas, notas")).toBe('"Facturas, notas"');
    expect(csvCell('diz "sim"')).toBe('"diz ""sim"""');
    expect(csvCell(3)).toBe("3");
  });
});

describe("relatório no mês", () => {
  test("conta identificadores, documentos e categorias", async () => {
    const r = await call(`/reports/monthly?month=${month}`, { token: tokens.admin });
    expect(r.status).toBe(200);
    expect(r.json.data.month).toBe(month);
    expect(r.json.data.identifiers.total).toBe(2);
    expect(r.json.data.identifiers.byStatus).toEqual({ attached: 1, active: 1 });
    expect(r.json.data.documents).toEqual({ total: 1, uploaded: 1 });
    expect(r.json.data.byCategory).toEqual([{ category: "Facturas", total: 2 }]);
    expect(r.json.data.bySector).toEqual([{ sector: "Financeiro", total: 2 }]);
  });

  test("um mês sem movimento devolve zeros", async () => {
    const r = await call("/reports/monthly?month=2025-01", { token: tokens.admin });
    expect(r.json.data.identifiers.total).toBe(0);
    expect(r.json.data.byCategory).toEqual([]);
  });

  test("só administradores vêem o relatório", async () => {
    expect((await call("/reports/monthly", { token: tokens.member })).status).toBe(403);
    expect((await call("/reports/monthly.csv", { token: tokens.member })).status).toBe(403);
  });

  test("o CSV leva o resumo, as categorias e os dias", async () => {
    const r = await call(`/reports/monthly.csv?month=${month}`, { token: tokens.admin });
    expect(r.status).toBe(200);
    expect(r.text).toContain("Resumo;Valor");
    expect(r.text).toContain("Identificadores;2");
    expect(r.text).toContain("Documentos enviados no mes;1");
    expect(r.text).toContain("Facturas;2");
    expect(r.text).toContain("Financeiro;2");
  });

  test("o CSV de um relatório vazio ainda tem cabeçalho", async () => {
    const empty = await call("/reports/monthly?month=2025-01", { token: tokens.admin });
    expect(reportToCsv(empty.json.data)).toContain("Resumo;Valor");
  });
});
