/** Licença unificada (29/11/2026): updateLicense é o único caminho, e escreve em organizations. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "../db";
import { withTenant } from "../db/withTenant";
import { auditLogs, licenses, organizations, plans } from "../db/schema";
import {
  findOrgByLicense, getTenantLicense, LicenseUpdateError, trialLicenseValues, updateLicense,
} from "../services/license.service";

const DAY = 24 * 3600 * 1000;
const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
let orgId = "";
let licenseNumber = "";
const legacyNumber = `LEGACY-${tag}`.toUpperCase();

const org = async () => (await db.select().from(organizations).where(eq(organizations.id, orgId)))[0];
const update = (changes: Parameters<typeof updateLicense>[2], now?: Date) =>
  withTenant(orgId, (tx) => updateLicense(tx, orgId, changes, { by: { source: "test" } }, now));

beforeAll(async () => {
  const [plan] = await db.select().from(plans).where(eq(plans.isFree, true)).limit(1);
  const [row] = await db.insert(organizations).values({
    name: `LU ${tag}`, slug: `lu-${tag}`, identifierPrefix: "LU", planId: plan.id, ...trialLicenseValues(),
  }).returning();
  orgId = row.id;
  licenseNumber = row.licenseNumber!;
  // Número antigo, como os que ficaram na tabela licenses.
  await withTenant(orgId, (tx) => tx.insert(licenses).values({ tenantId: orgId, licenseNumber: legacyNumber, status: "trial" }));
});

afterAll(async () => {
  await withTenant(orgId, async (tx) => {
    await tx.execute(sql`DELETE FROM email_logs WHERE tenant_id = ${orgId}`);
    await tx.delete(auditLogs).where(eq(auditLogs.tenantId, orgId));
    await tx.delete(licenses).where(eq(licenses.tenantId, orgId));
  });
  await db.delete(organizations).where(eq(organizations.id, orgId));
});

describe("updateLicense", () => {
  test("prolonga a partir do fim actual quando ainda não terminou, e de hoje quando já terminou", async () => {
    const now = new Date();
    const fim = new Date(now.getTime() + 10 * DAY);
    await update({ validUntil: fim }, now);
    await update({ extendDays: 30 }, now);
    expect((await org()).licenseValidUntil!.getTime()).toBe(fim.getTime() + 30 * DAY);

    await update({ validUntil: new Date(now.getTime() - 3 * DAY) }, now);
    await update({ extendDays: 30 }, now);
    expect((await org()).licenseValidUntil!.getTime()).toBe(now.getTime() + 30 * DAY);
  });

  test("audita antes e depois, e a suspensão tem efeito logo no licenseGuard (sem esperar pela cache)", async () => {
    expect((await getTenantLicense(orgId))!.canWrite).toBe(true); // fica em cache
    try {
      await update({ status: "suspended" });
      const info = await getTenantLicense(orgId);
      expect(info!.state).toBe("suspended");
      expect(info!.canWrite).toBe(false);

      const [row] = await withTenant(orgId, (tx) => tx.select().from(auditLogs)
        .where(and(eq(auditLogs.tenantId, orgId), eq(auditLogs.action, "LICENSE_UPDATED")))
        .orderBy(desc(auditLogs.createdAt)).limit(1));
      const last = JSON.parse(row.metadata!);
      expect(last.source).toBe("test");
      expect(last.before.status).toBe("active");
      expect(last.after.status).toBe("suspended");
    } finally {
      await update({ status: "active" });
    }
  });

  test("recusa pedidos vazios ou com validUntil e extendDays ao mesmo tempo", async () => {
    await expect(update({})).rejects.toBeInstanceOf(LicenseUpdateError);
    await expect(update({ validUntil: null, extendDays: 1 })).rejects.toBeInstanceOf(LicenseUpdateError);
  });

  test("sem o GUC da plataforma, a base de dados continua a recusar a alteração (LIC02)", async () => {
    const other = (await org()).licenseStatus === "suspended" ? "active" : "suspended"; // tem de mudar para o trigger actuar
    await expect(withTenant(orgId, (tx) => tx.update(organizations)
      .set({ licenseStatus: other }).where(eq(organizations.id, orgId)))).rejects.toThrow();
  });
});

describe("findOrgByLicense", () => {
  test("encontra pelo número actual e pelo número antigo da tabela licenses", async () => {
    expect(await findOrgByLicense(licenseNumber)).toBe(orgId);
    expect(await findOrgByLicense(licenseNumber.toLowerCase().replace(/-/g, " "))).toBe(orgId);
    expect(await findOrgByLicense(legacyNumber)).toBe(orgId);
    expect(await findOrgByLicense("DOCID-2026-0000-0000-0000")).toBeNull();
  });
});
