/**
 * Lista de documentos no SQL: tem de dar exatamente o mesmo que a regra em memória
 * (matchesDocumentFilters + visibilidade), que era a implementação anterior.
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "../db";
import { withTenant } from "../db/withTenant";
import {
  categories, documents, documentShares, documentVersions, identifiers, organizations, plans, roles, sectors, userRoles, users,
} from "../db/schema";
import { listDocumentsForApi, matchesDocumentFilters, NO_PERSON, parseDocumentTags, type DocumentListFilters } from "../services/attachment.service";
import { findTextMatches, searchWords } from "../services/document-text.service";
import { todayIn } from "../services/identifier-fields.service";
import type { AuthPayload } from "../middleware/auth";

const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
let orgId = "", otherOrg = "", secA = "", secB = "";
const people: Record<"alice" | "bruno" | "carla", string> = { alice: "", bruno: "", carla: "" };
const who = (p: keyof typeof people, sectorId: string): AuthPayload => ({ userId: people[p], tenantId: orgId, sectorId, roles: [] });

const dayOffset = (n: number) => new Date(Date.parse(`${todayIn(new Date())}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

beforeAll(async () => {
  const [plan] = await db.select().from(plans).where(eq(plans.isFree, true)).limit(1);
  const [org] = await db.insert(organizations).values({ name: `DL ${tag}`, slug: `dl-${tag}`, identifierPrefix: "DL", planId: plan.id }).returning();
  const [other] = await db.insert(organizations).values({ name: `DL2 ${tag}`, slug: `dl2-${tag}`, identifierPrefix: "DM", planId: plan.id }).returning();
  orgId = org.id; otherOrg = other.id;
  const cats = await db.select().from(categories);
  const rh = cats.find(c => c.id === "CTR") ?? cats.find(c => c.group === "RH")!;
  const com = cats.find(c => c.id === "PROP") ?? cats.find(c => c.group !== rh.group)!;
  const [adminRole] = await db.select().from(roles).where(and(eq(roles.name, "ORG_ADMIN"), isNull(roles.tenantId))).limit(1);

  await withTenant(orgId, async (tx) => {
    const [a] = await tx.insert(sectors).values({ tenantId: orgId, name: "A", code: "SA" }).returning();
    const [b] = await tx.insert(sectors).values({ tenantId: orgId, name: "B", code: "SB" }).returning();
    secA = a.id; secB = b.id;
    for (const [k, s, name] of [["alice", secA, "Alice Sá"], ["bruno", secB, "Bruno Tavares"], ["carla", secA, "Carla Admin"]] as const) {
      const [u] = await tx.insert(users).values({ tenantId: orgId, sectorId: s, email: `dl-${k}-${tag}@t.com`, passwordHash: "x", fullName: name }).returning();
      people[k] = u.id;
    }
    await tx.insert(userRoles).values({ userId: people.carla, roleId: adminRole.id });

    type Spec = { cat: typeof rh; sector: string; vis: "public" | "sector_only" | "creator_only"; by: keyof typeof people; issuedTo?: string | null;
      counterparty?: string; nif?: string; valid?: string | null; status?: "active" | "attached" | "cancelled"; tags?: string[];
      label?: string; filename: string; text?: string; days: number; attachment?: boolean };
    const specs: Spec[] = [
      { cat: rh, sector: secB, vis: "sector_only", by: "bruno", issuedTo: "Ana  Lúcia Mendes ", filename: "contrato-ana.pdf", valid: dayOffset(-5), tags: ["Assinado", "urgente"], days: 1 },
      { cat: rh, sector: secB, vis: "public", by: "bruno", issuedTo: "ana lucia mendes", filename: "rescisao.pdf", valid: dayOffset(10), days: 2 },
      { cat: com, sector: secA, vis: "sector_only", by: "alice", counterparty: "Sonangol Distribuidora", nif: "5000123456", filename: "proposta_50%.pdf", valid: dayOffset(100), days: 3, label: "Proposta anual" },
      { cat: com, sector: secB, vis: "sector_only", by: "bruno", counterparty: "Unitel", filename: "partilhado.pdf", text: "fornecimento de cimento para a obra do talatona", days: 4, status: "attached" },
      { cat: com, sector: secB, vis: "public", by: "bruno", issuedTo: null, filename: "facturação.docx", tags: ["renovação pendente"], days: 5, status: "cancelled" },
      // No sector da Alice, criado pelo Bruno: sem a regra, a cláusula de sector dava-lhe acesso.
      { cat: com, sector: secA, vis: "creator_only", by: "bruno", filename: "privado.pdf", days: 8 },      { cat: rh, sector: secB, vis: "sector_only", by: "alice", issuedTo: "José Ávila", filename: "admissao.pdf", valid: dayOffset(0), days: 6 },
      { cat: com, sector: secA, vis: "public", by: "carla", filename: "anexo.pdf", days: 7, attachment: true },
    ];
    let n = 0;
    for (const sp of specs) {
      n++;
      const created = new Date(Date.now() - sp.days * 86_400_000);
      const [ident] = await tx.insert(identifiers).values({
        tenantId: orgId, sectorId: sp.sector, categoryId: sp.cat.id, identifier: `DL-${sp.cat.id}-2026-1202-${String(n).padStart(3, "0")}`,
        sequence: n, status: sp.status ?? "active", visibility: sp.vis, createdBy: people[sp.by], issuedTo: sp.issuedTo ?? null,
        counterparty: sp.counterparty ?? null, counterpartyNif: sp.nif ?? null, validUntil: sp.valid ?? null, createdAt: created,
      }).returning();
      const kinds = sp.attachment ? ["primary", "attachment"] as const : ["primary"] as const;
      for (const kind of kinds) {
        const [doc] = await tx.insert(documents).values({
          tenantId: orgId, identifierId: ident.id, kind, uploadedBy: people[sp.by], label: sp.label ?? null,
          tags: JSON.stringify(sp.tags ?? []), createdAt: created,
        } as any).returning();
        await tx.insert(documentVersions).values({
          tenantId: orgId, documentId: doc.id, version: 1, filename: kind === "primary" ? sp.filename : `extra-${sp.filename}`,
          mimeType: "application/pdf", filePath: `/tmp/${doc.id}`, fileSize: 10, isCurrent: true, contentText: sp.text ?? null,
          textSource: sp.text ? "extracted" : null,
        } as any);
        if (sp.filename === "partilhado.pdf") {
          await tx.insert(documentShares).values({ tenantId: orgId, documentId: doc.id, sharedWithUserId: people.alice, sharedBy: people.bruno, status: "active" } as any);
        }
      }
    }
  });
  // Outra organização: nunca pode aparecer.
  await withTenant(otherOrg, async (tx) => {
    const [s] = await tx.insert(sectors).values({ tenantId: otherOrg, name: "X", code: "SX" }).returning();
    const [ident] = await tx.insert(identifiers).values({ tenantId: otherOrg, sectorId: s.id, categoryId: rh.id, identifier: `DM-${rh.id}-2026-1202-001`, sequence: 1, status: "active", visibility: "public" }).returning();
    await tx.insert(documents).values({ tenantId: otherOrg, identifierId: ident.id, kind: "primary", tags: "[]" } as any);
  });
});

/** A implementação anterior: carregar tudo e filtrar em memória. */
async function expected(auth: AuthPayload, f: DocumentListFilters): Promise<string[]> {
  return withTenant(orgId, async (tx) => {
    const all = await tx.query.documents.findMany({
      where: eq(documents.tenantId, orgId),
      with: { identifier: { with: { category: true } }, uploader: true, versions: { where: eq(documentVersions.isCurrent, true), columns: { contentText: false } } },
    });
    const isAdmin = auth.userId === people.carla;
    const shares = isAdmin ? [] : await tx.select({ id: documentShares.documentId }).from(documentShares)
      .where(and(eq(documentShares.sharedWithUserId, auth.userId), eq(documentShares.status, "active"), isNull(documentShares.revokedAt)));
    const shared = new Set(shares.map(s => s.id));
    const words = f.q ? searchWords(f.q) : [];
    const hits = words.length ? await findTextMatches(tx, words) : new Map<string, Set<string>>();
    return all
      .filter(d => isAdmin || d.uploadedBy === auth.userId || d.identifier?.createdBy === auth.userId
        || d.identifier?.visibility === "public"
        || (d.identifier?.visibility !== "creator_only" && d.identifier?.sectorId === auth.sectorId)
        || shared.has(d.id))
      .filter(d => d.kind === "primary")
      .filter(d => matchesDocumentFilters({
        filename: d.versions[0]?.filename ?? null, label: d.label, tags: parseDocumentTags(d.tags), identifier: d.identifier?.identifier ?? null,
        categoryId: d.identifier?.category?.id ?? null, categoryName: d.identifier?.category?.name ?? null, status: d.identifier?.status || "active",
        uploadedBy: d.uploadedBy, uploaderName: d.uploader?.fullName ?? null, createdAt: d.createdAt, sharedWithMe: shared.has(d.id),
        issuedTo: d.identifier?.issuedTo ?? null, categoryGroup: d.identifier?.category?.group ?? null, counterparty: d.identifier?.counterparty ?? null,
        counterpartyNif: d.identifier?.counterpartyNif ?? null, validUntil: d.identifier?.validUntil ?? null,
      }, f, auth.userId, (w) => !!hits.get(w.replace(/[^a-z0-9]/g, ""))?.has(d.id)))
      .map(d => d.id).sort();
  });
}

