import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import Elysia from "elysia";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "../db";
import { withTenant } from "../db/withTenant";
import { categories, documentComments, documents, emailLogs, emailReplyMessages, identifiers, organizations, plans, roles, sectors, userRoles, users } from "../db/schema";
import { authMiddleware } from "../middleware/auth";
import { tenantMiddleware } from "../middleware/tenant";
import { authModule } from "../modules/auth.module";
import { documentsModule } from "../modules/documents.module";
import { emailReplyWebhookModule } from "../modules/email-reply.module";
import { hashPassword } from "../lib/password";
import { attachDocument } from "../services/attachment.service";
import { generateIdentifier } from "../services/identifier.service";
import type { AuthPayload } from "../middleware/auth";

const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const password = "testpass123";
const adminEmail = `dc-a-${tag}@test.com`;
const recipientEmail = `dc-r-${tag}@test.com`;
let orgId = "", sectorId = "", adminId = "", recipientId = "", documentId = "", identifierCode = "", messageId = "";

const app = new (Elysia as any)().use(authMiddleware).use(tenantMiddleware).use(authModule)
  .use(documentsModule).use(emailReplyWebhookModule);

async function call(path: string, opts: { method?: string; token?: string; json?: unknown; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  let body: BodyInit | undefined;
  if (opts.json !== undefined) { headers["content-type"] = "application/json"; body = JSON.stringify(opts.json); }
  const res = await app.handle(new Request(`http://localhost${path}`, { method: opts.method ?? "GET", headers, body }));
  return { status: res.status, json: await res.json().catch(() => null) };
}

beforeAll(async () => {
  const [plan] = await db.select().from(plans).where(eq(plans.isFree, true)).limit(1);
  const [org] = await db.insert(organizations).values({ name: `DC ${tag}`, slug: `dc-${tag}`, identifierPrefix: "DC", planId: plan.id }).returning();
  orgId = org.id;
  const hash = await hashPassword(password);
  const [adminRole] = await db.select().from(roles).where(and(eq(roles.name, "ORG_ADMIN"), isNull(roles.tenantId))).limit(1);
  await withTenant(orgId, async (tx) => {
    const [s] = await tx.insert(sectors).values({ tenantId: orgId, name: "S", code: "SS" }).returning();
    sectorId = s.id;
    const [admin] = await tx.insert(users).values({ tenantId: orgId, sectorId, email: adminEmail, passwordHash: hash, fullName: "Admin DC", tokensValidAfter: new Date(Date.now() - 60_000) }).returning();
    const [recipient] = await tx.insert(users).values({ tenantId: orgId, sectorId, email: recipientEmail, passwordHash: hash, fullName: "Recipient DC", tokensValidAfter: new Date(Date.now() - 60_000) }).returning();
    adminId = admin.id; recipientId = recipient.id;
    await tx.insert(userRoles).values({ userId: admin.id, roleId: adminRole.id });
    // categoria PROP existe no seed? usar uma categoria existente
  });
  // gerar identificador + documento
  const auth: AuthPayload = { userId: adminId, tenantId: orgId, sectorId, roles: ["ORG_ADMIN"] };
  await withTenant(orgId, async (tx) => {
    const gen: any = await generateIdentifier(tx, auth, { categoryId: "PROP", origin: "digital", sectorId }, "ip");
    identifierCode = gen.identifier;
    const file = new File(["doc content"], "doc.txt", { type: "text/plain" });
    const res: any = await attachDocument(tx, auth, { identifier: identifierCode, file, uploadSource: "manual" }, "ip");
    documentId = res.document.id;
  });
  // email_log de partilha para resolver por message_id
  messageId = `msg-${tag}`;
  await withTenant(orgId, async (tx) => {
    await tx.insert(emailLogs).values({
      tenantId: orgId, eventType: "document_shared", recipientEmail: recipientEmail,
      recipientUserId: recipientId, documentId, subject: "partilha", templateData: {},
      messageId, status: "sent",
    });
  });
}, 60_000);

afterAll(async () => {
  await db.update(plans).set({ active: false }).where(eq(plans.id, (await db.select().from(plans).where(eq(plans.isFree, true)).limit(1))[0].id)).catch(() => {});
});

describe("comentários por app", () => {
  let adminToken = "";
  beforeAll(async () => {
    adminToken = (await call("/auth/login", { method: "POST", json: { email: adminEmail, password } })).json.data.token;
  });

  test("adicionar comentário cria registo", async () => {
    const r = await call(`/documents/${documentId}/comments`, { method: "POST", token: adminToken, json: { body: "Olá comentário" } });
    expect(r.status).toBe(200);
    expect(r.json.data.body).toBe("Olá comentário");
    expect(r.json.data.source).toBe("app");
  });

  test("listar devolve o comentário", async () => {
    const r = await call(`/documents/${documentId}/comments`, { token: adminToken });
    expect(r.status).toBe(200);
    expect(Array.isArray(r.json.data)).toBe(true);
    expect(r.json.data.length).toBeGreaterThanOrEqual(1);
  });

  test("texto demasiado longo é truncado a 4000", async () => {
    const long = "a".repeat(5000);
    const r = await call(`/documents/${documentId}/comments`, { method: "POST", token: adminToken, json: { body: long } });
    expect(r.status).toBe(200);
    expect(r.json.data.body.length).toBe(4000);
  });
});

describe("comentários por e-mail", () => {
  test("remetente correcto cria comentário e regista evento", async () => {
    const r = await call("/webhooks/email-reply", { method: "POST", json: { inReplyTo: messageId, from: recipientEmail, text: "Resposta por e-mail" } });
    expect(r.status).toBe(200);
    expect(r.json.data.processed).toBe(true);
    const comments = await withTenant(orgId, (tx) => tx.select().from(documentComments).where(eq(documentComments.documentId, documentId)));
    const emailOne = comments.find((c) => c.source === "email");
    expect(emailOne).toBeTruthy();
    expect(emailOne!.body).toBe("Resposta por e-mail");
    const replies = await withTenant(orgId, (tx) => tx.select().from(emailReplyMessages).where(eq(emailReplyMessages.messageId, messageId)));
    expect(replies.length).toBe(1);
    expect(replies[0].status).toBe("processed");
  });

  test("remetente errado é ignorado e não cria comentário", async () => {
    const newMsg = `msg2-${tag}`;
    await withTenant(orgId, (tx) => tx.insert(emailLogs).values({
      tenantId: orgId, eventType: "document_shared", recipientEmail: recipientEmail,
      recipientUserId: recipientId, documentId, subject: "partilha", templateData: {},
      messageId: newMsg, status: "sent",
    }));
    const before = await withTenant(orgId, (tx) => tx.select().from(documentComments).where(eq(documentComments.documentId, documentId)));
    const r = await call("/webhooks/email-reply", { method: "POST", json: { inReplyTo: newMsg, from: "outro@test.com", text: "spam" } });
    expect(r.status).toBe(200);
    expect(r.json.data.ignored).toBe(true);
    const after = await withTenant(orgId, (tx) => tx.select().from(documentComments).where(eq(documentComments.documentId, documentId)));
    expect(after.length).toBe(before.length);
  });

  test("e-mail que não é partilha é ignorado", async () => {
    const m = `msg3-${tag}`;
    await withTenant(orgId, (tx) => tx.insert(emailLogs).values({
      tenantId: orgId, eventType: "document_approved", recipientEmail: recipientEmail,
      recipientUserId: recipientId, documentId, subject: "aprovado", templateData: {},
      messageId: m, status: "sent",
    }));
    const r = await call("/webhooks/email-reply", { method: "POST", json: { inReplyTo: m, from: recipientEmail, text: "x" } });
    expect(r.status).toBe(200);
    expect(r.json.data.ignored).toBe(true);
  });

  test("mesma resposta não duplica comentário (dedupe)", async () => {
    const before = await withTenant(orgId, (tx) => tx.select().from(documentComments).where(eq(documentComments.documentId, documentId)));
    const r = await call("/webhooks/email-reply", { method: "POST", json: { inReplyTo: messageId, from: recipientEmail, text: "duplicado" } });
    expect(r.status).toBe(200);
    const after = await withTenant(orgId, (tx) => tx.select().from(documentComments).where(eq(documentComments.documentId, documentId)));
    expect(after.length).toBe(before.length);
  });
});

// cleanup
afterAll(async () => {
  // leave db; temp db dropped manually
});