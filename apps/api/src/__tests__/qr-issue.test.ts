/** QR de autenticidade, semana 2: emitir, devolver o mesmo, reemitir, e os casos recusados. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import { db } from "../db";
import { withTenant } from "../db/withTenant";
import {
  auditLogs, identifierQrIssues, identifiers, organizations, plans, roles, sectors, signingKeys, userRoles, users,
} from "../db/schema";
import type { AuthPayload } from "../middleware/auth";
import { getOrIssueQr, issueDateOf, QrError } from "../services/qr-issue.service";
import { checkQr, loadTrustList, orgShortId, resetSigningKeyCache } from "../services/qr.service";

const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const dir = mkdtempSync(join(tmpdir(), "docid-qrissue-"));
const keyFile = join(dir, "qr-signing.pem");
let orgId = "", userId = "", sectorId = "", kid = "";
let auth: AuthPayload;
const IDENT = `QI-FAT-2026-1129-${Math.floor(Math.random() * 900 + 100)}`;
const IDENT_CANCELLED = `QI-REC-2026-1130-${Math.floor(Math.random() * 900 + 100)}`;

const issue = (identifier: string, reissue = false) => withTenant(orgId, (tx) => getOrIssueQr(tx, auth, identifier, { reissue, ip: "127.0.0.1" }));

beforeAll(async () => {
  writeFileSync(keyFile, generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" }) as string);
  process.env.QR_SIGNING_KEY_FILE = keyFile;
  delete process.env.QR_SIGNING_KEY_PASSPHRASE;
  resetSigningKeyCache();

  const [plan] = await db.select().from(plans).where(eq(plans.isFree, true)).limit(1);
  const [org] = await db.insert(organizations).values({ name: `Escola QR ${tag}`, slug: `qi-${tag}`, identifierPrefix: "QI", planId: plan.id }).returning();
  orgId = org.id;
  await withTenant(orgId, async (tx) => {
    const [sec] = await tx.insert(sectors).values({ tenantId: orgId, name: "Secretaria", code: "SEC" }).returning();
    sectorId = sec.id;
    const [u] = await tx.insert(users).values({ tenantId: orgId, sectorId, email: `qi-${tag}@test.com`, passwordHash: "x", fullName: "Admin QR" }).returning();
    userId = u.id;
    const [role] = await tx.insert(roles).values({ name: "ORG_ADMIN", tenantId: orgId }).returning();
    await tx.insert(userRoles).values({ userId, roleId: role.id });
    await tx.insert(identifiers).values([
      { tenantId: orgId, sectorId, categoryId: "FAT", identifier: IDENT, sequence: 1, status: "active", createdBy: userId },
      { tenantId: orgId, sectorId, categoryId: "REC", identifier: IDENT_CANCELLED, sequence: 1, status: "cancelled", createdBy: userId },
    ]);
  });
  auth = { userId, tenantId: orgId, sectorId, roles: ["ORG_ADMIN"] };
});

afterAll(async () => {
  await withTenant(orgId, async (tx) => {
    await tx.delete(identifierQrIssues).where(eq(identifierQrIssues.tenantId, orgId));
    await tx.delete(auditLogs).where(eq(auditLogs.tenantId, orgId));
    await tx.delete(identifiers).where(eq(identifiers.tenantId, orgId));
    await tx.delete(userRoles).where(eq(userRoles.userId, userId));
    await tx.delete(roles).where(eq(roles.tenantId, orgId));
    await tx.delete(users).where(eq(users.tenantId, orgId));
    await tx.delete(sectors).where(eq(sectors.tenantId, orgId));
  });
  await db.delete(organizations).where(eq(organizations.id, orgId));
  if (kid) await db.delete(signingKeys).where(eq(signingKeys.kid, kid));
  rmSync(dir, { recursive: true, force: true });
  delete process.env.QR_SIGNING_KEY_FILE;
  resetSigningKeyCache();
});

describe("issueDateOf", () => {
  test("lê a data do próprio identificador; sem ela, usa a data de criação em Luanda", () => {
    expect(issueDateOf("VL-FAT-2026-1129-007", new Date())).toBe("2026-11-29");
    expect(issueDateOf("VL-FAT-2026-1329-007", new Date("2026-03-04T23:30:00Z"))).toBe("2026-03-05"); // mês 13: inválido
  });
});

describe("getOrIssueQr", () => {
  test("emite o QR na primeira vez, regista-o e o QR verifica com a chave publicada", async () => {
    const qr = await issue(IDENT);
    kid = qr.kid;
    expect(qr.reissued).toBe(false);
    expect(decodeURIComponent(new URL(qr.url).hash.slice(1))).toBe(qr.payload);

    const r = checkQr(qr.payload, await loadTrustList());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.claims).toMatchObject({
      identifier: IDENT, orgShortId: orgShortId(orgId), orgName: `Escola QR ${tag}`, category: "FAT", issueDate: "2026-11-29",
    });
    const rows = await withTenant(orgId, (tx) => tx.select().from(identifierQrIssues).where(eq(identifierQrIssues.tenantId, orgId)));
    expect(rows).toHaveLength(1);
    expect(rows[0].sigSha256).toBe(r.sigSha256);
  });

  test("um segundo pedido devolve o mesmo QR (o que pode já estar impresso)", async () => {
    const first = await issue(IDENT);
    const second = await issue(IDENT);
    expect(second.payload).toBe(first.payload);
    expect(second.reissued).toBe(false);
  });

  test("reemitir cria outro QR e mantém o anterior registado (continua válido)", async () => {
    const before = await issue(IDENT);
    const again = await issue(IDENT, true);
    expect(again.reissued).toBe(true);
    expect(again.payload).not.toBe(before.payload);
    expect((await issue(IDENT)).payload).toBe(again.payload); // passa a ser o actual
    const rows = await withTenant(orgId, (tx) => tx.select().from(identifierQrIssues).where(eq(identifierQrIssues.tenantId, orgId)));
    expect(rows).toHaveLength(2);
    expect(rows.filter((r) => r.replacedAt === null)).toHaveLength(1);
    const audit = await withTenant(orgId, (tx) => tx.select({ action: auditLogs.action }).from(auditLogs)
      .where(eq(auditLogs.tenantId, orgId)));
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(["QR_ISSUED", "QR_REISSUED"]));
  });

  test("identificador cancelado, de outra organização ou inexistente: recusado", async () => {
    await expect(issue(IDENT_CANCELLED)).rejects.toMatchObject({ code: "IDENTIFIER_CANCELLED", status: 409 });
    await expect(issue("QI-FAT-2026-1129-999999")).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });
    // Outra organização não vê o identificador (RLS + tenant no pedido).
    const [plan] = await db.select().from(plans).where(eq(plans.isFree, true)).limit(1);
    const [other] = await db.insert(organizations).values({ name: `Outra ${tag}`, slug: `qo-${tag}`, identifierPrefix: "QO", planId: plan.id }).returning();
    try {
      await expect(withTenant(other.id, (tx) => getOrIssueQr(tx, { ...auth, tenantId: other.id }, IDENT)))
        .rejects.toMatchObject({ code: "NOT_FOUND" });
    } finally {
      await db.delete(organizations).where(eq(organizations.id, other.id));
    }
  });

  test("sem chave de assinatura, o QR está desligado (503) e nada é registado", async () => {
    process.env.QR_SIGNING_KEY_FILE = join(dir, "nao-existe.pem");
    resetSigningKeyCache();
    try {
      await expect(issue(IDENT)).rejects.toBeInstanceOf(QrError);
      await expect(issue(IDENT)).rejects.toMatchObject({ code: "QR_DISABLED", status: 503 });
    } finally {
      process.env.QR_SIGNING_KEY_FILE = keyFile;
      resetSigningKeyCache();
    }
  });

  test("o registo de QR é isolado por organização (RLS)", async () => {
    const seen = await db.execute(sql`SELECT count(*)::int AS n FROM identifier_qr_issues WHERE tenant_id = ${orgId}`);
    // Superutilizador nos testes ignora o RLS; a política existe e é forçada:
    const pol = await db.execute(sql`SELECT relforcerowsecurity AS f FROM pg_class WHERE relname = 'identifier_qr_issues'`);
    expect((pol as any)[0].f).toBe(true);
    expect((seen as any)[0].n).toBeGreaterThan(0);
  });
});
