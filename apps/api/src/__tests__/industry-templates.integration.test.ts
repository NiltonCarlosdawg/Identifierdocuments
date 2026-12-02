/** Modelos por setor de atividade (0047): categorias próprias e departamentos sugeridos. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import Elysia from "elysia";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "../db";
import { withTenant } from "../db/withTenant";
import { organizations, plans, roles, sectors, userRoles, users } from "../db/schema";
import { authMiddleware, signToken } from "../middleware/auth";
import { tenantMiddleware } from "../middleware/tenant";
import { categoriesModule } from "../modules/categories.module";
import { tenantsModule } from "../modules/tenants.module";
import { generateIdentifier } from "../services/identifier.service";
import { setOrgIndustries } from "../services/industry.service";
import { missingSectors } from "../lib/industries";
import { withExtraCategories } from "../services/classifier.service";

const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const orgs: Record<"obra" | "geral", { id: string; userId: string; sectorId: string }> = {} as any;

const app = new (Elysia as any)().use(authMiddleware).use(tenantMiddleware).use(categoriesModule).use(tenantsModule);
const call = async (org: keyof typeof orgs, path: string, method = "GET", body?: unknown) => {
  const o = orgs[org];
  const token = await signToken({ userId: o.userId, tenantId: o.id, sectorId: o.sectorId, roles: ["ORG_ADMIN"] });
  return app.handle(new Request(`http://localhost${path}`, {
    method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }));
};
const categoryIds = async (org: keyof typeof orgs) => {
  const res = await call(org, "/categories");
  expect(res.status).toBe(200);
  const groups = (await res.json()).data.groups as Record<string, { id: string }[]>;
  return Object.values(groups).flat().map(c => c.id);
};
const sectorCodes = (org: keyof typeof orgs) => withTenant(orgs[org].id, async (tx) =>
  (await tx.select({ code: sectors.code }).from(sectors).where(eq(sectors.tenantId, orgs[org].id))).map(s => s.code).sort());

beforeAll(async () => {
  const [plan] = await db.select().from(plans).where(eq(plans.isFree, true)).limit(1);
  const [adminRole] = await db.select().from(roles).where(and(eq(roles.name, "ORG_ADMIN"), isNull(roles.tenantId))).limit(1);
  for (const key of ["obra", "geral"] as const) {
    const [org] = await db.insert(organizations).values({ name: `IT ${key} ${tag}`, slug: `it-${key}-${tag}`, identifierPrefix: "IT", planId: plan.id }).returning();
    const { userId, sectorId } = await withTenant(org.id, async (tx) => {
      const [s] = await tx.insert(sectors).values({ tenantId: org.id, name: "Administração", code: "ADM" }).returning();
      const [u] = await tx.insert(users).values({ tenantId: org.id, sectorId: s.id, email: `it-${key}-${tag}@test.com`, passwordHash: "x", fullName: "IT", tokensValidAfter: new Date(Date.now() - 60_000) }).returning();
      await tx.insert(userRoles).values({ userId: u.id, roleId: adminRole.id });
      return { userId: u.id, sectorId: s.id };
    });
    orgs[key] = { id: org.id, userId, sectorId };
  }
  // Como no registo com o setor "Construção".
  await withTenant(orgs.obra.id, (tx) => setOrgIndustries(tx, { tenantId: orgs.obra.id, userId: null, industries: ["construcao"], createSectors: true }));
});

afterAll(async () => {
  // Organizações e utilizadores ficam (a auditoria é imutável); o tag torna-os únicos.
});

describe("funções puras", () => {
  test("departamentos em falta: sem repetir código nem nome", () => {
    const out = missingSectors(["construcao", "advocacia"], [{ name: "financeiro", code: "XYZ" }, { name: "Outro", code: "OBR" }]);
    const codes = out.map(s => s.code);
    expect(codes).not.toContain("OBR"); // código já existe
    expect(codes).not.toContain("FIN"); // nome já existe ("financeiro")
    expect(codes).toContain("CON");
    expect(new Set(codes).size).toBe(codes.length);
  });
  test("o classificador recebe as categorias do setor antes dos exemplos", () => {
    const prompt = withExtraCategories("Lista:\nPROP — Proposta [Comercial]\n\nExemplos de classificação:\n1)", [{ id: "AMD", name: "Auto de Medição", group: "Construção" }]);
    expect(prompt).toContain("PROP — Proposta [Comercial]\nAMD — Auto de Medição [Construção]\n\nExemplos de classificação:");
  });
});

describe("modelos por setor", () => {
  test("registo com setor: categorias do setor e departamentos sugeridos", async () => {
    const ids = await categoryIds("obra");
    expect(ids).toEqual(expect.arrayContaining(["AMD", "CEM", "DOB", "PROP"]));
    expect(ids).not.toContain("PCL"); // Saúde não está ativa
    expect(await sectorCodes("obra")).toEqual(["ADM", "CMP", "FIN", "JUR", "OBR", "RH", "SEG"]);
  });

  test("sem setor: só as categorias gerais, e não se gera com uma categoria de setor", async () => {
    const ids = await categoryIds("geral");
    expect(ids).toContain("PROP");
    expect(ids).not.toContain("AMD");
    expect((await call("geral", "/categories/AMD")).status).toBe(404);
    const auth = { userId: orgs.geral.userId, tenantId: orgs.geral.id, sectorId: orgs.geral.sectorId, roles: ["ORG_ADMIN"] };
    await expect(withTenant(orgs.geral.id, (tx) => generateIdentifier(tx, auth, { categoryId: "AMD" }))).rejects.toThrow(/não está disponível/);
  });

  test("ativar um setor depois: categorias aparecem e os departamentos em falta são criados uma só vez", async () => {
    const res = await call("geral", "/tenants/me/industries", "PUT", { industries: ["advocacia"], createSectors: true });
    expect(res.status).toBe(200);
    expect((await res.json()).data.sectorsCreated.map((s: { code: string }) => s.code)).toEqual(["CON", "CNS", "SCR", "FIN"]);
    expect(await categoryIds("geral")).toEqual(expect.arrayContaining(["PJU", "HON"]));
    const again = await call("geral", "/tenants/me/industries", "PUT", { industries: ["advocacia"], createSectors: true });
    expect((await again.json()).data.sectorsCreated).toEqual([]);

    const auth = { userId: orgs.geral.userId, tenantId: orgs.geral.id, sectorId: orgs.geral.sectorId, roles: ["ORG_ADMIN"] };
    const id = await withTenant(orgs.geral.id, (tx) => generateIdentifier(tx, auth, { categoryId: "HON" }));
    expect(JSON.stringify(id)).toContain("-HON-");
  });

  test("setor desconhecido é recusado", async () => {
    expect((await call("geral", "/tenants/me/industries", "PUT", { industries: ["pesca"] })).status).toBe(422);
  });

  test("a lista de modelos é pública (o registo mostra-a)", async () => {
    const res = await app.handle(new Request("http://localhost/tenants/industries"));
    expect(res.status).toBe(200);
    expect((await res.json()).data.map((i: { id: string }) => i.id)).toEqual(["construcao", "saude", "ensino", "advocacia"]);
  });
});
