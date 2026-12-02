/** Avisos de validade configuráveis (0048) e resumo semanal. */
import { beforeAll, describe, expect, test } from "bun:test";
import Elysia from "elysia";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "../db";
import { withTenant } from "../db/withTenant";
import { categories, identifiers, organizations, plans, roles, sectors, userRoles, users } from "../db/schema";
import { authMiddleware, signToken } from "../middleware/auth";
import { tenantMiddleware } from "../middleware/tenant";
import { tenantsModule } from "../modules/tenants.module";
import { expiryStageFor, todayIn } from "../services/identifier-fields.service";
import { runExpiryAlerts } from "../jobs/document-expiry";
import { runExpiryDigest, weekKey } from "../jobs/expiry-digest";

const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
let orgId = "", sectorId = "", admin = "", other = "";
const app = new (Elysia as any)().use(authMiddleware).use(tenantMiddleware).use(tenantsModule);
const call = async (path: string, method = "GET", body?: unknown) => {
  const token = await signToken({ userId: admin, tenantId: orgId, sectorId, roles: [] });
  const res = await app.handle(new Request(`http://localhost${path}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }));
  return { status: res.status, json: await res.json() };
};
const day = (n: number) => new Date(Date.parse(`${todayIn(new Date())}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const stageOf = async (ident: string) => (await withTenant(orgId, (tx) => tx.select({ s: identifiers.expiryStage }).from(identifiers).where(eq(identifiers.identifier, ident))))[0].s;

beforeAll(async () => {
  const [plan] = await db.select().from(plans).where(eq(plans.isFree, true)).limit(1);
  const [org] = await db.insert(organizations).values({ name: `EX ${tag}`, slug: `ex-${tag}`, identifierPrefix: "EX", planId: plan.id }).returning();
  orgId = org.id;
  const [adminRole] = await db.select().from(roles).where(and(eq(roles.name, "ORG_ADMIN"), isNull(roles.tenantId))).limit(1);
  await withTenant(orgId, async (tx) => {
    const [s] = await tx.insert(sectors).values({ tenantId: orgId, name: "A", code: "SA" }).returning();
    sectorId = s.id;
    const [a] = await tx.insert(users).values({ tenantId: orgId, sectorId, email: `ex-a-${tag}@t.com`, passwordHash: "x", fullName: "Admin EX", tokensValidAfter: new Date(Date.now() - 60_000) }).returning();
    const [o] = await tx.insert(users).values({ tenantId: orgId, sectorId, email: `ex-o-${tag}@t.com`, passwordHash: "x", fullName: "Outra EX" }).returning();
    admin = a.id; other = o.id;
    await tx.insert(userRoles).values({ userId: admin, roleId: adminRole.id });
    await tx.insert(identifiers).values([
      { tenantId: orgId, sectorId, categoryId: "CPS", identifier: `EX-CPS-2026-1202-001`, sequence: 1, status: "attached", createdBy: admin, validUntil: day(60) },
      { tenantId: orgId, sectorId, categoryId: "PROP", identifier: `EX-PROP-2026-1202-002`, sequence: 2, status: "attached", createdBy: admin, validUntil: day(60) },
      { tenantId: orgId, sectorId, categoryId: "PROP", identifier: `EX-PROP-2026-1202-003`, sequence: 3, status: "attached", createdBy: other, validUntil: day(-3) },
    ]);
  });
});

describe("primeiro aviso configurável", () => {
  test("regra pura: 90 dias avisa a 60; os 30 por omissão não", () => {
    expect(expiryStageFor(day(60), day(0), 90)).toBe(1);
    expect(expiryStageFor(day(60), day(0))).toBe(0);
    expect(expiryStageFor(day(5), day(0), 90)).toBe(2);
    expect(expiryStageFor(day(-2), day(0), 90)).toBe(3);
  });

  test("API: 90 dias para contratos de prestação de serviços; categoria indisponível recusada", async () => {
    expect((await call("/tenants/me/expiry-settings", "PUT", { firstNoticeDays: 30, rules: [{ categoryId: "AMD", firstNoticeDays: 60 }] })).status).toBe(422); // Construção não ativa
    const put = await call("/tenants/me/expiry-settings", "PUT", { firstNoticeDays: 30, rules: [{ categoryId: "CPS", firstNoticeDays: 90 }] });
    expect(put.status).toBe(200);
    const got = await call("/tenants/me/expiry-settings");
    expect(got.json.data.firstNoticeDays).toBe(30);
    expect(got.json.data.rules).toEqual([expect.objectContaining({ categoryId: "CPS", firstNoticeDays: 90 })]);
  });

  test("o job avisa o contrato a 60 dias (regra de 90) e não a proposta (30 da organização)", async () => {
    await runExpiryAlerts(new Date(), orgId);
    expect(await stageOf("EX-CPS-2026-1202-001")).toBe(1);
    expect(await stageOf("EX-PROP-2026-1202-002")).toBe(0);
  });
});

describe("resumo semanal", () => {
  test("chave da semana é a segunda-feira", () => {
    expect(weekKey("2026-12-02")).toBe("2026-11-30"); // quarta → segunda
    expect(weekKey("2026-11-30")).toBe("2026-11-30");
    expect(weekKey("2026-12-06")).toBe("2026-11-30"); // domingo
  });
  test("um resumo por pessoa com documentos nos próximos 30 dias ou expirados na última semana", async () => {
    // Admin: nada nos próximos 30 dias (os dela expiram a 60). Outra: um expirado há 3 dias.
    expect(await runExpiryDigest(new Date(), { onlyOrg: orgId, force: true })).toBe(1);
  });
});
