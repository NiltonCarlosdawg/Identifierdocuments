// apps/api/src/__tests__/subscription-checks.test.ts
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { db } from "../db";
import { withTenant } from "../db/withTenant";
import { plans, organizations, users, identifiers, documents, sectors } from "../db/schema";
import { eq } from "drizzle-orm";
import {
  getSubscriptionContext, checkUserLimit, checkIdentifierQuota,
  getFreePlan,
} from "../services/subscription.service";

const tag = `chk-${Date.now()}`;
const DAY = 86400000;
let freePlan: any, paidPlan: any;
const orgs: string[] = [];

async function mkOrg(name: string, overrides: any = {}) {
  const id = crypto.randomUUID();
  orgs.push(id);
  await db.insert(organizations).values({
    id, name: `${name}-${tag}`, slug: `${name}-${tag}`.toLowerCase().replace(/[^a-z0-9-]/g, "-"),
    planId: overrides.planId ?? freePlan.id,
    licenseStatus: overrides.licenseStatus ?? "active",
    licenseValidUntil: overrides.validUntil,
    licenseMaxUsers: overrides.maxUsers,
  });
  return id;
}

beforeAll(async () => {
  freePlan = await getFreePlan();
  const [p] = await db.insert(plans).values({
    name: `paid-${tag}`, price: 100000, maxUsers: 2,
    monthlyOnlineIdentifiers: 2, offlineBudgetPerMachine: 100,
  }).returning();
  paidPlan = p;
});

afterAll(async () => {
  for (const id of orgs) {
    await withTenant(id, async (tx) => {
      await tx.delete(documents).where(eq(documents.tenantId, id));
      await tx.delete(identifiers).where(eq(identifiers.tenantId, id));
      await tx.delete(users).where(eq(users.tenantId, id)); // antes de sectors: FK users.sector_id
      await tx.delete(sectors).where(eq(sectors.tenantId, id));
      await tx.delete(organizations).where(eq(organizations.id, id));
    });
  }
  await db.delete(plans).where(eq(plans.name, `paid-${tag}`));
});