const actual = async (auth: AuthPayload, f: DocumentListFilters) => {
  const r = await withTenant(orgId, (tx) => listDocumentsForApi(tx, auth, { tenantId: orgId, page: 1, limit: 500, ...f }));
  expect(r.meta.total).toBe(r.data.length);
  return r.data.map((d: { id: string }) => d.id).sort();
};

const FILTERS: DocumentListFilters[] = [
  {}, { q: "ana" }, { q: "lucia mendes" }, { q: "LÚCIA" }, { q: "mendes ana" }, { q: "sonangol" }, { q: "5000123" },
  { q: "50%" }, { q: "%" }, { q: "_" }, { q: "facturacao" }, { q: "cimento talatona" }, { q: "cimento unitel" }, { q: "proposta anual" },
  { q: "urgente" }, { q: "alice" }, { q: "naoexiste" }, { q: "DL-" }, { q: "a" },
  { group: "RH" }, { issuedTo: "ana lúcia mendes" }, { issuedTo: "Ana  Lúcia Mendes" }, { issuedTo: NO_PERSON }, { issuedTo: "jose avila" },
  { validity: "expired" }, { validity: "expiring" }, { validity: "valid" }, { validity: "none" },
  { status: "attached" }, { status: "cancelled" }, { scope: "mine" }, { scope: "shared" }, { tag: "assinado" }, { tag: "Renovacao pendente" }, { tag: "urg" },
  { from: dayOffset(-3) }, { to: dayOffset(-3) }, { from: dayOffset(-5), to: dayOffset(-2) },
  { group: "RH", validity: "expiring", q: "ana" }, { scope: "mine", q: "proposta" },
];

