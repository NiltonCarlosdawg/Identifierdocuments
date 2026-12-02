/** Pesquisa global (Ctrl+K): mesmas regras de acesso das listas; pessoas só para quem as gere. */
import { beforeAll, describe, expect, test } from "bun:test";
import Elysia from "elysia";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "../db";
import { withTenant } from "../db/withTenant";
import { categories, identifiers, organizations, plans, roles, sectors, userRoles, users } from "../db/schema";
import { authMiddleware, signToken } from "../middleware/auth";
import { tenantMiddleware } from "../middleware/tenant";
import { searchModule } from "../modules/search.module";

const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
let orgId = "", secA = "", secB = "", member = "", admin = "";
const app = new (Elysia as any)().use(authMiddleware).use(tenantMiddleware).use(searchModule);
const search = async (userId: string, sectorId: string, q: string) => {
  const token = await signToken({ userId, tenantId: orgId, sectorId, roles: [] });
  const res = await app.handle(new Request(`http://localhost/search?q=${encodeURIComponent(q)}`, { headers: { authorization: `Bearer ${token}` } }));
  expect(res.status).toBe(200);
  return (await res.json()).data;
};

beforeAll(async () => {
  const [plan] = await db.select().from(plans).where(eq(plans.isFree, true)).limit(1);
  const [org] = await db.insert(organizations).values({ name: `SR ${tag}`, slug: `srch-${tag}`, identifierPrefix: "SR", planId: plan.id }).returning();
  orgId = org.id;
  const [cat] = await db.select().from(categories).limit(1);
  const [adminRole] = await db.select().from(roles).where(and(eq(roles.name, "ORG_ADMIN"), isNull(roles.tenantId))).limit(1);
  await withTenant(orgId, async (tx) => {
    const [a] = await tx.insert(sectors).values({ tenantId: orgId, name: "A", code: "SA" }).returning();
    const [b] = await tx.insert(sectors).values({ tenantId: orgId, name: "B", code: "SB" }).returning();
    secA = a.id; secB = b.id;
    const [m] = await tx.insert(users).values({ tenantId: orgId, sectorId: secA, email: `sr-m-${tag}@t.com`, passwordHash: "x", fullName: "Marta Kiluanji", tokensValidAfter: new Date(Date.now() - 60_000) }).returning();
    const [ad] = await tx.insert(users).values({ tenantId: orgId, sectorId: secA, email: `sr-a-${tag}@t.com`, passwordHash: "x", fullName: "Admin Kiluanji", tokensValidAfter: new Date(Date.now() - 60_000) }).returning();
    member = m.id; admin = ad.id;
    await tx.insert(userRoles).values({ userId: admin, roleId: adminRole.id });
    await tx.insert(identifiers).values([
      { tenantId: orgId, sectorId: secA, categoryId: cat.id, identifier: `SR-${cat.id}-2026-1202-001`, sequence: 1, status: "active", visibility: "public", issuedTo: "Kiluanji Comércio", createdBy: admin },
      { tenantId: orgId, sectorId: secB, categoryId: cat.id, identifier: `SR-${cat.id}-2026-1202-002`, sequence: 2, status: "active", visibility: "sector_only", issuedTo: "Kiluanji Restrito", createdBy: admin },
    ]);
  });
});

describe("GET /search", () => {
  test("membro: só os identificadores que pode ver e nenhuma pessoa", async () => {
    const r = await search(member, secA, "kiluanji");
    expect(r.identifiers.map((i: { issuedTo: string }) => i.issuedTo)).toEqual(["Kiluanji Comércio"]);
    expect(r.people).toEqual([]);
  });
  test("administrador: também os restritos e as pessoas", async () => {
    const r = await search(admin, secA, "kiluanji");
    expect(r.identifiers).toHaveLength(2);
    expect(r.people.map((p: { fullName: string }) => p.fullName).sort()).toEqual(["Admin Kiluanji", "Marta Kiluanji"]);
  });
  test("menos de 2 caracteres não pesquisa", async () => {
    expect(await search(admin, secA, "k")).toEqual({ identifiers: [], documents: [], people: [] });
  });
});
