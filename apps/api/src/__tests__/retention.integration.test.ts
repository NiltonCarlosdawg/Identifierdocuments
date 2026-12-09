/** Retenção e legal hold (0054): políticas, revisões, bloqueios e eliminação. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Elysia from "elysia";
import { and, eq } from "drizzle-orm";
import { db } from "../db";
import { withTenant } from "../db/withTenant";
import {
  auditLogs, categories, documentVersions, documents, identifiers, legalHolds, organizations, plans,
  retentionReviews, roles, sectors, userRoles, users,
} from "../db/schema";
import { authMiddleware } from "../middleware/auth";
import { tenantMiddleware } from "../middleware/tenant";
import { authModule } from "../modules/auth.module";
import { retentionModule } from "../modules/retention.module";
import { hashPassword } from "../lib/password";
import { addMonths, policyForCategory, retentionDueAt, runRetentionReviews } from "../services/retention.service";

const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const password = "testpass123";
const emails = { admin: `rt-a-${tag}@test.com`, member: `rt-m-${tag}@test.com` };
let orgId = "", planId = "", categoryId = "", identifierId = "", documentId = "", versionId = "", workDir = "";
const tokens: Record<string, string> = {};
const ids: Record<string, string> = {};

const app = new (Elysia as any)().use(authMiddleware).use(tenantMiddleware).use(authModule).use(retentionModule);

async function call(path: string, opts: { method?: string; token?: string; json?: unknown } = {}) {
  const headers: Record<string, string> = {};
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  let body: BodyInit | undefined;
  if (opts.json !== undefined) { headers["content-type"] = "application/json"; body = JSON.stringify(opts.json); }
  const res = await app.handle(new Request(`http://localhost${path}`, { method: opts.method ?? "GET", headers, body }));
  return { status: res.status, json: await res.json().catch(() => null) };
}
const login = async (email: string) => (await call("/auth/login", { method: "POST", json: { email, password } })).json.data.token as string;

const monthsAgo = (months: number) => addMonths(new Date(), -months);

beforeAll(async () => {
  workDir = await mkdtemp(join(tmpdir(), "docid-retention-"));
  const [plan] = await db.insert(plans).values({
    name: `Retenção ${tag}`, price: 0, maxUsers: 5, monthlyOnlineIdentifiers: 100, offlineBudgetPerMachine: 10,
  }).returning();
  planId = plan.id;
  const [org] = await db.insert(organizations).values({ name: `Retenção ${tag}`, slug: `rt-${tag}`, identifierPrefix: "RT", planId }).returning();
  orgId = org.id;
  const hash = await hashPassword(password);
  await withTenant(orgId, async (tx) => {
    const [sector] = await tx.insert(sectors).values({ tenantId: orgId, name: "Administração", code: "ADM" }).returning();
    const past = new Date(Date.now() - 60_000);
    const [admin] = await tx.insert(users).values({
      tenantId: orgId, sectorId: sector.id, email: emails.admin, passwordHash: hash, fullName: "Admin Retenção", tokensValidAfter: past,
    }).returning();
    ids.admin = admin.id;
    // O papel de sistema só existe depois do seed; o teste não depende disso.
    const [role] = await tx.insert(roles).values({ tenantId: orgId, name: "ORG_ADMIN" }).returning();
    await tx.insert(userRoles).values({ userId: admin.id, roleId: role.id });
    const [member] = await tx.insert(users).values({
      tenantId: orgId, sectorId: sector.id, email: emails.member, passwordHash: hash, fullName: "Membro Retenção", tokensValidAfter: past,
    }).returning();
    ids.member = member.id;
    const [cat] = await tx.insert(categories).values({
      id: `rt-cat-${tag}`, name: `Banco ${tag}`, group: "comercial", prefix: `RT${tag.slice(-5).toUpperCase()}`,
    }).returning();
    categoryId = cat.id;
    const [ident] = await tx.insert(identifiers).values({
      tenantId: orgId, sectorId: sector.id, categoryId: cat.id, identifier: `RT-BANCO-2024-0101-001`, sequence: 1,
      status: "attached", createdBy: ids.admin,
    }).returning();
    identifierId = ident.id;
    const [doc] = await tx.insert(documents).values({
      tenantId: orgId, identifierId: ident.id, kind: "primary", uploadedBy: ids.admin, createdAt: monthsAgo(24),
    }).returning();
    documentId = doc.id;
    const filePath = join(workDir, "antigo.pdf");
    await writeFile(filePath, "conteudo");
    const [version] = await tx.insert(documentVersions).values({
      tenantId: orgId, documentId: doc.id, version: 1, filename: "antigo.pdf", mimeType: "application/pdf",
      filePath, fileSize: 8, isCurrent: true, uploadedBy: ids.admin,
    }).returning();
    versionId = version.id;
  });
  tokens.admin = await login(emails.admin);
  tokens.member = await login(emails.member);
}, 30_000);

afterAll(async () => {
  await withTenant(orgId, (tx) => tx.delete(retentionReviews).where(eq(retentionReviews.tenantId, orgId)));
  await withTenant(orgId, (tx) => tx.delete(legalHolds).where(eq(legalHolds.tenantId, orgId)));
  await db.update(plans).set({ active: false }).where(eq(plans.id, planId));
});

describe("cálculo dos prazos", () => {
  test("somar meses não escorrega de mês", () => {
    expect(addMonths(new Date("2026-01-31T12:00:00Z"), 1).toISOString()).toBe("2026-02-28T12:00:00.000Z");
    expect(addMonths(new Date("2024-01-31T12:00:00Z"), 1).toISOString()).toBe("2024-02-29T12:00:00.000Z");
    expect(addMonths(new Date("2026-12-15T00:00:00Z"), 3).toISOString()).toBe("2027-03-15T00:00:00.000Z");
    expect(retentionDueAt(new Date("2020-06-01T00:00:00Z"), 60).toISOString()).toBe("2025-06-01T00:00:00.000Z");
  });

  test("a política da categoria manda sobre a da organização", () => {
    const org = { categoryId: null }, cat = { categoryId: "x" };
    expect(policyForCategory([org], "x")).toBe(org);
    expect(policyForCategory([org, cat], "x")).toBe(cat);
    expect(policyForCategory([cat], "y")).toBeNull();
  });
});

describe("políticas", () => {
  test("só o administrador cria; a segunda política do mesmo âmbito é recusada", async () => {
    const denied = await call("/retention/policies", {
      method: "POST", token: tokens.member, json: { name: "Tudo", retentionMonths: 60 },
    });
    expect(denied.status).toBe(403);

    const ok = await call("/retention/policies", {
      method: "POST", token: tokens.admin, json: { name: "Banca 1 ano", categoryId, retentionMonths: 12 },
    });
    expect(ok.status).toBe(200);
    expect(ok.json.data.retentionMonths).toBe(12);

    const dup = await call("/retention/policies", {
      method: "POST", token: tokens.admin, json: { name: "Outra", categoryId, retentionMonths: 24 },
    });
    expect(dup.status).toBe(409);
    expect(dup.json.error.code).toBe("POLICY_EXISTS");
  });

  test("a política pode ser desactivada", async () => {
    const list = await call("/retention/policies", { token: tokens.admin });
    const policy = list.json.data.find((p: any) => p.categoryId === categoryId);
    const r = await call(`/retention/policies/${policy.id}`, { method: "PATCH", token: tokens.admin, json: { active: false } });
    expect(r.status).toBe(200);
    expect(r.json.data.active).toBe(false);
    const on = await call(`/retention/policies/${policy.id}`, { method: "PATCH", token: tokens.admin, json: { active: true } });
    expect(on.json.data.active).toBe(true);
  });
});

describe("revisões e legal hold", () => {
  test("sem bloqueio, o job cria uma revisão para o documento fora do prazo", async () => {
    expect(await runRetentionReviews(new Date(), orgId)).toBe(1);
    const reviews = await call("/retention/reviews", { token: tokens.admin });
    expect(reviews.json.data).toHaveLength(1);
    expect(reviews.json.data[0]).toMatchObject({ documentId, status: "pending", identifier: "RT-BANCO-2024-0101-001" });

    // Correr outra vez no mesmo dia não duplica a revisão.
    expect(await runRetentionReviews(new Date(), orgId)).toBe(0);
  });

  test("um documento sob legal hold não entra em revisão", async () => {
    await withTenant(orgId, (tx) => tx.delete(retentionReviews).where(eq(retentionReviews.tenantId, orgId)));
    const hold = await call("/retention/holds", {
      method: "POST", token: tokens.admin, json: { identifierId, reason: "Processo judicial 12/2026", caseReference: "12/2026" },
    });
    expect(hold.status).toBe(200);
    expect(await runRetentionReviews(new Date(), orgId)).toBe(0);

    const release = await call(`/retention/holds/${hold.json.data.id}/release`, { method: "POST", token: tokens.admin });
    expect(release.status).toBe(200);
    expect(await runRetentionReviews(new Date(), orgId)).toBe(1);
  });

  test("bloquear o documento em si também conta", async () => {
    const hold = await call("/retention/holds", {
      method: "POST", token: tokens.admin, json: { documentId, reason: "Auditoria externa" },
    });
    expect(hold.status).toBe(200);
    const info = await call(`/documents/${documentId}/retention`, { token: tokens.admin });
    expect(info.status).toBe(200);
    expect(info.json.data.holds.map((h: any) => h.documentId)).toContain(documentId);

    const [review] = await withTenant(orgId, (tx) => tx.select().from(retentionReviews).where(eq(retentionReviews.tenantId, orgId)));
    const blocked = await call(`/retention/reviews/${review.id}/decide`, {
      method: "POST", token: tokens.admin, json: { decision: "delete" },
    });
    expect(blocked.status).toBe(409);
    expect(blocked.json.error.code).toBe("LEGAL_HOLD");

    await call(`/retention/holds/${hold.json.data.id}/release`, { method: "POST", token: tokens.admin });
  });

  test("manter adia a próxima revisão; o job volta a pedir decisão depois do prazo", async () => {
    const [review] = await withTenant(orgId, (tx) => tx.select().from(retentionReviews).where(eq(retentionReviews.tenantId, orgId)));
    const denied = await call(`/retention/reviews/${review.id}/decide`, {
      method: "POST", token: tokens.member, json: { decision: "keep" },
    });
    expect(denied.status).toBe(403);

    const keep = await call(`/retention/reviews/${review.id}/decide`, {
      method: "POST", token: tokens.admin, json: { decision: "keep", extendMonths: 6, notes: "Cliente activo" },
    });
    expect(keep.status).toBe(200);
    expect(keep.json.data.status).toBe("kept");

    const later = addMonths(new Date(), 3);
    expect(await runRetentionReviews(later, orgId)).toBe(0); // ainda dentro do novo prazo
    const after = addMonths(new Date(), 7);
    expect(await runRetentionReviews(after, orgId)).toBe(1);
  });

  test("eliminar apaga o documento, a versão e o ficheiro, e fica na auditoria", async () => {
    const [review] = await withTenant(orgId, (tx) => tx.select().from(retentionReviews)
      .where(and(eq(retentionReviews.tenantId, orgId), eq(retentionReviews.status, "pending"))));
    const r = await call(`/retention/reviews/${review.id}/decide`, {
      method: "POST", token: tokens.admin, json: { decision: "delete", notes: "Prazo cumprido" },
    });
    expect(r.status).toBe(200);
    expect(r.json.data.documentDeleted).toBe(true);

    expect(await withTenant(orgId, (tx) => tx.select().from(documents).where(eq(documents.id, documentId)))).toHaveLength(0);
    expect(await withTenant(orgId, (tx) => tx.select().from(documentVersions).where(eq(documentVersions.id, versionId)))).toHaveLength(0);
    expect(await readdir(workDir)).toHaveLength(0);

    const audit = await withTenant(orgId, (tx) => tx.select().from(auditLogs).where(and(
      eq(auditLogs.tenantId, orgId), eq(auditLogs.action, "RETENTION_DOCUMENT_DELETED"), eq(auditLogs.resourceId, documentId),
    )));
    expect(audit).toHaveLength(1);

    const [final] = await withTenant(orgId, (tx) => tx.select().from(retentionReviews).where(eq(retentionReviews.id, review.id)));
    expect(final.status).toBe("deleted");
    expect(final.documentId).toBeNull();
    expect(final.documentRef).toBe("RT-BANCO-2024-0101-001");
  });
});
