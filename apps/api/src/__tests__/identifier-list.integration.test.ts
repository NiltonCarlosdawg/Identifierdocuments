/** Listagem de identificadores no SQL: visibilidade, pesquisa, contagem e página (antes: tudo em memória). */
import { beforeAll, describe, expect, test } from "bun:test";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "../db";
import { withTenant } from "../db/withTenant";
import { categories, documents, documentShares, identifiers, organizations, plans, roles, sectors, userRoles, users } from "../db/schema";
import { listIdentifiers } from "../services/identifier.service";
import { likePattern } from "../lib/like";

const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
let orgId = "", secA = "", secB = "", alice = "", bruno = "", carla = "";
const memberA = () => ({ userId: alice, tenantId: orgId, sectorId: secA, roles: [] as string[] });

beforeAll(async () => {
  const [plan] = await db.select().from(plans).where(eq(plans.isFree, true)).limit(1);
  const [org] = await db.insert(organizations).values({ name: `IL ${tag}`, slug: `il-${tag}`, identifierPrefix: "IL", planId: plan.id }).returning();
  orgId = org.id;
  const [cat] = await db.select().from(categories).limit(1);
  await withTenant(orgId, async (tx) => {
    const [a] = await tx.insert(sectors).values({ tenantId: orgId, name: "A", code: "SA" }).returning();
    const [b] = await tx.insert(sectors).values({ tenantId: orgId, name: "B", code: "SB" }).returning();
    secA = a.id; secB = b.id;
    const [ua] = await tx.insert(users).values({ tenantId: orgId, sectorId: secA, email: `il-a-${tag}@t.com`, passwordHash: "x", fullName: "Alice" }).returning();
    const [ub] = await tx.insert(users).values({ tenantId: orgId, sectorId: secB, email: `il-b-${tag}@t.com`, passwordHash: "x", fullName: "Bruno" }).returning();
    alice = ua.id; bruno = ub.id;
    const [uc] = await tx.insert(users).values({ tenantId: orgId, sectorId: secA, email: `il-c-${tag}@t.com`, passwordHash: "x", fullName: "Carla" }).returning();
    carla = uc.id;
    const [adminRole] = await tx.select().from(roles).where(and(eq(roles.name, "ORG_ADMIN"), isNull(roles.tenantId))).limit(1);
    await tx.insert(userRoles).values({ userId: carla, roleId: adminRole.id });
    const mk = (n: number, o: Partial<typeof identifiers.$inferInsert>) => ({
      tenantId: orgId, sectorId: secB, categoryId: cat.id, identifier: `IL-${cat.id}-2026-1202-${String(n).padStart(3, "0")}`,
      sequence: n, status: "active" as const, createdBy: bruno, createdAt: new Date(Date.now() - n * 1000), ...o,
    });
    const rows = await tx.insert(identifiers).values([
      mk(1, { visibility: "public", issuedTo: "Sonangol 50% desconto" }),
      mk(2, { visibility: "sector_only" }),                                  // outro setor: Alice não vê
      mk(3, { visibility: "sector_only", sectorId: secA }),                   // setor da Alice
      mk(4, { visibility: "sector_only", createdBy: alice }),                 // criado pela Alice
      mk(5, { visibility: "sector_only", counterpartyNif: "5000123456" }),    // partilhado com a Alice
      ...Array.from({ length: 30 }, (_, i) => mk(10 + i, { visibility: "public" })),
    ]).returning();
    const shared = rows.find(r => r.sequence === 5)!;
    const [doc] = await tx.insert(documents).values({ tenantId: orgId, identifierId: shared.id, uploadedBy: bruno, filename: "x.pdf", sectorId: secB } as any).returning();
    await tx.insert(documentShares).values({ tenantId: orgId, documentId: doc.id, sharedWithUserId: alice, sharedBy: bruno, status: "active" } as any);
  });
});

const seqs = (r: { data: { sequence: number }[] }) => r.data.map(x => x.sequence);

