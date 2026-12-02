/** Assistente: períodos ("o que expira este mês?"), perguntas de seguimento e resumo de um documento. */
import { beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { withTenant } from "../db/withTenant";
import { documents, documentVersions, identifiers, organizations, plans, sectors, users } from "../db/schema";
import { ask, expiryPeriod, summarizeDocument } from "../services/assistant.service";

const NOW = new Date("2026-12-02T10:00:00Z"); // quarta-feira
const TODAY = "2026-12-02";
const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
let orgId = "", secA = "", secB = "", alice = "", bruno = "";
const docs: Record<string, string> = {};
const noAi = async () => null;

beforeAll(async () => {
  const [plan] = await db.select().from(plans).where(eq(plans.isFree, true)).limit(1);
  const [org] = await db.insert(organizations).values({ name: `AC ${tag}`, slug: `ac-${tag}`, identifierPrefix: "AC", planId: plan.id }).returning();
  orgId = org.id;
  await withTenant(orgId, async (tx) => {
    const [a] = await tx.insert(sectors).values({ tenantId: orgId, name: "A", code: "SA" }).returning();
    const [b] = await tx.insert(sectors).values({ tenantId: orgId, name: "B", code: "SB" }).returning();
    secA = a.id; secB = b.id;
    const [ua] = await tx.insert(users).values({ tenantId: orgId, sectorId: secA, email: `ac-a-${tag}@t.com`, passwordHash: "x", fullName: "Alice" }).returning();
    const [ub] = await tx.insert(users).values({ tenantId: orgId, sectorId: secB, email: `ac-b-${tag}@t.com`, passwordHash: "x", fullName: "Bruno" }).returning();
    alice = ua.id; bruno = ub.id;
    const specs = [
      ["dez", "CPS", "Sonangol Distribuidora", "2026-12-20", "public", "Contrato de manutenção dos geradores com visitas mensais."],
      ["jan", "CPS", "Sonangol Distribuidora", "2027-01-15", "public", "Contrato de limpeza da sede."],
      ["ano", "CPS", "Unitel", "2027-08-01", "public", "Contrato de telecomunicações."],
      ["exp", "LIC", "Microsoft", "2026-11-20", "public", "Licença de software."],
      ["seg", "CPS", "Sonangol Distribuidora", "2026-12-28", "sector_only", "Contrato confidencial do setor B."],
    ] as const;
    let n = 0;
    for (const [key, cat, who, valid, vis, text] of specs) {
      n++;
      const [ident] = await tx.insert(identifiers).values({ tenantId: orgId, sectorId: secB, categoryId: cat, identifier: `AC-${cat}-2026-1202-${String(n).padStart(3, "0")}`, sequence: n, status: "attached", visibility: vis, createdBy: bruno, counterparty: who, validUntil: valid }).returning();
      const [doc] = await tx.insert(documents).values({ tenantId: orgId, identifierId: ident.id, kind: "primary", uploadedBy: bruno, tags: "[]" } as any).returning();
      await tx.insert(documentVersions).values({ tenantId: orgId, documentId: doc.id, version: 1, filename: `${key}.pdf`, mimeType: "application/pdf", filePath: `/tmp/${doc.id}`, fileSize: 1, isCurrent: true, contentText: text, textSource: "extracted" } as any);
      docs[key] = doc.id;
    }
  });
});

const alicesAsk = (q: string, conv = {}) => withTenant(orgId, (tx) => ask(tx, { userId: alice, tenantId: orgId, sectorId: secA, roles: [] }, q, null, noAi, conv, NOW));
const ids = (r: { sources: { documentId: string }[] }) => r.sources.map((s) => s.documentId).sort();

describe("períodos de validade", () => {
  test("interpreta este mês, próximo mês, semanas, dias, anos e expirados", () => {
    expect(expiryPeriod("o que expira este mês?", TODAY)).toMatchObject({ from: "2026-12-02", to: "2026-12-31" });
    expect(expiryPeriod("contratos que vencem no próximo mês", TODAY)).toMatchObject({ from: "2027-01-01", to: "2027-01-31" });
    expect(expiryPeriod("o que expira esta semana", TODAY)).toMatchObject({ from: "2026-12-02", to: "2026-12-06" });
    expect(expiryPeriod("expira na próxima semana?", TODAY)).toMatchObject({ from: "2026-12-07", to: "2026-12-13" });
    expect(expiryPeriod("o que expira nos próximos 60 dias", TODAY)).toMatchObject({ from: "2026-12-02", to: "2027-01-31" });
    expect(expiryPeriod("validades nos próximos dois meses", TODAY)).toMatchObject({ to: "2027-01-31" });
    expect(expiryPeriod("quais já expiraram?", TODAY)).toMatchObject({ from: null, to: "2026-12-01" });
    expect(expiryPeriod("contratos que expiram em 2027", TODAY)).toMatchObject({ from: "2027-01-01", to: "2027-12-31" });
    expect(expiryPeriod("contratos com a sonangol", TODAY)).toBeNull();
  });

  test("'o que expira este mês?' traz só os deste mês que a pessoa pode ver", async () => {
    expect(ids(await alicesAsk("o que expira este mês?"))).toEqual([docs.dez]); // o "seg" é restrito ao setor B
    expect(ids(await alicesAsk("quais já expiraram?"))).toEqual([docs.exp]);
    const r = await alicesAsk("contratos da sonangol que expiram nos próximos 60 dias");
    expect(ids(r)).toEqual([docs.dez, docs.jan].sort());
    expect(r.period?.label).toBe("nos próximos 60 dias");
  });
});

describe("perguntas de seguimento", () => {
  test("'e desses, quais expiram este mês?' fica nos documentos já citados", async () => {
    const first = await alicesAsk("contratos com a sonangol");
    // Os da Sonangol primeiro (contam "contrato" e "sonangol"); outros contratos vêm depois.
    expect(first.sources.slice(0, 2).map((x) => x.documentId).sort()).toEqual([docs.dez, docs.jan].sort());
    const follow = await alicesAsk("e desses, quais expiram este mês?", {
      history: [{ question: "contratos com a sonangol", answer: null }], contextDocumentIds: first.sources.map((s) => s.documentId),
    });
    expect(ids(follow)).toEqual([docs.dez]);
  });

  test("uma pergunta sem relação não traz os documentos da conversa", async () => {
    const r = await alicesAsk("qual é o horário da cantina?", {
      history: [{ question: "contratos com a sonangol", answer: null }], contextDocumentIds: [docs.dez, docs.jan],
    });
    expect(r.sources).toEqual([]);
  });
});

describe("resumo de um documento", () => {
  const fakeAi = async () => ({ summary: "Contrato de manutenção.", points: ["Visitas mensais"], attention: ["Expira a 20/12/2026"] });
  test("com a IA desligada na organização não envia nada", async () => {
    const r = await withTenant(orgId, (tx) => summarizeDocument(tx, { userId: alice, tenantId: orgId, sectorId: secA, roles: [] }, docs.dez, null, fakeAi));
    expect(r).toMatchObject({ ok: true, aiEnabled: false, summary: null });
  });
  test("com a IA ligada resume; sem acesso, 403", async () => {
    await db.update(organizations).set({ aiDocumentText: true }).where(eq(organizations.id, orgId));
    const ok = await withTenant(orgId, (tx) => summarizeDocument(tx, { userId: alice, tenantId: orgId, sectorId: secA, roles: [] }, docs.dez, null, fakeAi));
    expect(ok).toMatchObject({ ok: true, aiEnabled: true, summary: { summary: "Contrato de manutenção." } });
    const denied = await withTenant(orgId, (tx) => summarizeDocument(tx, { userId: alice, tenantId: orgId, sectorId: secA, roles: [] }, docs.seg, null, fakeAi));
    expect(denied).toMatchObject({ ok: false, status: 403 });
  });
});
