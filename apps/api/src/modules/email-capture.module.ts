import Elysia from "elysia";
import { Type as t } from "@sinclair/typebox";
import { requireAuth } from "../middleware/auth";
import { withTenant } from "../db/withTenant";
import { checkRateLimit } from "../middleware/rateLimit";
import { getClientIp } from "../lib/ip";
import { safeError } from "../lib/errors";
import {
  captureEmail, createEmailCaptureAccount, createEmailCaptureRule, findCaptureAccount, listEmailCaptureAccounts,
  listEmailCaptureMessages, listEmailCaptureRules, parseCapturePayload, updateEmailCaptureAccount,
} from "../services/email-capture.service";

/** Gestão das caixas de captura de e-mail (0055). */
export const emailCaptureModule = new (Elysia as any)({ prefix: "/email-capture" })
  .use(requireAuth())

  .get("/accounts", async ({ tenantId }: any) =>
    withTenant(tenantId, async (tx) => ({ data: await listEmailCaptureAccounts(tx, tenantId) })),
    { detail: { summary: "Caixas de captura de e-mail", tags: ["Captura por e-mail"] } })

  .post("/accounts", async ({ tenantId, auth, body, set, clientIp }: any) => {
    try {
      const r = await withTenant(tenantId, (tx) => createEmailCaptureAccount(tx, auth!, tenantId, body, clientIp));
      if ("error" in r) { set.status = r.httpStatus; return { error: r.error }; }
      // O segredo mostra-se só agora: guarde-o no fornecedor de e-mail.
      return { data: { account: r.account, secret: r.secret } };
    } catch (err) {
      set.status = 400;
      return { error: { code: "EMAIL_CAPTURE_ERROR", message: safeError(err) } };
    }
  }, {
    body: t.Object({
      name: t.String({ minLength: 1, maxLength: 120 }),
      address: t.String({ minLength: 3, maxLength: 200 }),
      defaultCategoryId: t.Optional(t.String()),
      defaultSectorId: t.Optional(t.String()),
      autoReply: t.Optional(t.Boolean()),
    }),
    detail: { summary: "Criar caixa de captura", tags: ["Captura por e-mail"] },
  })

  .patch("/accounts/:id", async ({ tenantId, auth, params, body, set }: any) => {
    const r = await withTenant(tenantId, (tx) => updateEmailCaptureAccount(tx, auth!, tenantId, params.id, body));
    if ("error" in r) { set.status = r.httpStatus; return { error: r.error }; }
    return { data: r };
  }, {
    params: t.Object({ id: t.String() }),
    body: t.Object({ active: t.Optional(t.Boolean()), name: t.Optional(t.String({ maxLength: 120 })), autoReply: t.Optional(t.Boolean()) }),
    detail: { summary: "Activar/desactivar caixa", tags: ["Captura por e-mail"] },
  })

  .get("/rules", async ({ tenantId }: any) =>
    withTenant(tenantId, async (tx) => ({ data: await listEmailCaptureRules(tx, tenantId) })),
    { detail: { summary: "Regras de captura", tags: ["Captura por e-mail"] } })

  .post("/rules", async ({ tenantId, auth, body, set, clientIp }: any) => {
    const r = await withTenant(tenantId, (tx) => createEmailCaptureRule(tx, auth!, tenantId, body, clientIp));
    if ("error" in r) { set.status = r.httpStatus; return { error: r.error }; }
    return { data: r };
  }, {
    body: t.Object({
      accountId: t.String(),
      name: t.String({ minLength: 1, maxLength: 120 }),
      senderContains: t.Optional(t.String({ maxLength: 120 })),
      subjectContains: t.Optional(t.String({ maxLength: 120 })),
      categoryId: t.String(),
      sectorId: t.Optional(t.String()),
      priority: t.Optional(t.Integer({ minimum: 1, maximum: 999 })),
    }),
    detail: { summary: "Criar regra de captura", tags: ["Captura por e-mail"] },
  })

  .get("/messages", async ({ tenantId }: any) =>
    withTenant(tenantId, async (tx) => ({ data: await listEmailCaptureMessages(tx, tenantId) })),
    { detail: { summary: "E-mails recebidos", tags: ["Captura por e-mail"] } });

/**
 * Webhook público: o fornecedor de e-mail entrega o e-mail já em JSON. Autentica pelo segredo da
 * caixa (cabeçalho x-docid-email-secret), não por sessão.
 */
export const emailCaptureWebhookModule = new (Elysia as any)({ prefix: "/webhooks/email" })
  .post("/:accountId", async ({ params, body, request, set }: any) => {
    const ip = getClientIp(request);
    if (!(await checkRateLimit(`email-capture:${ip}`, 60, 60_000))) {
      set.status = 429;
      return { error: { code: "RATE_LIMITED", message: "Demasiados e-mails seguidos." } };
    }
    const secret = request.headers.get("x-docid-email-secret") ?? "";
    const account = await findCaptureAccount(params.accountId, secret);
    if (!account) { set.status = 401; return { error: { code: "UNAUTHORIZED", message: "Caixa ou segredo inválidos." } }; }

    const payload = parseCapturePayload(body);
    if ("error" in payload) { set.status = payload.httpStatus; return { error: payload.error }; }

    const result = await withTenant(account.tenantId, (tx) => captureEmail(tx, account, payload, ip));
    return { data: result };
  }, {
    body: t.Object({
      messageId: t.String({ minLength: 1, maxLength: 300 }),
      from: t.String({ minLength: 3, maxLength: 320 }),
      subject: t.Optional(t.String({ maxLength: 300 })),
      receivedAt: t.Optional(t.String({ maxLength: 40 })),
      attachments: t.Optional(t.Array(t.Object({
        filename: t.Optional(t.String({ maxLength: 200 })),
        contentType: t.Optional(t.String({ maxLength: 120 })),
        contentBase64: t.String({ maxLength: 21_000_000 }),
      }), { maxItems: 10 })),
    }),
    detail: { summary: "Receber um e-mail (fornecedor de e-mail)", tags: ["Público"] },
  });