describe("lista de documentos no SQL = regra em memória", () => {
  for (const [label, p, sector] of [["Alice (setor A)", "alice", () => secA], ["Bruno (setor B)", "bruno", () => secB], ["Carla (administradora)", "carla", () => secA]] as const) {
    test(`${label}: ${FILTERS.length} combinações de filtros`, async () => {
      const auth = who(p, sector());
      for (const f of FILTERS) {
        expect({ f, ids: await actual(auth, f) }).toEqual({ f, ids: await expected(auth, f) });
      }
    });
  }

  test("os resultados não são vazios por acaso (valores concretos)", async () => {
    const alice = who("alice", secA), bruno = who("bruno", secB), carla = who("carla", secA);
    expect((await actual(carla, {})).length).toBe(8);
    expect((await actual(alice, {})).length).toBe(6);   // não vê o contrato restrito do setor B
    expect((await actual(bruno, {})).length).toBe(7);   // só não vê a proposta restrita do setor A
    expect((await actual(alice, { q: "cimento talatona" })).length).toBe(1); // no texto, e partilhado com ela
    expect((await actual(carla, { q: "LÚCIA" })).length).toBe(2);
    expect((await actual(carla, { q: "facturacao" })).length).toBe(1);
    expect((await actual(carla, { q: "50%" })).length).toBe(1);
    expect((await actual(carla, { tag: "Renovacao pendente" })).length).toBe(1);
    expect((await actual(carla, { validity: "expiring" })).length).toBe(2);
    expect((await actual(alice, { scope: "shared" })).length).toBe(1);
  });

  test("página, total, mais recentes primeiro e categorias presentes", async () => {
    const auth = who("carla", secA);
    const p1 = await withTenant(orgId, (tx) => listDocumentsForApi(tx, auth, { tenantId: orgId, page: 1, limit: 4 }));
    const p2 = await withTenant(orgId, (tx) => listDocumentsForApi(tx, auth, { tenantId: orgId, page: 2, limit: 4 }));
    expect(p1.meta.total).toBe(8);
    expect(p1.data).toHaveLength(4);
    expect(p2.data).toHaveLength(4);
    const dates = [...p1.data, ...p2.data].map((d: { createdAt: Date }) => new Date(d.createdAt).getTime());
    expect(dates).toEqual([...dates].sort((a, b) => b - a));
    expect(p1.meta.categories.reduce((n: number, c: { count: number }) => n + c.count, 0)).toBe(8);
  });

  test("com identifierId devolve também os anexos; a outra organização nunca aparece", async () => {
    const auth = who("carla", secA);
    const all = await withTenant(orgId, (tx) => listDocumentsForApi(tx, auth, { tenantId: orgId, page: 1, limit: 500 }));
    const withAttachment = all.data.find((d: { filename: string }) => d.filename === "anexo.pdf")!;
    const byIdent = await withTenant(orgId, (tx) => listDocumentsForApi(tx, auth, { tenantId: orgId, identifierId: withAttachment.identifier!.id, page: 1, limit: 50 }));
    expect(byIdent.data.map((d: { kind: string }) => d.kind).sort()).toEqual(["attachment", "primary"]);
    expect(all.data.some((d: { identifier: { identifier: string } | null }) => d.identifier?.identifier.startsWith("DM-"))).toBe(false);
  });
});
