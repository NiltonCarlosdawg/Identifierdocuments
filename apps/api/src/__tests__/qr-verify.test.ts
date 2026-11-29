/** QR de autenticidade, semana 3: verificação pública, revogar, substituir, ficheiros e revogados. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import { db } from "../db";
import { withTenant } from "../db/withTenant";
import {
  auditLogs, documentVersions, documents, emailLogs, identifierQrIssues, identifiers, organizations, plans,
  qrVerificationCounts, roles, sectors, signingKeys, userRoles, users,
} from "../db/schema";
import type { AuthPayload } from "../middleware/auth";
import { getOrIssueQr, QrError, revokeIdentifier, supersedeIdentifier } from "../services/qr-issue.service";
import { issueQr, resetSigningKeyCache, signingKeyFromPem } from "../services/qr.service";
import { backfillVersionHashes, resetTrustCache, revocationList, verifyPublic } from "../services/qr-verify.service";
import { publicModule } from "../modules/public.module";

const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const dir = mkdtempSync(join(tmpdir(), "docid-qrverify-"));
const keyFile = join(dir, "qr-signing.pem");
const rnd = () => Math.floor(Math.random() * 9000 + 1000);
const ID = { doc: `QV-FAT-2026-1129-${rnd()}`, empty: `QV-REC-2026-1130-${rnd()}`, newer: `QV-FAT-2026-1201-${rnd()}`, rev: `QV-NOT-2026-1202-${rnd()}` };
const FILE_V1 = "conteúdo do PDF versão 1", FILE_V2 = "conteúdo do PDF versão 2";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
let orgId = "", userId = "", sectorId = "", kid = "";
let auth: AuthPayload;
const qr: Record<string, string> = {};

const post = (body: unknown) => publicModule.handle(new Request("http://localhost/public/verify", {
  method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": `10.0.${Math.floor(Math.random() * 250)}.1` }, body: JSON.stringify(body),
}));

beforeAll(async () => {
  writeFileSync(keyFile, generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" }) as string);
  process.env.QR_SIGNING_KEY_FILE = keyFile;
  delete process.env.QR_SIGNING_KEY_PASSPHRASE;
  resetSigningKeyCache(); resetTrustCache();

  const [plan] = await db.select().from(plans).where(eq(plans.isFree, true)).limit(1);
  const [org] = await db.insert(organizations).values({ name: `Universidade QV ${tag}`, slug: `qv-${tag}`, identifierPrefix: "QV", planId: plan.id }).returning();
  orgId = org.id;
  await withTenant(orgId, async (tx) => {
    const [sec] = await tx.insert(sectors).values({ tenantId: orgId, name: "Secretaria Académica", code: "SAC" }).returning();
    sectorId = sec.id;
    const [u] = await tx.insert(users).values({ tenantId: orgId, sectorId, email: `qv-${tag}@test.com`, passwordHash: "x", fullName: "Admin QV" }).returning();
    userId = u.id;
    const [role] = await tx.insert(roles).values({ name: "ORG_ADMIN", tenantId: orgId }).returning();
    await tx.insert(userRoles).values({ userId, roleId: role.id });
    const rows = await tx.insert(identifiers).values(Object.values(ID).map((identifier, i) => ({
      tenantId: orgId, sectorId, categoryId: identifier.split("-")[1], identifier, sequence: i + 1, status: "active" as const, createdBy: userId,
    }))).returning();
    const docRow = rows.find((r) => r.identifier === ID.doc)!;
    const [doc] = await tx.insert(documents).values({ tenantId: orgId, identifierId: docRow.id, kind: "primary", uploadedBy: userId }).returning();
    await tx.insert(documentVersions).values([
      { tenantId: orgId, documentId: doc.id, version: 1, filename: "a.pdf", mimeType: "application/pdf", filePath: join(dir, "v1.pdf"), fileSize: 10, isCurrent: false, uploadedBy: userId, sha256: sha(FILE_V1) },
      { tenantId: orgId, documentId: doc.id, version: 2, filename: "a.pdf", mimeType: "application/pdf", filePath: join(dir, "v2.pdf"), fileSize: 10, isCurrent: true, uploadedBy: userId },
    ]);
  });
  writeFileSync(join(dir, "v2.pdf"), FILE_V2); // a v2 não tem SHA-256: o backfill calcula-o
  auth = { userId, tenantId: orgId, sectorId, roles: ["ORG_ADMIN"] };
  for (const [k, id] of Object.entries(ID)) qr[k] = (await withTenant(orgId, (tx) => getOrIssueQr(tx, auth, id))).url;
  kid = (await db.select({ kid: identifierQrIssues.kid }).from(identifierQrIssues).where(eq(identifierQrIssues.tenantId, orgId)).limit(1))[0].kid;
});

afterAll(async () => {
  await withTenant(orgId, async (tx) => {
    for (const t of [qrVerificationCounts, identifierQrIssues, emailLogs, auditLogs]) await tx.delete(t).where(eq((t as any).tenantId, orgId));
    await tx.delete(documentVersions).where(eq(documentVersions.tenantId, orgId));
    await tx.delete(documents).where(eq(documents.tenantId, orgId));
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
  resetSigningKeyCache(); resetTrustCache();
});

describe("verificação pública", () => {
  test("documento válido: organização, tipo, data e versão actual, e nada de dados internos", async () => {
    const res = await post({ qr: qr.doc });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const { data } = await res.json();
    expect(data).toMatchObject({
      status: "valid", identifier: ID.doc, organization: `Universidade QV ${tag}`, category: "Factura",
      issueDate: "2026-11-29", version: { number: 2 },
    });
    const text = JSON.stringify(data);
    for (const leak of ["a.pdf", "Admin QV", "Secretaria", sectorId, userId, orgId, "filePath"]) expect(text).not.toContain(leak);
  });

  test("identificador ainda sem documento", async () => {
    expect((await verifyPublic({ qr: qr.empty })).status).toBe("no_document");
  });

  test("comparar um ficheiro: a v1 é reconhecida pelo SHA-256; outro ficheiro não", async () => {
    const r1 = await verifyPublic({ qr: qr.doc, fileSha256: sha(FILE_V1) });
    expect(r1.file).toMatchObject({ match: true, version: 1 });
    const r2 = await verifyPublic({ qr: qr.doc, fileSha256: sha("um PDF alterado") });
    expect(r2.file).toEqual({ match: false });
  });

  test("o backfill calcula o SHA-256 dos ficheiros antigos e a v2 passa a ser reconhecida", async () => {
    expect((await verifyPublic({ qr: qr.doc, fileSha256: sha(FILE_V2) })).file).toEqual({ match: false });
    expect(await backfillVersionHashes()).toBeGreaterThanOrEqual(1);
    expect((await verifyPublic({ qr: qr.doc, fileSha256: sha(FILE_V2) })).file).toMatchObject({ match: true, version: 2 });
  });

  test("nunca aceita só o identificador, nem um QR alterado", async () => {
    expect((await verifyPublic({ qr: ID.doc })).status).toBe("invalid");
    const payload = qr.doc.split("#")[1];
    const tampered = payload.slice(0, 40) + (payload[40] === "A" ? "B" : "A") + payload.slice(41);
    expect(await verifyPublic({ qr: tampered })).toEqual({ status: "invalid", checkedAt: expect.any(String) });
  });

  test("assinatura válida mas fora do registo (chave roubada): inválido", async () => {
    const key = signingKeyFromPem(require("node:fs").readFileSync(keyFile, "utf8"));
    const forged = issueQr({ identifier: ID.doc, orgId, orgName: "Falsa", category: "FAT", issueDate: "2026-11-29", issuedAt: new Date() }, key);
    expect((await verifyPublic({ qr: forged.payload })).status).toBe("invalid");
  });

  test("substituído: indica o documento novo; tirar a indicação volta a válido", async () => {
    await withTenant(orgId, (tx) => supersedeIdentifier(tx, auth, ID.doc, ID.newer));
    expect(await verifyPublic({ qr: qr.doc })).toMatchObject({ status: "superseded", supersededBy: ID.newer });
    await expect(withTenant(orgId, (tx) => supersedeIdentifier(tx, auth, ID.doc, ID.doc))).rejects.toBeInstanceOf(QrError);
    await withTenant(orgId, (tx) => supersedeIdentifier(tx, auth, ID.doc, null));
    expect((await verifyPublic({ qr: qr.doc })).status).toBe("valid");
  });

  test("revogado: data, motivo só se for público, aviso aos administradores e lista de revogados", async () => {
    await withTenant(orgId, (tx) => revokeIdentifier(tx, auth, ID.rev, { reason: "Emitido por engano", reasonPublic: true }));
    expect(await verifyPublic({ qr: qr.rev })).toMatchObject({ status: "revoked", revokedReason: "Emitido por engano", revokedAt: expect.any(String) });
    await expect(withTenant(orgId, (tx) => revokeIdentifier(tx, auth, ID.rev, { reason: "de novo" }))).rejects.toMatchObject({ code: "ALREADY_REVOKED" });

    const list = await revocationList();
    expect(list.revoked).toContain(sha(ID.rev));
    expect(JSON.stringify(list)).not.toContain(ID.rev); // só o SHA-256, nunca o identificador
  });

  test("revogado com motivo privado: o motivo não aparece", async () => {
    await withTenant(orgId, (tx) => revokeIdentifier(tx, auth, ID.empty, { reason: "Assunto interno" }));
    const r = await verifyPublic({ qr: qr.empty });
    expect(r.status).toBe("revoked");
    expect(JSON.stringify(r)).not.toContain("Assunto interno");
  });

  test("cada verificação conta para o documento, por dia e sem IP", async () => {
    const rows = await withTenant(orgId, (tx) => tx.select().from(qrVerificationCounts).where(eq(qrVerificationCounts.tenantId, orgId)));
    expect(rows.reduce((s, r) => s + r.count, 0)).toBeGreaterThan(5);
    expect(Object.keys(rows[0])).not.toContain("ip");
  });

  test("GET /public/revocations devolve a lista com cache", async () => {
    // O limite de 30 verificações por minuto e por IP usa o checkRateLimit, desligado nos testes
    // (NODE_ENV=test); o mecanismo está testado em session-hardening.test.ts.
    const res = await publicModule.handle(new Request("http://localhost/public/revocations"));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("max-age");
    const { data } = await res.json();
    expect(data.revoked).toContain(sha(ID.rev));
  });
});

afterAll(async () => { await db.execute(sql`SELECT 1`); });
