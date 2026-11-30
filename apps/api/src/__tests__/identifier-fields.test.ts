/** Campos do documento (migração 0041): validação, edição, pesquisa, filtro de validade e avisos. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { and, eq, sql } from "drizzle-orm";
import { db } from "../db";
import { withTenant } from "../db/withTenant";
import { auditLogs, documentVersions, documents, emailLogs, identifiers, organizations, plans, roles, sectors, userRoles, users } from "../db/schema";
import type { AuthPayload } from "../middleware/auth";
import { listDocumentsForApi } from "../services/attachment.service";
import {
  expiryStageFor, matchesValidity, normalizeAmount, normalizeFields, normalizeNif, todayIn, updateIdentifierFields,
} from "../services/identifier-fields.service";
import { runExpiryAlerts } from "../jobs/document-expiry";

const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const rnd = () => Math.floor(Math.random() * 9000 + 1000);
const ID = { contract: `CF-CPS-2026-1130-${rnd()}`, invoice: `CF-FAT-2026-1130-${rnd()}`, other: `CF-NDA-2026-1130-${rnd()}` };
let orgId = "", supervisorId = "";
let creator: AuthPayload, outsider: AuthPayload;
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

beforeAll(async () => {
  const [plan] = await db.select().from(plans).where(eq(plans.isFree, true)).limit(1);
  const [org] = await db.insert(organizations).values({ name: `Campos ${tag}`, slug: `cf-${tag}`, identifierPrefix: "CF", planId: plan.id }).returning();
  orgId = org.id;
  await withTenant(orgId, async (tx) => {
    const mk = async (name: string, sectorId: string) => (await tx.insert(users).values({
      tenantId: orgId, sectorId, email: `cf-${name}-${tag}@test.com`, passwordHash: "x", fullName: name,
    }).returning())[0];
    const [jur] = await tx.insert(sectors).values({ tenantId: orgId, name: "Jurídico", code: "JUR" }).returning();
    const [rh] = await tx.insert(sectors).values({ tenantId: orgId, name: "RH", code: "RH" }).returning();
    const c = await mk("Criadora", jur.id), sup = await mk("Supervisor", jur.id), o = await mk("Outro", rh.id);
    supervisorId = sup.id;
    await tx.update(sectors).set({ supervisorId: sup.id }).where(eq(sectors.id, jur.id));
    creator = { userId: c.id, tenantId: orgId, sectorId: jur.id, roles: ["MEMBER"] };
    outsider = { userId: o.id, tenantId: orgId, sectorId: rh.id, roles: ["MEMBER"] };
    const rows = await tx.insert(identifiers).values(Object.values(ID).map((identifier, i) => ({
      tenantId: orgId, sectorId: jur.id, categoryId: identifier.split("-")[1], identifier, sequence: i + 1,
      status: "attached" as const, createdBy: c.id,
    }))).returning();
    for (const r of rows) {
      const [doc] = await tx.insert(documents).values({ tenantId: orgId, identifierId: r.id, kind: "primary", uploadedBy: c.id }).returning();
      await tx.insert(documentVersions).values({ tenantId: orgId, documentId: doc.id, version: 1, filename: `${r.categoryId}.pdf`, mimeType: "application/pdf", filePath: "/tmp/x.pdf", fileSize: 1, isCurrent: true, uploadedBy: c.id, textSource: "extracted" });
    }
  });
});

afterAll(async () => {
  await withTenant(orgId, async (tx) => {
    for (const t of [emailLogs, auditLogs, documentVersions, documents, identifiers]) await tx.delete(t).where(eq((t as any).tenantId, orgId));
    await tx.delete(userRoles).where(sql`${userRoles.userId} IN (SELECT id FROM ${users} WHERE ${users.tenantId} = ${orgId})`);
    await tx.delete(roles).where(eq(roles.tenantId, orgId));
    await tx.update(sectors).set({ supervisorId: null }).where(eq(sectors.tenantId, orgId));
    await tx.delete(users).where(eq(users.tenantId, orgId));
    await tx.delete(sectors).where(eq(sectors.tenantId, orgId));
  });
  await db.delete(organizations).where(eq(organizations.id, orgId));
});

describe("campos do documento: regras puras", () => {
  test("NIF, valor e validação", () => {
    expect(normalizeNif("5417 0123 45")).toBe("5417012345");
    expect(normalizeNif("004523961-la-041")).toBe("004523961LA041");
    expect(normalizeNif("ABC")).toBeNull();
    expect(normalizeNif("ABCDEFGHIJ")).toBeNull(); // sem algarismos não é NIF
    expect(normalizeAmount("125 000,50 Kz")).toBe("125000.50");
    expect(normalizeAmount("125.000,50")).toBe("125000.50");
    expect(normalizeAmount("1.500")).toBe("1500.00");
    expect(normalizeAmount("1500.5")).toBe("1500.50");
    expect(normalizeAmount(-3)).toBeNull();
    expect(normalizeAmount("12,3,4")).toBeNull();
    expect(normalizeFields({ amount: "10", validUntil: "2026-02-30" })).toEqual({ error: "INVALID_DATE" });
    expect(normalizeFields({ amount: "10" })).toEqual({ values: { amount: "10.00", currency: "AOA" } });
    expect(normalizeFields({ counterparty: "  ", counterpartyNif: null })).toEqual({ values: { counterparty: null, counterpartyNif: null } });
    expect(normalizeFields({ currency: "BRL" as any })).toEqual({ error: "INVALID_CURRENCY" });
  });

  test("fases do aviso de validade e filtro", () => {
    const today = "2026-11-30";
    expect(expiryStageFor("2027-01-15", today)).toBe(0);
    expect(expiryStageFor("2026-12-30", today)).toBe(1); // 30 dias
    expect(expiryStageFor("2026-12-07", today)).toBe(2); // 7 dias
    expect(expiryStageFor("2026-11-30", today)).toBe(2); // hoje ainda é válido
    expect(expiryStageFor("2026-11-29", today)).toBe(3);
    expect(expiryStageFor("2026-11-20", today)).toBe(0); // expirou há mais de 7 dias: sem aviso
    expect(matchesValidity("2026-12-10", "expiring", today)).toBe(true);
    expect(matchesValidity("2026-11-29", "expired", today)).toBe(true);
    expect(matchesValidity(null, "none", today)).toBe(true);
    expect(matchesValidity("2027-06-01", "valid", today)).toBe(true);
    expect(todayIn(new Date("2026-11-30T23:30:00Z"))).toBe("2026-12-01"); // já é amanhã em Luanda
  });
});

describe("campos do documento: com a base de dados", () => {
  test("editar: normaliza, audita, e só quem pode escrever", async () => {
    const r = await withTenant(orgId, (tx) => updateIdentifierFields(tx, creator, ID.contract, {
      counterparty: "Construtora  Kwanza Norte, Lda", counterpartyNif: "5417 0123 45", amount: "2.500.000,00", validUntil: day(20),
    }, "10.0.0.2"));
    expect("data" in r && r.data).toMatchObject({
      counterparty: "Construtora Kwanza Norte, Lda", counterpartyNif: "5417012345", amount: "2500000.00", currency: "AOA", validUntil: day(20), expiryStage: 0,
    });
    const audit = await withTenant(orgId, (tx) => tx.select().from(auditLogs).where(and(eq(auditLogs.tenantId, orgId), eq(auditLogs.action, "UPDATE_FIELDS"))));
    expect(audit).toHaveLength(1);
    expect(JSON.parse(audit[0].metadata!).after.counterpartyNif).toBe("5417012345");

    expect(await withTenant(orgId, (tx) => updateIdentifierFields(tx, outsider, ID.contract, { amount: 1 }))).toEqual({ error: "FORBIDDEN" });
    expect(await withTenant(orgId, (tx) => updateIdentifierFields(tx, creator, ID.contract, { counterpartyNif: "12" }))).toEqual({ error: "INVALID_NIF" });
    expect(await withTenant(orgId, (tx) => updateIdentifierFields(tx, creator, "CF-XXX-1", {}))).toEqual({ error: "NOT_FOUND" });
  });

  test("pesquisa pela outra parte e pelo NIF, e filtro de validade", async () => {
    await withTenant(orgId, (tx) => updateIdentifierFields(tx, creator, ID.invoice, { counterparty: "Mil Vendas", validUntil: day(-2) }));
    const list = (f: Record<string, unknown>) => withTenant(orgId, (tx) => listDocumentsForApi(tx, creator, { tenantId: orgId, page: 1, limit: 20, ...f }));
    const ids = async (f: Record<string, unknown>) => (await list(f)).data.map((d: any) => d.identifier.identifier).sort();
    expect(await ids({ q: "kwanza" })).toEqual([ID.contract]);
    expect(await ids({ q: "5417012345" })).toEqual([ID.contract]);
    expect(await ids({ validity: "expiring" })).toEqual([ID.contract]);
    expect(await ids({ validity: "expired" })).toEqual([ID.invoice]);
    expect(await ids({ validity: "none" })).toEqual([ID.other]);
    const row = (await list({ q: "kwanza" })).data[0] as any;
    expect(row.identifier).toMatchObject({ counterparty: "Construtora Kwanza Norte, Lda", amount: "2500000.00", currency: "AOA", validUntil: day(20) });
  });

  test("avisos: cada fase uma vez, aos responsáveis, e recomeçam quando a validade muda", async () => {
    const logs = () => withTenant(orgId, (tx) => tx.select().from(emailLogs).where(and(eq(emailLogs.tenantId, orgId), eq(emailLogs.eventType, "document_expiring"))));
    expect(await runExpiryAlerts(new Date(), orgId)).toBe(2); // contrato (a 20 dias) e factura (expirou há 2)
    let rows = await logs();
    const contract = rows.filter((r) => r.subject.includes(ID.contract));
    expect(new Set(contract.map((r) => r.recipientUserId))).toEqual(new Set([creator.userId, supervisorId]));
    expect(rows.some((r) => r.subject.startsWith(`Documento expirado: ${ID.invoice}`))).toBe(true);

    expect(await runExpiryAlerts(new Date(), orgId)).toBe(0); // no dia seguinte não repete
    // Renovado: validade nova a 5 dias → recomeça e sai o aviso dos 7 dias.
    await withTenant(orgId, (tx) => updateIdentifierFields(tx, creator, ID.contract, { validUntil: day(5) }));
    expect(await runExpiryAlerts(new Date(), orgId)).toBe(1);
    rows = await logs();
    expect(rows.filter((r) => r.subject.includes(ID.contract))).toHaveLength(4);
    const [state] = await withTenant(orgId, (tx) => tx.select({ s: identifiers.expiryStage }).from(identifiers).where(eq(identifiers.identifier, ID.contract)));
    expect(state.s).toBe(2);
  });
});
