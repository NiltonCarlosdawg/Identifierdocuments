/** Fluxos de aprovação (0057): modelo, ordem, papéis, recusa e fim. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import Elysia from "elysia";
import { and, eq } from "drizzle-orm";
import { db } from "../db";
import { withTenant } from "../db/withTenant";
import {
  auditLogs, categories, documents, identifiers, organizations, plans, roles, sectors, userRoles, users,
} from "../db/schema";
import { authMiddleware } from "../middleware/auth";
import { tenantMiddleware } from "../middleware/tenant";
import { authModule } from "../modules/auth.module";
import { workflowsModule } from "../modules/workflows.module";
import { hashPassword } from "../lib/password";
import { canDecideStep, nextStepPosition } from "../services/workflow.service";

const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const password = "testpass123";
let orgId = "", planId = "", documentId = "", templateId = "";
const ids: Record<string, string> = {};
const tokens: Record<string, string> = {};

const app = new (Elysia as any)().use(authMiddleware).use(tenantMiddleware).use(authModule).use(workflowsModule);

async function call(path: string, opts: { method?: string; token?: string; json?: unknown } = {}) {
  const headers: Record<string, string> = {};
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  let body: BodyInit | undefined;
  if (opts.json !== undefined) { headers["content-type"] = "application/json"; body = JSON.stringify(opts.json); }
  const res = await app.handle(new Request(`http://localhost${path}`, { method: opts.method ?? "GET", headers, body }));
  return { status: res.status, json: await res.json().catch(() => null) };
}

beforeAll(async () => {
  const [plan] = await db.insert(plans).values({
    name: `Fluxo ${tag}`, price: 0, maxUsers: 5, monthlyOnlineIdentifiers: 100, offlineBudgetPerMachine: 10,
  }).returning();
  planId = plan.id;
  const [org] = await db.insert(organizations).values({ name: `Fluxo ${tag}`, slug: `wf-${tag}`, identifierPrefix: "WF", planId }).returning();
  orgId = org.id;
  const hash = await hashPassword(password);
  await withTenant(orgId, async (tx) => {
    const [sector] = await tx.insert(sectors).values({ tenantId: orgId, name: "Geral", code: "GER" }).returning();
    const role = async (name: string) => (await tx.insert(roles).values({ tenantId: orgId, name }).returning())[0];
    const adminRole = await role("ORG_ADMIN");
    const supRole = await role("SECTOR_SUPERVISOR");
    const past = new Date(Date.now() - 60_000);
    for (const key of ["admin", "sup", "member"]) {
      const [u] = await tx.insert(users).values({
        tenantId: orgId, sectorId: sector.id, email: `wf-${key}-${tag}@test.com`, passwordHash: hash,
        fullName: `Pessoa ${key}`, tokensValidAfter: past,
      }).returning();
      ids[key] = u.id;
      if (key === "admin") await tx.insert(userRoles).values({ userId: u.id, roleId: adminRole.id });
      if (key === "sup") await tx.insert(userRoles).values({ userId: u.id, roleId: supRole.id });
    }
    const [cat] = await tx.insert(categories).values({
      id: `wf-cat-${tag}`, name: `Fluxo ${tag}`, group: "geral", prefix: `WF${tag.slice(-5).toUpperCase()}`,
    }).returning();
    const [ident] = await tx.insert(identifiers).values({
      tenantId: orgId, sectorId: sector.id, categoryId: cat.id, identifier: `WF-GER-2026-1208-001`,
      sequence: 1, status: "attached", createdBy: ids.member,
    }).returning();
    const [doc] = await tx.insert(documents).values({ tenantId: orgId, identifierId: ident.id, kind: "primary", uploadedBy: ids.member }).returning();
    documentId = doc.id;
  });
  for (const key of ["admin", "sup", "member"]) {
    tokens[key] = (await call("/auth/login", { method: "POST", json: { email: `wf-${key}-${tag}@test.com`, password } })).json.data.token;
  }
}, 30_000);

afterAll(async () => {
  await db.update(plans).set({ active: false }).where(eq(plans.id, planId));
});

describe("regras puras", () => {
  test("quem decide: admin, papel indicado ou pessoa indicada", () => {
    expect(canDecideStep(["ORG_ADMIN"], "x", { approverRole: "SECTOR_SUPERVISOR", approverUserId: null })).toBe(true);
    expect(canDecideStep(["SECTOR_SUPERVISOR"], "x", { approverRole: "SECTOR_SUPERVISOR", approverUserId: null })).toBe(true);
    expect(canDecideStep([], "x", { approverRole: "SECTOR_SUPERVISOR", approverUserId: null })).toBe(false);
    expect(canDecideStep([], "x", { approverRole: "ORG_ADMIN", approverUserId: "x" })).toBe(true);
    expect(canDecideStep([], "y", { approverRole: "ORG_ADMIN", approverUserId: "x" })).toBe(false);
  });

  test("a etapa seguinte é a primeira posição depois da decidida", () => {
    expect(nextStepPosition([{ position: 1 }, { position: 2 }, { position: 3 }], 1)).toBe(2);
    expect(nextStepPosition([{ position: 1 }, { position: 3 }], 2)).toBe(3);
    expect(nextStepPosition([{ position: 1 }], 1)).toBeNull();
  });
});

describe("fluxo no documento", () => {
  test("só um administrador cria o modelo; cada etapa precisa de responsável", async () => {
    const denied = await call("/workflows/templates", { method: "POST", token: tokens.member, json: { name: "X", steps: [{ name: "A", approverRole: "ORG_ADMIN" }] } });
    expect(denied.status).toBe(403);

    const bad = await call("/workflows/templates", { method: "POST", token: tokens.admin, json: { name: "X", steps: [{ name: "A" }] } });
    expect(bad.status).toBe(400);

    const ok = await call("/workflows/templates", {
      method: "POST", token: tokens.admin,
      json: { name: "Contratos", steps: [
        { name: "Gestão", approverRole: "ORG_ADMIN", dueDays: 2 },
        { name: "Sector", approverRole: "SECTOR_SUPERVISOR" },
      ] },
    });
    expect(ok.status).toBe(200);
    expect(ok.json.data.steps).toHaveLength(2);
    templateId = ok.json.data.template.id;
  });

  test("um documento não tem dois fluxos a decorrer", async () => {
    const first = await call(`/workflows/documents/${documentId}`, { method: "POST", token: tokens.member, json: { templateId } });
    expect(first.status).toBe(200);
    expect(first.json.data.currentPosition).toBe(1);
    const second = await call(`/workflows/documents/${documentId}`, { method: "POST", token: tokens.member, json: { templateId } });
    expect(second.status).toBe(409);
  });

  test("a etapa é decidida pela pessoa certa, por ordem", async () => {
    const pendingForSup = await call("/workflows/pending", { token: tokens.sup });
    expect(pendingForSup.json.data).toHaveLength(0); // ainda é a vez da gestão

    const instance = (await call(`/workflows/documents/${documentId}`, { token: tokens.admin })).json.data[0];
    const wrong = await call(`/workflows/${instance.id}/decide`, { method: "POST", token: tokens.sup, json: { decision: "approved" } });
    expect(wrong.status).toBe(403);

    const step1 = await call(`/workflows/${instance.id}/decide`, { method: "POST", token: tokens.admin, json: { decision: "approved", notes: "De acordo" } });
    expect(step1.status).toBe(200);
    expect(step1.json.data).toMatchObject({ status: "running", nextStep: "Sector" });

    const nowPending = await call("/workflows/pending", { token: tokens.sup });
    expect(nowPending.json.data.map((p: any) => p.id)).toContain(instance.id);

    const step2 = await call(`/workflows/${instance.id}/decide`, { method: "POST", token: tokens.sup, json: { decision: "approved" } });
    expect(step2.json.data.status).toBe("approved");

    const again = await call(`/workflows/${instance.id}/decide`, { method: "POST", token: tokens.sup, json: { decision: "approved" } });
    expect(again.status).toBe(400);

    const history = (await call(`/workflows/documents/${documentId}`, { token: tokens.admin })).json.data[0];
    expect(history.status).toBe("approved");
    expect(history.decisions).toHaveLength(2);
    const audit = await withTenant(orgId, (tx) => tx.select().from(auditLogs)
      .where(and(eq(auditLogs.tenantId, orgId), eq(auditLogs.action, "WORKFLOW_APPROVED"))));
    expect(audit).toHaveLength(1);
  });

  test("recusar exige motivo e fecha o fluxo", async () => {
    const started = await call(`/workflows/documents/${documentId}`, { method: "POST", token: tokens.member, json: { templateId } });
    expect(started.status).toBe(200);
    const instanceId = started.json.data.id;

    const noReason = await call(`/workflows/${instanceId}/decide`, { method: "POST", token: tokens.admin, json: { decision: "rejected" } });
    expect(noReason.status).toBe(400);
    expect(noReason.json.error.code).toBe("REASON_REQUIRED");

    const rejected = await call(`/workflows/${instanceId}/decide`, { method: "POST", token: tokens.admin, json: { decision: "rejected", notes: "Falta a garantia" } });
    expect(rejected.json.data.status).toBe("rejected");
    const [row] = await withTenant(orgId, (tx) => tx.select().from(documents).where(eq(documents.id, documentId)));
    expect(row).toBeTruthy(); // o documento não desaparece com a recusa
  });
});
