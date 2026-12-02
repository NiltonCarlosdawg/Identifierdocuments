/** Aprovações: decisão em lote, encaminhar (ausências) e lembretes de pedidos parados. */
import { beforeAll, describe, expect, test } from "bun:test";
import Elysia from "elysia";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "../db";
import { withTenant } from "../db/withTenant";
import { approvals, categories, documents, identifiers, notifications, organizations, plans, roles, sectors, userRoles, users } from "../db/schema";
import { authMiddleware, signToken } from "../middleware/auth";
import { tenantMiddleware } from "../middleware/tenant";
import { approvalsModule } from "../modules/approvals.module";
import { runApprovalReminders } from "../jobs/approval-reminders";

const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
let orgId = "", sectorId = "";
const u: Record<"admin" | "sup" | "member", string> = { admin: "", sup: "", member: "" };
const app = new (Elysia as any)().use(authMiddleware).use(tenantMiddleware).use(approvalsModule);
const call = async (who: keyof typeof u, path: string, method = "GET", body?: unknown) => {
  const token = await signToken({ userId: u[who], tenantId: orgId, sectorId, roles: [] });
  const res = await app.handle(new Request(`http://localhost${path}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }));
  return { status: res.status, json: await res.json() };
};
const newApproval = async (daysAgo = 0) => withTenant(orgId, async (tx) => {
  const [cat] = await tx.select().from(categories).limit(1);
  const n = Math.floor(Math.random() * 1e6);
  const [ident] = await tx.insert(identifiers).values({ tenantId: orgId, sectorId, categoryId: cat.id, identifier: `AB-${cat.id}-2026-1202-${n}`, sequence: n, status: "attached", createdBy: u.sup }).returning();
  const [doc] = await tx.insert(documents).values({ tenantId: orgId, identifierId: ident.id, kind: "primary", uploadedBy: u.sup, tags: "[]" } as any).returning();
  const [a] = await tx.insert(approvals).values({ tenantId: orgId, documentId: doc.id, sectorId, supervisorId: u.sup, requesterId: u.member, type: "access_request", status: "pending", requestedAt: new Date(Date.now() - daysAgo * 86_400_000) }).returning();
  return a.id;
});

beforeAll(async () => {
  const [plan] = await db.select().from(plans).where(eq(plans.isFree, true)).limit(1);
  const [org] = await db.insert(organizations).values({ name: `AB ${tag}`, slug: `ab-${tag}`, identifierPrefix: "AB", planId: plan.id }).returning();
  orgId = org.id;
  const role = async (name: string) => (await db.select().from(roles).where(and(eq(roles.name, name), isNull(roles.tenantId))).limit(1))[0];
  const [adminRole, supRole] = [await role("ORG_ADMIN"), await role("SECTOR_SUPERVISOR")];
  await withTenant(orgId, async (tx) => {
    const [s] = await tx.insert(sectors).values({ tenantId: orgId, name: "A", code: "SA" }).returning();
    sectorId = s.id;
    for (const [k, name] of [["admin", "Admin AB"], ["sup", "Supervisora AB"], ["member", "Membro AB"]] as const) {
      const [x] = await tx.insert(users).values({ tenantId: orgId, sectorId, email: `ab-${k}-${tag}@t.com`, passwordHash: "x", fullName: name, tokensValidAfter: new Date(Date.now() - 60_000) }).returning();
      u[k] = x.id;
    }
    await tx.insert(userRoles).values([{ userId: u.admin, roleId: adminRole.id }, { userId: u.sup, roleId: supRole.id }]);
  });
});

describe("decisão em lote", () => {
  test("aprova vários; um já decidido falha sem desfazer os outros", async () => {
    const [a, b, c] = [await newApproval(), await newApproval(), await newApproval()];
    await call("sup", `/approvals/${c}`, "PATCH", { status: "rejected" });
    const r = await call("sup", "/approvals/batch", "POST", { ids: [a, b, c], status: "approved", notes: "OK em lote" });
    expect(r.status).toBe(200);
    expect(r.json.data.done).toBe(2);
    expect(r.json.data.failed).toBe(1);
    const rows = await withTenant(orgId, (tx) => tx.select().from(approvals).where(eq(approvals.tenantId, orgId)));
    expect(rows.find(x => x.id === a)).toMatchObject({ status: "approved", notes: "OK em lote" });
    expect(rows.find(x => x.id === c)?.status).toBe("rejected");
  });

  test("ninguém decide o próprio pedido, nem em lote", async () => {
    const a = await newApproval();
    const r = await call("member", "/approvals/batch", "POST", { ids: [a], status: "approved" });
    expect(r.json.data.done).toBe(0);
  });
});

describe("encaminhar", () => {
  test("a supervisora passa o pedido à administradora; não pode ir para quem pediu", async () => {
    const a = await newApproval();
    expect((await call("sup", `/approvals/${a}/forward`, "POST", { userId: u.member })).status).toBe(400);
    const ok = await call("sup", `/approvals/${a}/forward`, "POST", { userId: u.admin });
    expect(ok.status).toBe(200);
    expect(ok.json.data.supervisorId).toBe(u.admin);
    expect((await call("member", `/approvals/${a}/forward`, "POST", { userId: u.sup })).status).toBe(403);
  });

  test("lista de quem decide: supervisores e administradores", async () => {
    const r = await call("sup", "/approvals/approvers");
    expect(r.json.data.map((x: { fullName: string }) => x.fullName).sort()).toEqual(["Admin AB", "Supervisora AB"]);
  });
});

describe("lembretes de pedidos parados", () => {
  test("só os pendentes há 3 dias ou mais, uma vez por dia", async () => {
    await withTenant(orgId, (tx) => tx.update(approvals).set({ status: "rejected" }).where(and(eq(approvals.tenantId, orgId), eq(approvals.status, "pending"))));
    await newApproval(1);
    expect(await runApprovalReminders(new Date(), orgId)).toBe(0);
    await newApproval(4);
    await newApproval(6);
    expect(await runApprovalReminders(new Date(), orgId)).toBe(1); // a supervisora, com os dois
    const notes = await withTenant(orgId, (tx) => tx.select().from(notifications).where(and(eq(notifications.userId, u.sup), eq(notifications.type, "approval:reminder"))));
    expect(JSON.parse(notes[0].payload)).toMatchObject({ count: 2, oldestDays: 6 });
    expect(await runApprovalReminders(new Date(), orgId)).toBe(0); // já avisada hoje
  });
});