describe("subscription.service", () => {
  test("o estado vem da licença: em tolerância continua pago, depois dela fica expired", async () => {
    const grace = await mkOrg("grace", { planId: paidPlan.id, validUntil: new Date(Date.now() - 2 * DAY) });
    expect((await getSubscriptionContext(grace)).status).toBe("paid");
    expect((await getSubscriptionContext(grace)).licenseState).toBe("grace");
    expect(await checkUserLimit(grace)).toBeNull(); // na tolerância tudo funciona (docs/LICENCAS.md)

    const expired = await mkOrg("expired", { planId: paidPlan.id, validUntil: new Date(Date.now() - 8 * DAY) });
    expect((await getSubscriptionContext(expired)).status).toBe("expired");
    expect(await checkUserLimit(expired)).toMatchObject({ code: "SUBSCRIPTION_RESTRICTED" });

    const free = await mkOrg("free", { validUntil: new Date(Date.now() + 5 * DAY) });
    expect((await getSubscriptionContext(free)).status).toBe("free");
  });

  test("licença suspensa: restrito mesmo dentro do prazo; o admin mantém a quota de identificadores", async () => {
    const id = await mkOrg("susp", { planId: paidPlan.id, licenseStatus: "suspended", validUntil: new Date(Date.now() + 30 * DAY) });
    expect((await getSubscriptionContext(id)).status).toBe("suspended");
    expect(await checkUserLimit(id)).toMatchObject({ code: "SUBSCRIPTION_RESTRICTED" });
    expect(await checkIdentifierQuota(id)).toMatchObject({ code: "SUBSCRIPTION_RESTRICTED" });
    expect(await checkIdentifierQuota(id, undefined, true)).toBeNull();
  });

  test("o limite de utilizadores da licença tem prioridade sobre o do plano", async () => {
    const id = await mkOrg("licmax", { planId: paidPlan.id, maxUsers: 5 }); // plano: 2
    expect((await getSubscriptionContext(id)).maxUsers).toBe(5);
    await withTenant(id, async (tx) => {
      const [sec] = await tx.insert(sectors).values({ tenantId: id, name: "S", code: "SL" }).returning();
      for (let i = 0; i < 3; i++) await tx.insert(users).values({
        tenantId: id, sectorId: sec.id, email: `l${i}-${tag}@t.io`, passwordHash: "x", fullName: `L${i}`,
      });
      expect(await checkUserLimit(id, tx)).toBeNull(); // 3 de 5
    });
  });

  test("utilizadores desactivados não contam para o limite (como no trigger LIC01)", async () => {
    const id = await mkOrg("inactive", { planId: paidPlan.id }); // maxUsers: 2
    await withTenant(id, async (tx) => {
      const [sec] = await tx.insert(sectors).values({ tenantId: id, name: "S", code: "SI" }).returning();
      await tx.insert(users).values({ tenantId: id, sectorId: sec.id, email: `i0-${tag}@t.io`, passwordHash: "x", fullName: "I0" });
      await tx.insert(users).values({ tenantId: id, sectorId: sec.id, email: `i1-${tag}@t.io`, passwordHash: "x", fullName: "I1", isActive: false });
      expect(await checkUserLimit(id, tx)).toBeNull(); // 1 activo de 2
    });
  });

  test("checkUserLimit bloqueia acima do limite sem apagar utilizadores (migração over-limit)", async () => {
    const id = await mkOrg("over", { planId: paidPlan.id }); // maxUsers: 2
    await withTenant(id, async (tx) => {
      const [sec] = await tx.insert(sectors).values({ tenantId: id, name: "S", code: "SO" }).returning();
      for (let i = 0; i < 3; i++) await tx.insert(users).values({
        tenantId: id, sectorId: sec.id, email: `u${i}-${tag}@t.io`, passwordHash: "x", fullName: `U${i}`,
      });
      expect(await checkUserLimit(id, tx)).toMatchObject({ code: "SUBSCRIPTION_USER_LIMIT" });
      const n = await tx.select().from(users).where(eq(users.tenantId, id));
      expect(n.length).toBe(3); // nada foi apagado
    });
  });

  test("checkUserLimit bloqueia exatamente no limite", async () => {
    const id = await mkOrg("exact", { planId: paidPlan.id }); // maxUsers: 2
    await withTenant(id, async (tx) => {
      const [sec] = await tx.insert(sectors).values({ tenantId: id, name: "S", code: "SE" }).returning();
      for (let i = 0; i < 2; i++) await tx.insert(users).values({
        tenantId: id, sectorId: sec.id, email: `e${i}-${tag}@t.io`, passwordHash: "x", fullName: `E${i}`,
      });
      expect(await checkUserLimit(id, tx)).toMatchObject({ code: "SUBSCRIPTION_USER_LIMIT" });
    });
  });

  test("checkUserLimit permite abaixo do limite", async () => {
    const id = await mkOrg("under", { planId: paidPlan.id }); // 1 user de 2
    await withTenant(id, async (tx) => {
      const [sec] = await tx.insert(sectors).values({ tenantId: id, name: "S", code: "SU" }).returning();
      await tx.insert(users).values({ tenantId: id, sectorId: sec.id, email: `only-${tag}@t.io`, passwordHash: "x", fullName: "Only" });
      expect(await checkUserLimit(id, tx)).toBeNull();
    });
  });

  test("quota mensal de identificadores", async () => {
    const id = await mkOrg("quota", { planId: paidPlan.id }); // monthlyOnlineIdentifiers: 2
    await withTenant(id, async (tx) => {
      expect(await checkIdentifierQuota(id, tx)).toBeNull();
      // fixture mínima: sector + 2 identifiers; espelhar os campos obrigatórios
      // usados em critical-flow.test.ts (categoria do seed, ex. "PROP")
      const [sec] = await tx.insert(sectors).values({ tenantId: id, name: "S", code: "SQ" }).returning();
      for (let i = 0; i < 2; i++) await tx.insert(identifiers).values({
        tenantId: id, sectorId: sec.id, categoryId: "PROP", createdBy: null,
        identifier: `${tag}-q${i}`, sequence: i + 1,
      });
      expect(await checkIdentifierQuota(id, tx)).toMatchObject({ code: "IDENTIFIER_QUOTA_EXCEEDED" });
    });
  });

  test("identificadores físicos não consomem a quota mensal online", async () => {
    const id = await mkOrg("physical", { planId: paidPlan.id,
      validUntil: new Date(Date.now() + DAY) }); // monthlyOnlineIdentifiers: 2
    await withTenant(id, async (tx) => {
      const [sec] = await tx.insert(sectors).values({ tenantId: id, name: "S", code: "SP" }).returning();
      // 3 físicos acima do teto, mas nenhum digital: quota online intacta.
      for (let i = 0; i < 3; i++) await tx.insert(identifiers).values({
        tenantId: id, sectorId: sec.id, categoryId: "PROP", createdBy: null,
        identifier: `${tag}-phys${i}`, sequence: i + 1, origin: "physical",
      });
      expect(await checkIdentifierQuota(id, tx)).toBeNull();

      // Só os digitais contam: 2 digitais atingem o teto.
      for (let i = 0; i < 2; i++) await tx.insert(identifiers).values({
        tenantId: id, sectorId: sec.id, categoryId: "PROP", createdBy: null,
        identifier: `${tag}-dig${i}`, sequence: i + 10, origin: "digital",
      });
      expect(await checkIdentifierQuota(id, tx)).toMatchObject({ code: "IDENTIFIER_QUOTA_EXCEEDED" });
    });
  });
});
