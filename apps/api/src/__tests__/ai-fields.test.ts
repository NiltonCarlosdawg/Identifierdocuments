/** Assistente nos campos do documento: regras, verificação contra o texto e permissão da organização. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { and, eq, sql } from "drizzle-orm";
import { db } from "../db";
import { withTenant } from "../db/withTenant";
import { auditLogs, documentVersions, documents, identifiers, organizations, plans, roles, sectors, userRoles, users } from "../db/schema";
import type { AuthPayload } from "../middleware/auth";
import { parseDay, quoteInText, ruleSuggestions, suggestIdentifierFields, verifySuggestions } from "../services/ai-fields.service";

const FACTURA = `MIL VENDAS, LDA
NIF 5000123456
FACTURA N.º FT 2026/118
Cliente: Construtora Kwanza Norte, Lda
NIF: 5417 0123 45
Subtotal: 2.000.000,00 Kz
IVA 14%: 280.000,00 Kz
Total a pagar: 2.280.000,00 Kz
Data de vencimento: 15/12/2026`;

const CONTRATO = `CONTRATO DE PRESTAÇÃO DE SERVIÇOS
Entre Mil Vendas, Lda e Sonangol Distribuidora, S.A., contribuinte n.º 5410000999.
O presente contrato é válido até 31 de Março de 2027, renovável por igual período.
Valor mensal: USD 4.500,00`;

describe("regras sem IA", () => {
  test("datas em vários formatos", () => {
    expect(parseDay("válido até 15/12/2026")).toBe("2026-12-15");
    expect(parseDay("2027-03-31")).toBe("2027-03-31");
    expect(parseDay("31 de março de 2027")).toBe("2027-03-31");
    expect(parseDay("31/02/2027")).toBeNull();
  });

  test("factura: o primeiro NIF a seguir à palavra NIF, o último total, sem validade inventada", () => {
    const s = ruleSuggestions(FACTURA);
    expect(s.counterpartyNif?.value).toBe("5000123456"); // as regras não sabem qual é a outra parte: a IA sabe
    expect(s.amount).toMatchObject({ value: "2280000.00", currency: "AOA" });
    expect(s.amount!.quote).toContain("Total a pagar");
    expect(s.validUntil).toBeUndefined(); // "vencimento" não é "válido até"
  });

  test("contrato: contribuinte e validade por extenso", () => {
    const s = ruleSuggestions(CONTRATO);
    expect(s.counterpartyNif?.value).toBe("5410000999");
    expect(s.validUntil).toMatchObject({ value: "2027-03-31" });
    expect(quoteInText(s.validUntil!.quote, CONTRATO)).toBe(true);
  });
});

describe("verificação das sugestões da IA contra o texto", () => {
  test("aceita o que está no texto e descarta o inventado", () => {
    const s = verifySuggestions({
      counterparty: { value: "Construtora Kwanza Norte, Lda", quote: "Cliente: Construtora Kwanza Norte, Lda" },
      counterpartyNif: { value: "5417012345", quote: "NIF: 5417 0123 45" },
      amount: { value: "2280000.00", currency: "AOA", quote: "Total a pagar: 2.280.000,00 Kz" },
      validUntil: { value: "2026-12-15", quote: "Data de vencimento: 15/12/2026" },
    }, FACTURA);
    expect(s).toMatchObject({
      counterparty: { value: "Construtora Kwanza Norte, Lda" }, counterpartyNif: { value: "5417012345" },
      amount: { value: "2280000.00", currency: "AOA" }, validUntil: { value: "2026-12-15" },
    });

    const fake = verifySuggestions({
      counterparty: { value: "Empresa Fantasma", quote: "Cliente: Empresa Fantasma" },        // frase não existe
      counterpartyNif: { value: "5999999999", quote: "NIF: 5417 0123 45" },                    // NIF não está na frase
      amount: { value: "9999999", quote: "Total a pagar: 2.280.000,00 Kz" },                   // valor não está na frase
      validUntil: { value: "2027-01-01", quote: "Data de vencimento: 15/12/2026" },             // data diferente da frase
    }, FACTURA);
    expect(fake).toEqual({});
    // Nome que está no texto mas não na frase citada: descartado.
    expect(verifySuggestions({ counterparty: { value: "Mil Vendas", quote: "NIF: 5417 0123 45" } }, FACTURA)).toEqual({});
  });

  test("tolera OCR com espaços e acentos diferentes", () => {
    const ocr = "Total  a  pagar:   2 280 000,00 Kz";
    expect(verifySuggestions({ amount: { value: "2280000", quote: "total a pagar: 2 280 000,00 kz" } }, ocr).amount?.value).toBe("2280000.00");
  });
});

const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const IDENT = `AI-FAT-2026-1130-${Math.floor(Math.random() * 9000 + 1000)}`;
const EMPTY = `AI-PROP-2026-1130-${Math.floor(Math.random() * 9000 + 1000)}`;
let orgId = "";
let writer: AuthPayload, outsider: AuthPayload;

beforeAll(async () => {
  const [plan] = await db.select().from(plans).where(eq(plans.isFree, true)).limit(1);
  const [org] = await db.insert(organizations).values({ name: "Mil Vendas, Lda", slug: `ai-${tag}`, identifierPrefix: "AI", planId: plan.id }).returning();
  orgId = org.id;
  await withTenant(orgId, async (tx) => {
    const [fin] = await tx.insert(sectors).values({ tenantId: orgId, name: "Financeiro", code: "FIN" }).returning();
    const [rh] = await tx.insert(sectors).values({ tenantId: orgId, name: "RH", code: "RH" }).returning();
    const [w] = await tx.insert(users).values({ tenantId: orgId, sectorId: fin.id, email: `ai-w-${tag}@test.com`, passwordHash: "x", fullName: "W" }).returning();
    const [o] = await tx.insert(users).values({ tenantId: orgId, sectorId: rh.id, email: `ai-o-${tag}@test.com`, passwordHash: "x", fullName: "O" }).returning();
    writer = { userId: w.id, tenantId: orgId, sectorId: fin.id, roles: ["MEMBER"] };
    outsider = { userId: o.id, tenantId: orgId, sectorId: rh.id, roles: ["MEMBER"] };
    for (const [ident, text] of [[IDENT, FACTURA], [EMPTY, null]] as const) {
      const [r] = await tx.insert(identifiers).values({ tenantId: orgId, sectorId: fin.id, categoryId: ident.split("-")[1], identifier: ident, sequence: 1, status: "attached", createdBy: w.id }).returning();
      const [doc] = await tx.insert(documents).values({ tenantId: orgId, identifierId: r.id, kind: "primary", uploadedBy: w.id }).returning();
      await tx.insert(documentVersions).values({ tenantId: orgId, documentId: doc.id, version: 1, filename: "f.pdf", mimeType: "application/pdf", filePath: "/tmp/f.pdf", fileSize: 1, isCurrent: true, uploadedBy: w.id, contentText: text, textSource: text ? "ocr" : "none" });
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

describe("sugerir os campos de um documento", () => {
  test("organização sem IA: só regras, e o texto não é enviado", async () => {
    let called = 0;
    const fakeAi = async () => { called++; return {}; };
    const r = await withTenant(orgId, (tx) => suggestIdentifierFields(tx, writer, IDENT, null, fakeAi));
    expect(called).toBe(0);
    expect("data" in r && r.data).toMatchObject({ source: "rules", aiEnabled: false, hasText: true, suggestions: { amount: { value: "2280000.00" } } });
  });

  test("com IA: a IA manda, as regras completam, e o inventado não passa", async () => {
    await withTenant(orgId, (tx) => tx.update(organizations).set({ aiDocumentText: true }).where(eq(organizations.id, orgId)));
    let sentOrg = "";
    const fakeAi = async (text: string, org: string) => {
      sentOrg = org;
      return verifySuggestions({
        counterparty: { value: "Construtora Kwanza Norte, Lda", quote: "Cliente: Construtora Kwanza Norte, Lda" },
        counterpartyNif: { value: "5417012345", quote: "NIF: 5417 0123 45" },
        validUntil: { value: "2030-01-01", quote: "válido até 01/01/2030" }, // inventado
      }, text);
    };
    const r = await withTenant(orgId, (tx) => suggestIdentifierFields(tx, writer, IDENT, "10.0.0.3", fakeAi));
    expect(sentOrg).toBe("Mil Vendas, Lda");
    const s = "data" in r ? r.data.suggestions : {};
    expect(s.counterparty?.value).toBe("Construtora Kwanza Norte, Lda");
    expect(s.counterpartyNif?.value).toBe("5417012345"); // o da IA (outra parte), não o da Mil Vendas
    expect(s.amount?.value).toBe("2280000.00"); // das regras
    expect(s.validUntil).toBeUndefined();
    const [audit] = await withTenant(orgId, (tx) => tx.select().from(auditLogs).where(and(eq(auditLogs.tenantId, orgId), eq(auditLogs.action, "AI_FIELDS_SUGGEST"))).orderBy(sql`created_at desc`).limit(1));
    expect(audit.metadata).not.toContain("5417012345"); // a auditoria não guarda os valores
    expect(JSON.parse(audit.metadata!)).toMatchObject({ source: "ai", sentToAi: true });
  });

  test("sem texto, sem permissão, inexistente", async () => {
    const none = await withTenant(orgId, (tx) => suggestIdentifierFields(tx, writer, EMPTY, null, async () => ({})));
    expect("data" in none && none.data).toMatchObject({ source: "none", hasText: false, suggestions: {} });
    expect(await withTenant(orgId, (tx) => suggestIdentifierFields(tx, outsider, IDENT))).toEqual({ error: "FORBIDDEN" });
    expect(await withTenant(orgId, (tx) => suggestIdentifierFields(tx, writer, "AI-XXX-1"))).toEqual({ error: "NOT_FOUND" });
  });
});
