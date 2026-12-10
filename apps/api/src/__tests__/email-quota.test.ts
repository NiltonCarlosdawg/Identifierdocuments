/**
 * Quotas de e-mail por plano (migração 0067): o plano gratuito tem 30 e-mails por mês e,
 * nos outros planos, o limite é o que a provedora define no painel (null = sem limite).
 * Com a quota esgotada o e-mail não entra na fila; os avisos obrigatórios saem sempre.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { withTenant } from "../db/withTenant";
import { emailLogs, organizations, plans } from "../db/schema";
import { emailQuotaLeft, enqueueEmail } from "../services/email/tenant-email.service";

const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
let orgId: string;
let freeOrgId = "";
let planId = "";
let freePlanId = "";

const queued = (tenant: string) => withTenant(tenant, (tx) =>
  tx.select().from(emailLogs).where(eq(emailLogs.tenantId, tenant)));

const push = (tenant: string, event: "document_shared" | "password_changed" = "document_shared") =>
  withTenant(tenant, (tx) => enqueueEmail(tx, {
    tenantId: tenant,
    eventType: event,
    recipientEmail: `quota-${tag}@test.com`,
    subject: "Teste de quota",
    templateData: {},
    dedupeKey: `${event}:${Math.random()}`,
  }));

beforeAll(async () => {
  const [free] = await db.select({ id: plans.id, limit: plans.monthlyEmails })
    .from(plans).where(eq(plans.isFree, true)).limit(1);
  expect(free).toBeTruthy();
  freePlanId = free.id;

  const [plan] = await db.insert(plans).values({
    name: `Quota ${tag}`, price: 5000, maxUsers: 3, monthlyOnlineIdentifiers: 50,
    offlineBudgetPerMachine: 20, monthlyEmails: 2,
  }).returning({ id: plans.id });
  planId = plan.id;

  const [org] = await db.insert(organizations).values({
    name: `Quota Org ${tag}`, slug: `quota-${tag}`, identifierPrefix: "QT", planId,
  }).returning({ id: organizations.id });
  orgId = org.id;
});

afterAll(async () => {
  const ids = [orgId, freeOrgId].filter(Boolean);
  for (const id of ids) {
    await withTenant(id, (tx) => tx.delete(emailLogs).where(eq(emailLogs.tenantId, id)));
    await db.delete(organizations).where(eq(organizations.id, id));
  }
  if (planId) await db.delete(plans).where(eq(plans.id, planId));
});

describe("quotas de e-mail por plano", () => {
  test("o plano gratuito tem 30 e-mails por mês", async () => {
    const [free] = await db.select({ limit: plans.monthlyEmails }).from(plans).where(eq(plans.id, freePlanId));
    expect(free.limit).toBe(30);
  });

  test("plano com limite 2: o terceiro e-mail não entra na fila e fica registado", async () => {
    expect(await withTenant(orgId, (tx) => emailQuotaLeft(tx, orgId))).toBe(2);
    await push(orgId);
    await push(orgId);
    expect((await queued(orgId)).filter((r) => r.status !== "skipped").length).toBe(2);
    expect(await withTenant(orgId, (tx) => emailQuotaLeft(tx, orgId))).toBe(0);

    await push(orgId);
    await push(orgId);
    const rows = await queued(orgId);
    expect(rows.filter((r) => r.status !== "skipped").length).toBe(2);
    const blocked = rows.filter((r) => r.status === "skipped");
    expect(blocked.length).toBe(2);
    expect(blocked[0].lastError).toStartWith("QUOTA_EXCEEDED");
    // Os bloqueios não gastam quota: nova transacção continua a ver 0 disponíveis, não negativo.
    expect(await withTenant(orgId, (tx) => emailQuotaLeft(tx, orgId))).toBe(0);
  });

  test("aviso obrigatório (password alterada) sai mesmo com a quota esgotada", async () => {
    await push(orgId, "password_changed");
    const rows = await queued(orgId);
    expect(rows.filter((r) => r.eventType === "password_changed").length).toBe(1);
    expect(rows.filter((r) => r.eventType === "password_changed")[0].status).toBe("queued");
  });

  test("plano sem limite (null): a quota não bloqueia", async () => {
    const [free] = await db.select({ id: plans.id }).from(plans).where(eq(plans.isFree, true)).limit(1);
    const [org] = await db.insert(organizations).values({
      name: `Quota Free ${tag}`, slug: `quota-free-${tag}`, identifierPrefix: "QF", planId: free.id,
    }).returning({ id: organizations.id });
    freeOrgId = org.id;

    expect(await withTenant(freeOrgId, (tx) => emailQuotaLeft(tx, freeOrgId))).toBe(30);
    await db.update(plans).set({ monthlyEmails: null }).where(eq(plans.id, free.id));
    try {
      expect(await withTenant(freeOrgId, (tx) => emailQuotaLeft(tx, freeOrgId))).toBeNull();
      for (let i = 0; i < 35; i++) await push(freeOrgId);
      expect((await queued(freeOrgId)).length).toBe(35);
    } finally {
      await db.update(plans).set({ monthlyEmails: 30 }).where(eq(plans.id, free.id));
    }
  });
});
