// apps/api/src/__tests__/reminders.test.ts
import { describe, test, expect, beforeAll, afterAll, spyOn } from "bun:test";
import { db } from "../db";
import { organizations, sectors, users } from "../db/schema";
import { inArray } from "drizzle-orm";
import { findLicensesEndedSince, runRenewalSweep } from "../jobs/subscription-reminders";
import { getFreePlan } from "../services/subscription.service";
import { logger } from "../lib/logger";

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const tag = `rem-${Date.now()}`;
const now = new Date("2026-11-23T08:00:00.000Z");
const orgIds: string[] = [];
let freePlanId: string;

async function mkOrg(name: string, endsInMs: number, status: "active" | "suspended" = "active"): Promise<{ id: string; email: string }> {
  const slug = `${name}-${tag}`.toLowerCase().replace(/[^a-z0-9-]/g, "-");
  const [org] = await db.insert(organizations).values({
    name: `${name}-${tag}`, slug, planId: freePlanId,
    licenseStatus: status,
    licenseValidUntil: new Date(now.getTime() + endsInMs),
  }).returning();
  orgIds.push(org.id);
  const email = `${name}-${tag}@t.io`;
  const [sec] = await db.insert(sectors).values({
    tenantId: org.id, name: "S", code: `R${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
  }).returning();
  await db.insert(users).values({
    tenantId: org.id, sectorId: sec.id, email, passwordHash: "x", fullName: name,
  });
  return { id: org.id, email };
}

const ours = <T extends { tenantId: string }>(rows: T[]) => rows.filter((r) => orgIds.includes(r.tenantId));

beforeAll(async () => {
  freePlanId = (await getFreePlan()).id;
});

afterAll(async () => {
  if (!orgIds.length) return;
  await db.delete(users).where(inArray(users.tenantId, orgIds));
  await db.delete(sectors).where(inArray(sectors.tenantId, orgIds));
  await db.delete(organizations).where(inArray(organizations.id, orgIds));
});

describe("verificação diária: alerta à provedora", () => {
  test("só as licenças que terminaram nas últimas 24 h, sem as suspensas", async () => {
    const ended = await mkOrg("ended", -2 * HOUR);
    await mkOrg("old", -2 * DAY);         // já alertada na execução de anteontem
    await mkOrg("future", 3 * HOUR);      // ainda não terminou
    await mkOrg("susp", -2 * HOUR, "suspended"); // decisão da provedora: não precisa de alerta

    const found = ours(await findLicensesEndedSince(now));
    expect(found.map((r) => r.tenantId)).toEqual([ended.id]);
    expect(found[0].contactEmail).toBe(ended.email);
  });

  test("uma licença que termina depois das 08:00 é alertada na execução do dia seguinte, uma só vez", async () => {
    const later = await mkOrg("later", 10 * HOUR); // termina às 18:00 UTC

    expect(ours(await findLicensesEndedSince(now)).map((r) => r.tenantId)).not.toContain(later.id);
    expect(ours(await findLicensesEndedSince(new Date(now.getTime() + DAY))).map((r) => r.tenantId)).toContain(later.id);
    expect(ours(await findLicensesEndedSince(new Date(now.getTime() + 2 * DAY))).map((r) => r.tenantId)).not.toContain(later.id);
  });

  test("runRenewalSweep sem SMTP não lança e gera o alerta à provedora", async () => {
    const sweep = await mkOrg("sweep", -1 * HOUR);
    const infoSpy = spyOn(logger, "info");
    let result: { providerAlerts: number; licenseAlerts: number };
    let alerted = false;
    try {
      result = await runRenewalSweep(now);
      alerted = infoSpy.mock.calls.some((args) => args.some((a) => typeof a === "string" && a.includes(sweep.id)));
    } finally {
      infoSpy.mockRestore();
    }
    expect(result!.providerAlerts).toBeGreaterThanOrEqual(1);
    expect(alerted).toBe(true);
  }, 30_000); // a verificação percorre todas as organizações da BD de testes (avisos, aprovações, validades)
});
