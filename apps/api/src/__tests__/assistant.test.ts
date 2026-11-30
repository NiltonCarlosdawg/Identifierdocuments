/** Assistente: procura com permissões, fontes citadas, e o que nunca chega à IA. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { and, eq, sql } from "drizzle-orm";
import { db } from "../db";
import { withTenant } from "../db/withTenant";
import { auditLogs, documentVersions, documents, identifiers, organizations, plans, roles, sectors, userRoles, users } from "../db/schema";
import type { AuthPayload } from "../middleware/auth";
import { ask, cleanCitations, questionWords, retrieve, snippetFor, type Source } from "../services/assistant.service";

const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const rnd = () => Math.floor(Math.random() * 9000 + 1000);
const ID = { contract: `AS-CPS-2026-1130-${rnd()}`, secret: `AS-CTR-2026-1130-${rnd()}`, invoice: `AS-FAT-2026-1130-${rnd()}` };
let orgId = "";
let member: AuthPayload, admin: AuthPayload;
const ids: Record<string, string> = {};

beforeAll(async () => {
  const [plan] = await db.select().from(plans).where(eq(plans.isFree, true)).limit(1);
  const [org] = await db.insert(organizations).values({ name: "Mil Vendas, Lda", slug: `as-${tag}`, identifierPrefix: "AS", planId: plan.id }).returning();
  orgId = org.id;
  await withTenant(orgId, async (tx) => {
    const [fin] = await tx.insert(sectors).values({ tenantId: orgId, name: "Financeiro", code: "FIN" }).returning();
    const [rh] = await tx.insert(sectors).values({ tenantId: orgId, name: "RH", code: "RH" }).returning();
    const [m] = await tx.insert(users).values({ tenantId: orgId, sectorId: fin.id, email: `as-m-${tag}@test.com`, passwordHash: "x", fullName: "M" }).returning();
    const [a] = await tx.insert(users).values({ tenantId: orgId, sectorId: rh.id, email: `as-a-${tag}@test.com`, passwordHash: "x", fullName: "A" }).returning();
    const [role] = await tx.insert(roles).values({ name: "ORG_ADMIN", tenantId: orgId }).returning();
    await tx.insert(userRoles).values({ userId: a.id, roleId: role.id });
    member = { userId: m.id, tenantId: orgId, sectorId: fin.id, roles: ["MEMBER"] };
    admin = { userId: a.id, tenantId: orgId, sectorId: rh.id, roles: ["ORG_ADMIN"] };
    const docs = [
      { k: "contract", sector: fin.id, vis: "public", cp: "Sonangol Distribuidora, S.A.", until: "2027-03-31", text: "Contrato de manutenção dos geradores da sede, com visitas mensais." },
      { k: "secret", sector: rh.id, vis: "sector_only", cp: "Sonangol Distribuidora, S.A.", until: "2026-12-31", text: "Contrato confidencial: salário do director cedido pela Sonangol." },
      { k: "invoice", sector: fin.id, vis: "public", cp: "Construtora Kwanza Norte, Lda", until: null, text: "Factura de cimento e ferro para a obra do Talatona." },
    ] as const;
    for (const [i, d] of docs.entries()) {
      const identifier = ID[d.k];
      const [r] = await tx.insert(identifiers).values({
        tenantId: orgId, sectorId: d.sector, categoryId: identifier.split("-")[1], identifier, sequence: i + 1, status: "attached",
        createdBy: a.id, visibility: d.vis, counterparty: d.cp, validUntil: d.until,
      }).returning();
      const [doc] = await tx.insert(documents).values({ tenantId: orgId, identifierId: r.id, kind: "primary", uploadedBy: a.id }).returning();
      ids[d.k] = doc.id;
      await tx.insert(documentVersions).values({ tenantId: orgId, documentId: doc.id, version: 1, filename: `${d.k}.pdf`, mimeType: "application/pdf", filePath: "/tmp/x.pdf", fileSize: 1, isCurrent: true, uploadedBy: a.id, contentText: d.text, textSource: "extracted" });
    }
  });
});

afterAll(async () => {
  await withTenant(orgId, async (tx) => {
    for (const t of [auditLogs, documentVersions, documents, identifiers]) await tx.delete(t).where(eq((t as any).tenantId, orgId));
    await tx.delete(userRoles).where(sql`${userRoles.userId} IN (SELECT id FROM ${users} WHERE ${users.tenantId} = ${orgId})`);
    await tx.delete(roles).where(eq(roles.tenantId, orgId));
    await tx.delete(users).where(eq(users.tenantId, orgId));
    await tx.delete(sectors).where(eq(sectors.tenantId, orgId));
  });
  await db.delete(organizations).where(eq(organizations.id, orgId));
});

describe("regras puras", () => {
  test("palavras da pergunta, excerto e citações", () => {
    expect(questionWords("Que contratos com a Sonangol expiram este ano?")).toEqual(["contrato", "sonangol", "expiram"]);
    expect(questionWords("declarações e facturas")).toEqual(["declaracao", "factura"]);
    expect(snippetFor("Início do texto. " + "x ".repeat(300) + "manutenção dos geradores", ["geradores"])).toContain("geradores");
    expect(cleanCitations("O contrato [1] expira em Março [7].", [1, 7], new Set([1, 2]))).toEqual({ answer: "O contrato [1] expira em Março.", cited: [1] });
  });
});

describe("procura com permissões", () => {
  test("o membro do Financeiro não recebe o contrato confidencial do RH; o administrador sim", async () => {
    const forMember = await withTenant(orgId, (tx) => retrieve(tx, member, "Que contratos temos com a Sonangol?"));
    expect(forMember.map((s) => s.identifier)).toEqual([ID.contract]);
    // "contratos" (plural) encontra o tipo "Contrato de Prestação de Serviços" mesmo sem a outra parte.
    expect((await withTenant(orgId, (tx) => retrieve(tx, member, "que contratos temos?"))).map((s) => s.identifier)).toEqual([ID.contract]);
    const forAdmin = await withTenant(orgId, (tx) => retrieve(tx, admin, "Que contratos temos com a Sonangol?"));
    expect(forAdmin.map((s) => s.identifier).sort()).toEqual([ID.contract, ID.secret].sort());
  });

  test("pelo texto (OCR/extraído) e por prazos", async () => {
    expect((await withTenant(orgId, (tx) => retrieve(tx, member, "onde está a factura do cimento?"))).map((s) => s.identifier)).toEqual([ID.invoice]);
    const expiring = await withTenant(orgId, (tx) => retrieve(tx, member, "o que expira?"));
    expect(expiring.map((s) => s.identifier)).toEqual([ID.contract]); // só o que tem validade e ele pode ver
    expect(expiring[0]).toMatchObject({ validUntil: "2027-03-31", counterparty: "Sonangol Distribuidora, S.A." });
    expect(await withTenant(orgId, (tx) => retrieve(tx, member, "olá"))).toEqual([]);
  });
});

describe("perguntar", () => {
  const q = "Que contratos com a Sonangol expiram em 2027?";

  test("organização sem IA: só a lista dos documentos, e nada vai à IA", async () => {
    let called = 0;
    const r = await withTenant(orgId, (tx) => ask(tx, member, q, null, async () => { called++; return null; }));
    expect(called).toBe(0);
    expect(r).toMatchObject({ mode: "search", answer: null, aiEnabled: false, cited: [] });
    expect(r.sources.map((s) => s.identifier)).toEqual([ID.contract]);
  });

  test("com IA: só os documentos permitidos são enviados, e as citações inventadas saem", async () => {
    await withTenant(orgId, (tx) => tx.update(organizations).set({ aiDocumentText: true }).where(eq(organizations.id, orgId)));
    let sent: Source[] = [];
    const fakeAi = async (_q: string, sources: Source[]) => {
      sent = sources;
      return cleanCitations("O contrato de manutenção com a Sonangol [1] é válido até 31/03/2027. Há outro [4].", [1, 4], new Set(sources.map((s) => s.n)));
    };
    const r = await withTenant(orgId, (tx) => ask(tx, member, q, "10.0.0.4", fakeAi));
    expect(sent.map((s) => s.identifier)).toEqual([ID.contract]);
    expect(JSON.stringify(sent)).not.toContain("salário"); // o texto confidencial nunca foi enviado
    expect(r).toMatchObject({ mode: "ai", cited: [1] });
    expect(r.answer).toBe("O contrato de manutenção com a Sonangol [1] é válido até 31/03/2027. Há outro.");

    const [audit] = await withTenant(orgId, (tx) => tx.select().from(auditLogs).where(and(eq(auditLogs.tenantId, orgId), eq(auditLogs.action, "ASSISTANT_QUERY"))).orderBy(sql`created_at desc`).limit(1));
    expect(audit.metadata).not.toContain("Sonangol"); // a pergunta não fica na auditoria
    expect(JSON.parse(audit.metadata!)).toEqual({ sources: [ID.contract], sentToAi: true, answered: true });
  });

  test("IA sem resposta válida: cai para a lista", async () => {
    const r = await withTenant(orgId, (tx) => ask(tx, member, q, null, async () => null));
    expect(r).toMatchObject({ mode: "search", aiEnabled: true });
    expect(r.sources).toHaveLength(1);
  });
});
