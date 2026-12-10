/** Alerta de taxa de falhas de entrega (0068). Regra pura + PostgreSQL real. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { and, eq, sql } from "drizzle-orm";
import { db } from "../db";
import { withTenant } from "../db/withTenant";
import { emailLogs, organizations, plans, roles, userRoles, users } from "../db/schema";
import { deliveryAlertRate, runDeliveryAlerts } from "../jobs/delivery-alerts";

describe("regra do alerta de falhas de entrega", () => {
  test("exige um mínimo de falhas e uma taxa mínima", () => {
    expect(deliveryAlertRate({ total: 100, failed: 4 })).toBeNull(); // poucas falhas
    expect(deliveryAlertRate({ total: 100, failed: 5 })).toBeNull(); // 5%: taxa abaixo de 20%
  });
  test("taxa alta com volume suficiente dispara; volume pequeno não", () => {
    expect(deliveryAlertRate({ total: 20, failed: 6 })).toBe(0.3);
    expect(deliveryAlertRate({ total: 4, failed: 4 })).toBeNull(); // 100%, mas só 4 e-mails
    expect(deliveryAlertRate({ total: 0, failed: 0 })).toBeNull();
  });
});

describe("runDeliveryAlerts com PostgreSQL", () => {
  const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const now = new Date();
  const orgIds: string[] = [];
  let noisy: string, calm: string, adminId: string;

  const mkOrg = async (name: string) => {
    const [plan] = await db.select({ id: plans.id }).from(plans).where(eq(plans.isFree, true)).limit(1);
    const [org] = await db.insert(organizations).values({
      name: `DA ${name} ${tag}`, slug: `da-${name}-${tag}`, identifierPrefix: "DA", planId: plan.id,
    }).returning({ id: organizations.id });
    orgIds.push(org.id);
    return org.id;
  };

  const mkLogs = (tenantId: string, delivered: number, failed: number) => withTenant(tenantId, (tx) =>
    tx.insert(emailLogs).values(Array.from({ length: delivered + failed }, (_, i) => ({
      tenantId,
      eventType: "document_shared" as const,
      recipientEmail: `da-${i}-${tag}@test.com`,
      subject: "Teste de entrega",
      status: (i < failed ? "failed" : "delivered") as "failed" | "delivered",
      lastError: i < failed ? "SMTP 550" : null,
    }))));

  const alerts = (tenantId: string) => withTenant(tenantId, (tx) => tx.select().from(emailLogs)
    .where(and(eq(emailLogs.tenantId, tenantId), eq(emailLogs.eventType, "delivery_alert"))));

  beforeAll(async () => {
    noisy = await mkOrg("noisy");
    calm = await mkOrg("calm");
    adminId = await withTenant(noisy, async (tx) => {
      const [u] = await tx.insert(users).values({
        tenantId: noisy, email: `da-admin-${tag}@test.com`, passwordHash: "x", fullName: "Admin",
      }).returning();
      const [role] = await tx.insert(roles).values({ name: "ORG_ADMIN", tenantId: noisy }).returning();
      await tx.insert(userRoles).values({ userId: u.id, roleId: role.id });
      return u.id;
    });
    await mkLogs(noisy, 15, 5); // 25% de falhas
    await mkLogs(calm, 18, 2); // 10% de falhas
  });

  afterAll(async () => {
    for (const id of orgIds) {
      await withTenant(id, async (tx) => {
        await tx.delete(emailLogs).where(eq(emailLogs.tenantId, id));
        await tx.delete(userRoles).where(sql`${userRoles.userId} IN (SELECT id FROM ${users} WHERE ${users.tenantId} = ${id})`);
        await tx.delete(roles).where(eq(roles.tenantId, id));
        await tx.delete(users).where(eq(users.tenantId, id));
      });
      await db.delete(organizations).where(eq(organizations.id, id));
    }
  });

  test("avisa a organização com taxa alta e não a que está bem", async () => {
    await runDeliveryAlerts(now);
    const sent = await alerts(noisy);
    expect(sent).toHaveLength(1);
    expect(sent[0].recipientUserId).toBe(adminId);
    expect(sent[0].subject).toBe("Taxa de falhas de entrega de e-mail em 25%");
    expect(await alerts(calm)).toHaveLength(0);
  });

  test("um só aviso por organização e por dia", async () => {
    await runDeliveryAlerts(new Date(now.getTime() + 3600_000));
    expect(await alerts(noisy)).toHaveLength(1);
  });
});
