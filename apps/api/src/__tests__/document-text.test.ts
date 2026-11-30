/** Texto dos documentos e OCR no desktop (migração 0040): reservar, guardar, pesquisar, backfill. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq } from "drizzle-orm";
import { db } from "../db";
import { withTenant } from "../db/withTenant";
import { auditLogs, documentVersions, documents, identifiers, organizations, plans, roles, sectors, userRoles, users } from "../db/schema";
import type { AuthPayload } from "../middleware/auth";
import { listDocumentsForApi } from "../services/attachment.service";
import {
  backfillVersionText, claimOcrBatch, hasMeaningfulText, saveOcrText, searchWords, textColumns,
} from "../services/document-text.service";

const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const dir = mkdtempSync(join(tmpdir(), "docid-text-"));
const rnd = () => Math.floor(Math.random() * 9000 + 1000);
const ID = {
  scan: `OC-FAT-2026-1130-${rnd()}`, secret: `OC-CTR-2026-1130-${rnd()}`, text: `OC-PROP-2026-1130-${rnd()}`, old: `OC-REC-2026-1130-${rnd()}`,
};
let orgId = "";
const ids: Record<string, string> = {};
const ver: Record<string, string> = {};
let admin: AuthPayload, member: AuthPayload, other: AuthPayload;

beforeAll(async () => {
  const [plan] = await db.select().from(plans).where(eq(plans.isFree, true)).limit(1);
  const [org] = await db.insert(organizations).values({ name: `OCR ${tag}`, slug: `oc-${tag}`, identifierPrefix: "OC", planId: plan.id }).returning();
  orgId = org.id;
  await withTenant(orgId, async (tx) => {
    const [fin] = await tx.insert(sectors).values({ tenantId: orgId, name: "Financeiro", code: "FIN" }).returning();
    const [rh] = await tx.insert(sectors).values({ tenantId: orgId, name: "RH", code: "RH" }).returning();
    const mk = async (name: string, sectorId: string) => (await tx.insert(users).values({
      tenantId: orgId, sectorId, email: `${name}-${tag}@test.com`, passwordHash: "x", fullName: name,
    }).returning())[0];
    const a = await mk("admin", fin.id), m = await mk("membro", fin.id), o = await mk("outro", rh.id);
    const [role] = await tx.insert(roles).values({ name: "ORG_ADMIN", tenantId: orgId }).returning();
    await tx.insert(userRoles).values({ userId: a.id, roleId: role.id });
    admin = { userId: a.id, tenantId: orgId, sectorId: fin.id, roles: ["ORG_ADMIN"] };
    member = { userId: m.id, tenantId: orgId, sectorId: fin.id, roles: ["MEMBER"] };
    other = { userId: o.id, tenantId: orgId, sectorId: rh.id, roles: ["MEMBER"] };

    const rows = await tx.insert(identifiers).values(Object.entries(ID).map(([k, identifier], i) => ({
      tenantId: orgId, sectorId: k === "secret" ? rh.id : fin.id, categoryId: identifier.split("-")[1], identifier, sequence: i + 1,
      status: "attached" as const, createdBy: a.id, visibility: (k === "secret" ? "sector_only" : "public") as "public" | "sector_only",
    }))).returning();
    writeFileSync(join(dir, "antigo.txt"), "Recibo de renda do mês de Novembro, pago em numerário na tesouraria central.");
    writeFileSync(join(dir, "scan.png"), "não é uma imagem verdadeira");
    for (const r of rows) {
      const k = Object.entries(ID).find(([, v]) => v === r.identifier)![0];
      ids[k] = r.identifier;
      const [doc] = await tx.insert(documents).values({ tenantId: orgId, identifierId: r.id, kind: "primary", uploadedBy: a.id }).returning();
      const file = k === "old" ? { filename: "antigo.txt", mimeType: "text/plain", filePath: join(dir, "antigo.txt"), textSource: null }
        : k === "text" ? { filename: "proposta.pdf", mimeType: "application/pdf", filePath: join(dir, "x.pdf"), textSource: "extracted" as const, contentText: "Proposta comercial de manutenção dos geradores" }
        : { filename: `${k}.png`, mimeType: "image/png", filePath: join(dir, "scan.png"), textSource: "none" as const };
      const [v] = await tx.insert(documentVersions).values({
        tenantId: orgId, documentId: doc.id, version: 1, fileSize: 10, isCurrent: true, uploadedBy: a.id, ...file,
      }).returning();
      ver[k] = v.id;
    }
  });
});

afterAll(async () => {
  await withTenant(orgId, async (tx) => {
    await tx.delete(auditLogs).where(eq(auditLogs.tenantId, orgId));
    await tx.delete(documentVersions).where(eq(documentVersions.tenantId, orgId));
    await tx.delete(documents).where(eq(documents.tenantId, orgId));
    await tx.delete(identifiers).where(eq(identifiers.tenantId, orgId));
    for (const u of [admin, member, other]) await tx.delete(userRoles).where(eq(userRoles.userId, u.userId));
    await tx.delete(roles).where(eq(roles.tenantId, orgId));
    await tx.delete(users).where(eq(users.tenantId, orgId));
    await tx.delete(sectors).where(eq(sectors.tenantId, orgId));
  });
  await db.delete(organizations).where(eq(organizations.id, orgId));
  rmSync(dir, { recursive: true, force: true });
});

describe("texto dos documentos", () => {
  test("regras puras: texto com significado, colunas de uma versão nova e palavras da pesquisa", () => {
    expect(hasMeaningfulText("  \n\f ")).toBe(false);
    expect(hasMeaningfulText("Factura n.º 12 — Mil Vendas, Lda, Luanda")).toBe(true);
    expect(textColumns("", "application/pdf", "a.pdf")).toEqual({ contentText: null, textSource: "none" });
    expect(textColumns("", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "a.docx")).toEqual({ contentText: null, textSource: null });
    expect(textColumns("x".repeat(200_000), "application/pdf", "a.pdf").contentText!.length).toBe(100_000);
    expect(searchWords("Facturação  N.º 12 a Lda.")).toEqual(["facturacao", "12", "lda"]); // "n.º" e "a" são curtos demais
  });

  test("reservar: só o que o utilizador pode abrir, e cada documento vai para um computador só", async () => {
    const forOther = await withTenant(orgId, (tx) => claimOcrBatch(tx, other, 10));
    expect(forOther.map((j) => j.identifier).sort()).toEqual([ids.scan, ids.secret].sort()); // RH vê o seu sector_only
    // O membro do Financeiro não vê o contrato do RH, e o scan já está reservado pelo outro.
    expect(await withTenant(orgId, (tx) => claimOcrBatch(tx, member, 10))).toEqual([]);
    await withTenant(orgId, (tx) => tx.update(documentVersions).set({ ocrClaimedAt: new Date(Date.now() - 16 * 60_000) }).where(eq(documentVersions.id, ver.scan)));
    expect((await withTenant(orgId, (tx) => claimOcrBatch(tx, member, 10))).map((j) => j.versionId)).toEqual([ver.scan]); // reserva expirada
  });

  test("guardar o OCR: excerto do identificador, auditoria, permissões e texto extraído protegido", async () => {
    const text = `FACTURA ${ids.scan}\nCliente: Construções Kwanza, Lda\nTotal: 125 000,00 Kz`;
    expect(await withTenant(orgId, (tx) => saveOcrText(tx, member, ver.scan, text, "10.0.0.1"))).toEqual({ ok: true, identifierFound: true });
    const [v] = await db.select().from(documentVersions).where(eq(documentVersions.id, ver.scan));
    expect(v).toMatchObject({ textSource: "ocr", contentText: text, ocrClaimedAt: null });
    expect(v.extractedText).toContain(ids.scan);
    const audit = await withTenant(orgId, (tx) => tx.select().from(auditLogs).where(and(eq(auditLogs.tenantId, orgId), eq(auditLogs.action, "OCR_TEXT"))));
    expect(audit).toHaveLength(1);

    expect(await withTenant(orgId, (tx) => saveOcrText(tx, member, ver.secret, "texto"))).toEqual({ error: "NOT_FOUND" });
    expect(await withTenant(orgId, (tx) => saveOcrText(tx, admin, ver.text, "outro texto"))).toEqual({ error: "ALREADY_HAS_TEXT" });
    expect(await withTenant(orgId, (tx) => saveOcrText(tx, admin, "00000000-0000-4000-8000-000000000000", "x"))).toEqual({ error: "NOT_FOUND" });
    // Já não está à espera: não volta a ser reservado.
    expect((await withTenant(orgId, (tx) => claimOcrBatch(tx, admin, 10))).map((j) => j.versionId)).not.toContain(ver.scan);
  });

  test("pesquisa no texto: sem acentos, por prefixo, e todas as palavras", async () => {
    const search = (q: string, who = member) => withTenant(orgId, (tx) => listDocumentsForApi(tx, who, { tenantId: orgId, page: 1, limit: 20, q }));
    const hit = await search("construcoes kwanza");
    expect(hit.data.map((d: any) => d.identifier.identifier)).toEqual([ids.scan]);
    expect(hit.data[0]).toMatchObject({ matchedInText: true, textSource: "ocr" });
    expect((await search("manutençao gerad")).data.map((d: any) => d.identifier.identifier)).toEqual([ids.text]);
    expect((await search("kwanza geradores")).data).toHaveLength(0); // as palavras estão em documentos diferentes
    // Pelo nome do ficheiro continua a funcionar, sem marcar "no texto".
    expect((await search("proposta.pdf")).data[0]).toMatchObject({ matchedInText: false });
  });

  test("backfill: extrai o texto dos ficheiros antigos", async () => {
    expect(await backfillVersionText(200, orgId)).toBe(1);
    const [v] = await db.select().from(documentVersions).where(eq(documentVersions.id, ver.old));
    expect(v.textSource).toBe("extracted");
    expect(v.contentText).toContain("tesouraria central");
  });
});
