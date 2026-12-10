/** Captura por e-mail (0055): caixas, regras, webhook, arquivo de anexos e deduplicação. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import Elysia from "elysia";
import { and, eq } from "drizzle-orm";
import { unlink } from "node:fs/promises";
import { db } from "../db";
import { withTenant } from "../db/withTenant";
import {
  categories, documentVersions, documents, emailCaptureAccounts, emailCaptureMessages, emailCaptureRules,
  identifiers, organizations, plans, roles, sectors, userRoles, users,
} from "../db/schema";
import { authMiddleware } from "../middleware/auth";
import { tenantMiddleware } from "../middleware/tenant";
import { authModule } from "../modules/auth.module";
import { emailCaptureModule, emailCaptureWebhookModule } from "../modules/email-capture.module";
import { hashPassword } from "../lib/password";
import { hashSecret, matchCaptureRule, parseCapturePayload } from "../services/email-capture.service";

const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const password = "testpass123";
const adminEmail = `ec-a-${tag}@test.com`;
let orgId = "", planId = "", categoryId = "", accountId = "", secret = "", token = "";

const app = new (Elysia as any)().use(authMiddleware).use(tenantMiddleware).use(authModule)
  .use(emailCaptureModule).use(emailCaptureWebhookModule);

async function call(path: string, opts: { method?: string; token?: string; json?: unknown; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  let body: BodyInit | undefined;
  if (opts.json !== undefined) { headers["content-type"] = "application/json"; body = JSON.stringify(opts.json); }
  const res = await app.handle(new Request(`http://localhost${path}`, { method: opts.method ?? "GET", headers, body }));
  return { status: res.status, json: await res.json().catch(() => null) };
}

const attachment = { filename: "fatura.txt", contentType: "text/plain", contentBase64: Buffer.from("Fatura 12/2026 - total 100").toString("base64") };
const inbound = (messageId: string, extra: Record<string, unknown> = {}) =>
  call(`/webhooks/email/${accountId}`, {
    method: "POST", headers: { "x-docid-email-secret": secret },
    json: { messageId, from: "Fornecedor <faturas@fornecedor.ao>", subject: "Fatura 12/2026", attachments: [attachment], ...extra },
  });

beforeAll(async () => {
  const [plan] = await db.insert(plans).values({
    name: `Captura ${tag}`, price: 0, maxUsers: 5, monthlyOnlineIdentifiers: 1000, offlineBudgetPerMachine: 10,
  }).returning();
  planId = plan.id;
  const [org] = await db.insert(organizations).values({ name: `Captura ${tag}`, slug: `ec-${tag}`, identifierPrefix: "EC", planId }).returning();
  orgId = org.id;
  const hash = await hashPassword(password);
  await withTenant(orgId, async (tx) => {
    const [sector] = await tx.insert(sectors).values({ tenantId: orgId, name: "Financeiro", code: "FIN" }).returning();
    const [admin] = await tx.insert(users).values({
      tenantId: orgId, sectorId: sector.id, email: adminEmail, passwordHash: hash, fullName: "Admin Captura",
      tokensValidAfter: new Date(Date.now() - 60_000),
    }).returning();
    const [role] = await tx.insert(roles).values({ tenantId: orgId, name: "ORG_ADMIN" }).returning();
    await tx.insert(userRoles).values({ userId: admin.id, roleId: role.id });
    const [cat] = await tx.insert(categories).values({
      id: `ec-cat-${tag}`, name: `Faturas ${tag}`, group: "financeiro", prefix: `EC${tag.slice(-5).toUpperCase()}`,
    }).returning();
    categoryId = cat.id;
  });
  token = (await call("/auth/login", { method: "POST", json: { email: adminEmail, password } })).json.data.token;
}, 30_000);

afterAll(async () => {
  const paths = await withTenant(orgId, (tx) => tx.select({ filePath: documentVersions.filePath }).from(documentVersions)
    .where(eq(documentVersions.tenantId, orgId)));
  for (const p of paths) await unlink(p.filePath).catch(() => {});
  await db.update(plans).set({ active: false }).where(eq(plans.id, planId));
});

describe("regras e corpo do webhook", () => {
  test("a regra com menor prioridade que casa com remetente e assunto ganha", () => {
    const rules = [
      { id: "b", senderContains: "fornecedor.ao", subjectContains: null, priority: 200 },
      { id: "a", senderContains: "fornecedor.ao", subjectContains: "fatura", priority: 10 },
      { id: "c", senderContains: "outro.ao", subjectContains: null, priority: 1 },
    ];
    expect(matchCaptureRule(rules, "Faturas@Fornecedor.ao", "Fatura 12/2026")?.id).toBe("a");
    expect(matchCaptureRule(rules, "x@y.ao", "Fatura")).toBeNull(); // "y.ao" não contém "outro.ao"
  });

  test("remetente tem de casar; assunto sem acentos não importa", () => {
    const rules = [{ id: "a", senderContains: "fornecedor.ao", subjectContains: "FATURA", priority: 1 }];
    expect(matchCaptureRule(rules, "faturas@fornecedor.ao", "fatura de dezembro")?.id).toBe("a");
    expect(matchCaptureRule(rules, "faturas@outro.ao", "fatura")).toBeNull();
    expect(matchCaptureRule([{ id: "s", senderContains: null, subjectContains: "recibo", priority: 1 }], "a@b.c", "RECIBO 4")).not.toBeNull();
  });

  test("o corpo é validado: messageId, remetente e base64", () => {
    expect((parseCapturePayload({}) as any).error.code).toBe("MISSING_MESSAGE_ID");
    expect((parseCapturePayload({ messageId: "m", from: "invalido" }) as any).error.code).toBe("INVALID_FROM");
    expect((parseCapturePayload({ messageId: "m", from: "a@b.co", attachments: [{ filename: "x", contentBase64: "@@@" }] }) as any).error.code).toBe("INVALID_ATTACHMENT");
    const ok = parseCapturePayload({ messageId: "m", from: "Faturas <A@B.CO>", attachments: [attachment] });
    expect("error" in ok).toBe(false);
    expect((ok as any).from).toBe("a@b.co");
    expect((ok as any).attachments[0].filename).toBe("fatura.txt");
  });
});

describe("caixa e captura", () => {
  test("o administrador cria a caixa e recebe o segredo uma só vez", async () => {
    const r = await call("/email-capture/accounts", {
      method: "POST", token,
      json: { name: "Faturas", address: `faturas-${tag}@empresa.ao`, defaultCategoryId: categoryId },
    });
    expect(r.status).toBe(200);
    expect(r.json.data.secret.startsWith("emc_")).toBe(true);
    accountId = r.json.data.account.id;
    secret = r.json.data.secret;

    const [row] = await withTenant(orgId, (tx) => tx.select().from(emailCaptureAccounts).where(eq(emailCaptureAccounts.id, accountId)));
    expect(row.secretHash).toBe(hashSecret(secret));
    expect(row.secretHash).not.toContain(secret);
  });

  test("a regra manda o remetente para a categoria certa", async () => {
    const r = await call("/email-capture/rules", {
      method: "POST", token,
      json: { accountId, name: "Fornecedores", senderContains: "fornecedor.ao", categoryId, priority: 10 },
    });
    expect(r.status).toBe(200);
    const [row] = await withTenant(orgId, (tx) => tx.select().from(emailCaptureRules).where(eq(emailCaptureRules.id, r.json.data.id)));
    expect(row.categoryId).toBe(categoryId);
  });

  test("segredo errado não entra", async () => {
    const r = await call(`/webhooks/email/${accountId}`, {
      method: "POST", headers: { "x-docid-email-secret": "emc_errado" },
      json: { messageId: "m1", from: "a@fornecedor.ao", attachments: [attachment] },
    });
    expect(r.status).toBe(401);
  });

  test("o primeiro e-mail arquiva o anexo como documento novo", async () => {
    const r = await inbound(`msg-${tag}-1`);
    expect(r.status).toBe(200);
    expect(r.json.data).toMatchObject({ duplicate: false, archived: 1 });

    const [msg] = await withTenant(orgId, (tx) => tx.select().from(emailCaptureMessages)
      .where(and(eq(emailCaptureMessages.tenantId, orgId), eq(emailCaptureMessages.messageId, `msg-${tag}-1`))));
    expect(msg.status).toBe("archived");
    expect(msg.attachments).toBe(1);

    const ids = await withTenant(orgId, (tx) => tx.select().from(identifiers).where(eq(identifiers.tenantId, orgId)));
    expect(ids).toHaveLength(1);
    expect(ids[0].externalSystem).toBe("email");
    expect(ids[0].externalRef).toBe(`msg-${tag}-1#0`);
    const docs = await withTenant(orgId, (tx) => tx.select().from(documents).where(eq(documents.tenantId, orgId)));
    expect(docs).toHaveLength(1);
  });

  test("o mesmo e-mail outra vez não duplica nada", async () => {
    const r = await inbound(`msg-${tag}-1`);
    expect(r.json.data).toMatchObject({ duplicate: true, archived: 0 });
    const ids = await withTenant(orgId, (tx) => tx.select().from(identifiers).where(eq(identifiers.tenantId, orgId)));
    expect(ids).toHaveLength(1);
  });

  test("e-mail que não casa com nenhuma regra fica ignorado", async () => {
    await withTenant(orgId, (tx) => tx.update(emailCaptureAccounts).set({ defaultCategoryId: null }).where(eq(emailCaptureAccounts.id, accountId)));
    const r = await inbound(`msg-${tag}-2`, { from: "desconhecido@outro.ao", subject: "Publicidade" });
    expect(r.status).toBe(200);
    expect(r.json.data.archived).toBe(0);
    const [msg] = await withTenant(orgId, (tx) => tx.select().from(emailCaptureMessages)
      .where(eq(emailCaptureMessages.messageId, `msg-${tag}-2`)));
    expect(msg.status).toBe("ignored");
  });

  test("sem segredo, a caixa activa não pode ser adivinhada", async () => {
    const r = await call(`/webhooks/email/00000000-0000-0000-0000-000000000000`, {
      method: "POST", headers: { "x-docid-email-secret": "x" }, json: { messageId: "x", from: "a@b.co" },
    });
    expect(r.status).toBe(401);
  });
});

describe("ampliação (task 15)", () => {
  test("e-mail cujo assunto contém o identificador cria nova versão", async () => {
    const ids = await withTenant(orgId, (tx) => tx.select().from(identifiers).where(eq(identifiers.tenantId, orgId)));
    const code = ids[0].identifier;
    const beforeVersions = await withTenant(orgId, (tx) => tx.select().from(documentVersions).where(eq(documentVersions.tenantId, orgId)));
    const r = await call(`/webhooks/email/${accountId}`, {
      method: "POST", headers: { "x-docid-email-secret": secret },
      json: { messageId: `msg-${tag}-v`, from: "Fornecedor <faturas@fornecedor.ao>", subject: `Re: ${code}`, attachments: [attachment] },
    });
    expect(r.status).toBe(200);
    expect(r.json.data).toMatchObject({ duplicate: false, archived: 1, action: "new_version" });
    const afterVersions = await withTenant(orgId, (tx) => tx.select().from(documentVersions).where(eq(documentVersions.tenantId, orgId)));
    expect(afterVersions.length).toBe(beforeVersions.length + 1);
    const [msg] = await withTenant(orgId, (tx) => tx.select().from(emailCaptureMessages).where(eq(emailCaptureMessages.messageId, `msg-${tag}-v`)));
    expect(msg.resolvedIdentifier).toBe(code);
    expect(msg.action).toBe("new_version");
    // número de documentos não aumenta
    const docs = await withTenant(orgId, (tx) => tx.select().from(documents).where(eq(documents.tenantId, orgId)));
    expect(docs).toHaveLength(1);
  });

  test("autoReply pode ser activado na caixa", async () => {
    const r = await call(`/email-capture/accounts/${accountId}`, { method: "PATCH", token, json: { autoReply: true } });
    expect(r.status).toBe(200);
    const [row] = await withTenant(orgId, (tx) => tx.select().from(emailCaptureAccounts).where(eq(emailCaptureAccounts.id, accountId)));
    expect(row.autoReply).toBe(true);
  });
});
