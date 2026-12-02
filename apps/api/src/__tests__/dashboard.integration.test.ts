/** Dashboard: os meus números recentes e os que esperam pelo documento (só os meus). */
import { beforeAll, describe, expect, test } from "bun:test";
import Elysia from "elysia";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { withTenant } from "../db/withTenant";
import { categories, identifiers, organizations, plans, sectors, users } from "../db/schema";
import { authMiddleware, signToken } from "../middleware/auth";
import { tenantMiddleware } from "../middleware/tenant";
import { dashboardModule } from "../modules/dashboard.module";

const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
let orgId = "", sectorId = "", me = "", other = "";
const app = new (Elysia as any)().use(authMiddleware).use(tenantMiddleware).use(dashboardModule);

beforeAll(async () => {
  const [plan] = await db.select().from(plans).where(eq(plans.isFree, true)).limit(1);
  const [org] = await db.insert(organizations).values({ name: `DB ${tag}`, slug: `db-${tag}`, identifierPrefix: "DB", planId: plan.id }).returning();
  orgId = org.id;
  const [cat] = await db.select().from(categories).limit(1);
  await withTenant(orgId, async (tx) => {
    const [s] = await tx.insert(sectors).values({ tenantId: orgId, name: "A", code: "SA" }).returning();
    sectorId = s.id;
    const [a] = await tx.insert(users).values({ tenantId: orgId, sectorId, email: `db-a-${tag}@t.com`, passwordHash: "x", fullName: "Eu", tokensValidAfter: new Date(Date.now() - 60_000) }).returning();
    const [b] = await tx.insert(users).values({ tenantId: orgId, sectorId, email: `db-b-${tag}@t.com`, passwordHash: "x", fullName: "Outro" }).returning();
    me = a.id; other = b.id;
    const rows = [
      ...Array.from({ length: 7 }, (_, i) => ({ by: me, status: i < 6 ? "active" : "attached" })),
      { by: other, status: "active" },
    ];
    await tx.insert(identifiers).values(rows.map((r, i) => ({
      tenantId: orgId, sectorId, categoryId: cat.id, identifier: `DB-${cat.id}-2026-1202-${String(i + 1).padStart(3, "0")}`,
      sequence: i + 1, status: r.status as any, createdBy: r.by, createdAt: new Date(Date.now() - (10 - i) * 1000),
    })));
  });
});

describe("GET /dashboard/me", () => {
  test("os meus 5 mais recentes e os 6 que esperam pelo documento (sem os de outra pessoa)", async () => {
    const token = await signToken({ userId: me, tenantId: orgId, sectorId, roles: [] });
    const res = await app.handle(new Request("http://localhost/dashboard/me", { headers: { authorization: `Bearer ${token}` } }));
    expect(res.status).toBe(200);
    const { data } = await res.json();
    expect(data.recent).toHaveLength(5);
    expect(data.recent[0].identifier).toEndWith("-007"); // o mais recente primeiro
    expect(data.toAttach.total).toBe(6);
    expect(data.toAttach.items).toHaveLength(5);
    expect(data.toAttach.items.every((i: { status: string }) => i.status === "active")).toBe(true);
    expect([...data.recent, ...data.toAttach.items].some((i: { identifier: string }) => i.identifier.endsWith("-008"))).toBe(false);
  });
});
