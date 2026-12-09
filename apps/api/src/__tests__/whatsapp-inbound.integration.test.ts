/** Documentos por WhatsApp (0056): extracção do payload, remetente verificado e arquivo. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { unlink } from "node:fs/promises";
import { db } from "../db";
import { withTenant } from "../db/withTenant";
import {
  categories, documentVersions, documents, identifiers, organizations, plans, sectors, users, whatsappInboundDocuments,
} from "../db/schema";
import { hashPassword } from "../lib/password";
import {
  captureInboundDocument, extractInboundDocuments, findSenderByPhone,
} from "../services/whatsapp-inbound.service";

const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
let orgId = "", planId = "", categoryId = "", userId = "";
// Número angolano válido: +244 9XX XXX XXX (o normalizePhone recusa outro formato).
const phone = `+2449${(BigInt(parseInt(tag, 36)) % 100_000_000n).toString().padStart(8, "0")}`;

const payload = (from: string, id = "wamid.1") => ({
  entry: [{ changes: [{ value: { messages: [{
    id, from, type: "document",
    document: { id: "media-1", mime_type: "application/pdf", filename: "contrato.pdf", caption: "Contrato assinado" },
  }] } }] }],
});

beforeAll(async () => {
  const [plan] = await db.insert(plans).values({
    name: `WhatsIn ${tag}`, price: 0, maxUsers: 5, monthlyOnlineIdentifiers: 100, offlineBudgetPerMachine: 10,
  }).returning();
  planId = plan.id;
  const [org] = await db.insert(organizations).values({ name: `WhatsIn ${tag}`, slug: `wi-${tag}`, identifierPrefix: "WI", planId }).returning();
  orgId = org.id;
  const hash = await hashPassword("testpass123");
  await withTenant(orgId, async (tx) => {
    const [sector] = await tx.insert(sectors).values({ tenantId: orgId, name: "Geral", code: "GER" }).returning();
    const [user] = await tx.insert(users).values({
      tenantId: orgId, sectorId: sector.id, email: `wi-${tag}@test.com`, passwordHash: hash, fullName: "Pessoa WhatsApp",
      whatsappPhone: phone, whatsappVerifiedAt: new Date(), whatsappOptInAt: new Date(),
    }).returning();
    userId = user.id;
    const [cat] = await tx.insert(categories).values({
      id: `wi-cat-${tag}`, name: `Digitalizados ${tag}`, group: "geral", prefix: `WI${tag.slice(-5).toUpperCase()}`,
    }).returning();
    categoryId = cat.id;
    await tx.update(organizations).set({ whatsappInboundCategoryId: cat.id }).where(eq(organizations.id, orgId));
  });
});

afterAll(async () => {
  const paths = await withTenant(orgId, (tx) => tx.select({ filePath: documentVersions.filePath })
    .from(documentVersions).where(eq(documentVersions.tenantId, orgId)));
  for (const p of paths) await unlink(p.filePath).catch(() => {});
  await db.update(plans).set({ active: false }).where(eq(plans.id, planId));
});

describe("payload da Meta", () => {
  test("só mensagens do tipo documento com número válido entram", () => {
    const items = extractInboundDocuments(payload("244923111222"));
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ mediaId: "media-1", filename: "contrato.pdf", mimeType: "application/pdf" });
    expect(extractInboundDocuments({ entry: [{ changes: [{ value: { messages: [{ id: "x", from: "244923", type: "text", text: { body: "olá" } }] } }] }] })).toHaveLength(0);
  });

  test("o remetente é procurado pelo número verificado", async () => {
    expect(await findSenderByPhone(phone)).toMatchObject({ userId, tenantId: orgId });
    expect(await findSenderByPhone("+244900000000")).toBeNull();
  });
});

describe("arquivo", () => {
  const fakeDownload = async () => ({ bytes: Buffer.from("conteudo do contrato"), mimeType: "application/pdf" });

  test("um documento é arquivado com identificador novo", async () => {
    const item = extractInboundDocuments(payload(phone.replace("+", ""), `wamid.${tag}.1`))[0];
    const r = await captureInboundDocument(item, fakeDownload);
    expect(r.status).toBe("archived");
    expect(r.identifier).toMatch(/^WI-/);

    const ids = await withTenant(orgId, (tx) => tx.select().from(identifiers).where(eq(identifiers.tenantId, orgId)));
    expect(ids).toHaveLength(1);
    expect(ids[0].externalSystem).toBe("whatsapp");
    expect(ids[0].categoryId).toBe(categoryId);
    const docs = await withTenant(orgId, (tx) => tx.select().from(documents).where(eq(documents.tenantId, orgId)));
    expect(docs).toHaveLength(1);

    const [row] = await withTenant(orgId, (tx) => tx.select().from(whatsappInboundDocuments)
      .where(eq(whatsappInboundDocuments.tenantId, orgId)));
    expect(row).toMatchObject({ status: "archived", userId, identifier: r.identifier });
  });

  test("a mesma mensagem não entra duas vezes", async () => {
    const item = extractInboundDocuments(payload(phone.replace("+", ""), `wamid.${tag}.1`))[0];
    const r = await captureInboundDocument(item, fakeDownload);
    expect(r.status).toBe("ignored");
    expect(await withTenant(orgId, (tx) => tx.select().from(identifiers).where(eq(identifiers.tenantId, orgId)))).toHaveLength(1);
  });

  test("número não verificado é ignorado sem abrir transacção", async () => {
    const item = extractInboundDocuments(payload("244999888777", `wamid.${tag}.2`))[0];
    const r = await captureInboundDocument(item, fakeDownload);
    expect(r.status).toBe("ignored");
    expect(r.error).toContain("não verificado");
  });

  test("sem categoria configurada fica ignorado com motivo", async () => {
    await withTenant(orgId, (tx) => tx.update(organizations).set({ whatsappInboundCategoryId: null }).where(eq(organizations.id, orgId)));
    const item = extractInboundDocuments(payload(phone.replace("+", ""), `wamid.${tag}.3`))[0];
    const r = await captureInboundDocument(item, fakeDownload);
    expect(r).toMatchObject({ status: "ignored", error: "categoria por configurar" });
    const [row] = await withTenant(orgId, (tx) => tx.select().from(whatsappInboundDocuments)
      .where(and(eq(whatsappInboundDocuments.tenantId, orgId), eq(whatsappInboundDocuments.waMessageId, `wamid.${tag}.3`))));
    expect(row.status).toBe("ignored");
  });

  test("falha a descarregar fica registada como erro", async () => {
    await withTenant(orgId, (tx) => tx.update(organizations).set({ whatsappInboundCategoryId: categoryId }).where(eq(organizations.id, orgId)));
    const item = extractInboundDocuments(payload(phone.replace("+", ""), `wamid.${tag}.4`))[0];
    const r = await captureInboundDocument(item, async () => { throw new Error("Graph API recusou o ficheiro (404)."); });
    expect(r.status).toBe("error");
    const [row] = await withTenant(orgId, (tx) => tx.select().from(whatsappInboundDocuments)
      .where(eq(whatsappInboundDocuments.waMessageId, `wamid.${tag}.4`)));
    expect(row.error).toContain("404");
  });
});