describe("listIdentifiers", () => {
  test("membro: público, do seu setor, criado por si e partilhado; não os restritos de outro setor", async () => {
    const r = await withTenant(orgId, (tx) => listIdentifiers(tx, memberA(), { limit: 100 }));
    expect(r.meta.total).toBe(34);
    expect(seqs(r)).toEqual(expect.arrayContaining([1, 3, 4, 5]));
    expect(seqs(r)).not.toContain(2);
    expect(r.data.every(x => !x.restricted)).toBe(true);
  });

  test("administrador vê todos; os restritos de outro setor marcados", async () => {
    const r = await withTenant(orgId, (tx) => listIdentifiers(tx, { userId: carla, tenantId: orgId, sectorId: secA, roles: ["ORG_ADMIN"] }, { limit: 100 }));
    expect(r.meta.total).toBe(35);
    expect(r.data.find(x => x.sequence === 2)?.restricted).toBe(true);
    expect(r.data.find(x => x.sequence === 3)?.restricted).toBe(false);
  });

  test("página e total corretos, mais recentes primeiro", async () => {
    const p1 = await withTenant(orgId, (tx) => listIdentifiers(tx, memberA(), { page: 1, limit: 20 }));
    const p2 = await withTenant(orgId, (tx) => listIdentifiers(tx, memberA(), { page: 2, limit: 20 }));
    expect(p1.meta.total).toBe(34);
    expect(p1.data).toHaveLength(20);
    expect(p2.data).toHaveLength(14);
    expect(seqs(p1)[0]).toBe(1);
    expect(new Set([...seqs(p1), ...seqs(p2)]).size).toBe(34);
  });

  test("pesquisa no identificador, destinatário e NIF; % é procurado à letra", async () => {
    const byNif = await withTenant(orgId, (tx) => listIdentifiers(tx, memberA(), { q: "5000123" }));
    expect(seqs(byNif)).toEqual([5]);
    const byCode = await withTenant(orgId, (tx) => listIdentifiers(tx, memberA(), { q: "1202-003" }));
    expect(seqs(byCode)).toEqual([3]);
    const pct = await withTenant(orgId, (tx) => listIdentifiers(tx, memberA(), { q: "50%" }));
    expect(seqs(pct)).toEqual([1]);
    const onlyPct = await withTenant(orgId, (tx) => listIdentifiers(tx, memberA(), { q: "%" }));
    expect(seqs(onlyPct)).toEqual([1]); // "%" à letra: só o destinatário com "50%", não todos
  });
});

describe("likePattern", () => {
  test("escapa os caracteres especiais do LIKE", () => {
    expect(likePattern(" 50%_x\\ ")).toBe("%50\\%\\_x\\\\%");
  });
});

describe("exportIdentifiersCsv", () => {
  test("exporta os mesmos identificadores que a lista mostra, com a pesquisa", async () => {
    const { exportIdentifiersCsv } = await import("../services/identifier.service");
    const all = await withTenant(orgId, (tx) => exportIdentifiersCsv(tx, memberA(), {}));
    expect(all.rows).toBe(34); // os mesmos que listIdentifiers dá à Alice
    expect(all.csv.startsWith("﻿Identificador,Categoria,Estado")).toBe(true);
    expect(all.csv).not.toContain("-002,"); // restrito de outro setor
    const byNif = await withTenant(orgId, (tx) => exportIdentifiersCsv(tx, memberA(), { q: "5000123" }));
    expect(byNif.rows).toBe(1);
    expect(byNif.csv).toContain("5000123456");
  });
});

describe("csvCell", () => {
  test("aspas quando precisa e proteção contra fórmulas", async () => {
    const { csvCell } = await import("../lib/csv");
    expect(csvCell('Sonangol, "SA"')).toBe('"Sonangol, ""SA"""');
    expect(csvCell("=HYPERLINK(\"x\")")).toBe('"\'=HYPERLINK(""x"")"');
    expect(csvCell("-5")).toBe("'-5");
    expect(csvCell(null)).toBe("");
  });
});
