/** Assistente (P1 nº 14): página de cada excerto e histórico da pessoa. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { withTenant } from "../db/withTenant";
import {
  categories, documentVersions, documents, identifiers, organizations, plans, roles, sectors, userRoles, users,
} from "../db/schema";
import { hashPassword } from "../lib/password";
import {
  ask, clearAssistantHistory, listAssistantHistory, snippetAndPage,
} from "../services/assistant.service";

const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const password = "testpass123";
let orgId = "", planId = "", categoryId = "";
const author = { id: "", email: `hist-a-${tag}@test.com` };
const other = { id: "", email: `hist-b-${tag}@test.com` };

const authOf = (u: { id: string; email: string }) => ({ userId: u.id, tenantId: orgId, sectorId: null, email: u.email }) as any;

beforeAll(async () => {
  const [plan] = await db.insert(plans).values({
    name: `Hist ${tag}`, price: 0, maxUsers: 5, monthlyOnlineIdentifiers: 100, offlineBudgetPerMachine: 10,
  }).returning();
  planId = plan.id;
  const [org] = await db.insert(organizations).values({ name: `Hist ${tag}`, slug: `hist-${tag}`, identifierPrefix: "HT", planId }).returning();
  orgId = org.id;
  const hash = await hashPassword(password);
  await withTenant(orgId, async (tx) => {
    const [sector] = await tx.insert(sectors).values({ tenantId: orgId, name: "Geral", code: "GER" }).returning();
    const [role] = await tx.insert(roles).values({ tenantId: orgId, name: "SECTOR_TECHNICIAN" }).returning();
    const past = new Date(Date.now() - 60_000);
    for (const u of [author, other]) {
      const [row] = await tx.insert(users).values({
        tenantId: orgId, sectorId: sector.id, email: u.email, passwordHash: hash,
        fullName: `Pessoa ${u.id ? "B" : "A"}`, tokensValidAfter: past,
      }).returning();
      u.id = row.id;
      await tx.insert(userRoles).values({ userId: row.id, roleId: role.id });
    }
    const [cat] = await tx.insert(categories).values({
      id: `hist-cat-${tag}`, name: "Contratos", group: "juridico", prefix: `HT${tag.slice(-5).toUpperCase()}`,
    }).returning();
    categoryId = cat.id;
    const [ident] = await tx.insert(identifiers).values({
      tenantId: orgId, sectorId: sector.id, categoryId: cat.id, identifier: "HT-GER-2026-1209-001",
      sequence: 1, status: "attached", visibility: "public", createdBy: author.id,
    }).returning();
    const [doc] = await tx.insert(documents).values({ tenantId: orgId, identifierId: ident.id, kind: "primary", uploadedBy: author.id }).returning();
    await tx.insert(documentVersions).values({
      tenantId: orgId, documentId: doc.id, version: 1, filename: "contrato.pdf", mimeType: "application/pdf",
      filePath: "/tmp/hist.pdf", fileSize: 10, isCurrent: true, uploadedBy: author.id, textSource: "ocr",
      contentText: "Capa do processo sem dados.\fEste contrato de manutenção dos geradores vale até Dezembro.",
    });
  });
}, 30_000);

afterAll(async () => {
  await db.update(plans).set({ active: false }).where(eq(plans.id, planId));
});

describe("página do excerto", () => {
  test("conta as páginas separadas por \\f", () => {
    const text = "Primeira página.\fSegunda página com contrato.\fTerceira.";
    expect(snippetAndPage(text, ["contrato"]).page).toBe(2);
    expect(snippetAndPage(text, ["terceira"]).page).toBe(3);
    expect(snippetAndPage(text, ["primeira"]).page).toBe(1);
  });

  test("sem marcas de página, não inventa uma", () => {
    const text = "Um texto corrido sobre contratos, sem páginas.";
    expect(snippetAndPage(text, ["contrato"])).toEqual({ snippet: text, page: null });
  });

  test("o excerto não passa do tamanho e não tem lixo de controlo", () => {
    const text = `${"a".repeat(2000)} contrato`;
    const got = snippetAndPage(text, ["contrato"]);
    expect(got.snippet.length).toBeLessThanOrEqual(700);
    expect(got.page).toBeNull();
  });
});

describe("histórico do assistente", () => {
  test("guardar a pergunta com a página da fonte", async () => {
    const result = await withTenant(orgId, (tx) => ask(tx, authOf(author), "manutenção dos geradores", null, async () => null));
    expect(result.mode).toBe("search");
    expect(result.sources[0].page).toBe(2);

    const history = await withTenant(orgId, (tx) => listAssistantHistory(tx, authOf(author)));
    expect(history).toHaveLength(1);
    expect(history[0].question).toBe("manutenção dos geradores");
    expect(history[0].sources[0]).toMatchObject({ identifier: "HT-GER-2026-1209-001", page: 2 });
  });

  test("cada pessoa vê só o seu histórico", async () => {
    expect(await withTenant(orgId, (tx) => listAssistantHistory(tx, authOf(other)))).toHaveLength(0);
    await withTenant(orgId, (tx) => ask(tx, authOf(other), "contrato de manutenção", null, async () => null));
    expect(await withTenant(orgId, (tx) => listAssistantHistory(tx, authOf(other)))).toHaveLength(1);
    expect(await withTenant(orgId, (tx) => listAssistantHistory(tx, authOf(author)))).toHaveLength(1);
  });

  test("apagar o histórico é só para a própria pessoa", async () => {
    expect(await withTenant(orgId, (tx) => clearAssistantHistory(tx, authOf(author)))).toBe(1);
    expect(await withTenant(orgId, (tx) => listAssistantHistory(tx, authOf(author)))).toHaveLength(0);
    expect(await withTenant(orgId, (tx) => listAssistantHistory(tx, authOf(other)))).toHaveLength(1);
  });

  test("pergunta sem fontes também fica no histórico", async () => {
    const r = await withTenant(orgId, (tx) => ask(tx, authOf(author), "documentos sobre naves espaciais", null, async () => null));
    expect(r.sources).toHaveLength(0);
    const h = await withTenant(orgId, (tx) => listAssistantHistory(tx, authOf(author)));
    expect(h[0]).toMatchObject({ question: "documentos sobre naves espaciais", mode: "search", sources: [] });
    expect(categoryId).toBeTruthy();
  });
});
