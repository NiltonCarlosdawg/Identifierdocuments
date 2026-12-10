import Elysia from "elysia";
import { Type as t } from "@sinclair/typebox";
import { and, eq, sql } from "drizzle-orm";
import { db } from "../db";
import { withTenant } from "../db/withTenant";
import { documents, emailReplyMessages, users } from "../db/schema";
import { checkRateLimit } from "../middleware/rateLimit";
import { getClientIp } from "../lib/ip";
import { safeError } from "../lib/errors";
import { addComment } from "../services/document-comment.service";

export const emailReplyWebhookModule = new (Elysia as any)({ prefix: "/webhooks/email-reply" })
  .post("/", async ({ body, request, set }: any) => {
    const ip = getClientIp(request);
    if (!(await checkRateLimit(`email-reply:${ip}`, 60, 60_000))) {
      set.status = 429;
      return { error: { code: "RATE_LIMITED", message: "Demasiadas respostas seguidas." } };
    }
    const inReplyTo = String(body?.inReplyTo ?? "").trim();
    const from = String(body?.from ?? "").trim().toLowerCase();
    const text = String(body?.text ?? "").trim();
    if (!inReplyTo) { set.status = 400; return { error: { code: "MISSING_IN_REPLY_TO", message: "Falta o identificador da mensagem original." } }; }
    if (!from) { set.status = 400; return { error: { code: "MISSING_FROM", message: "Falta o remetente." } }; }
    if (!text) { set.status = 400; return { error: { code: "MISSING_TEXT", message: "A resposta está vazia." } }; }
    const bodyText = text.slice(0, 4000);

    try {
      const rows = (await db.execute(sql`SELECT id, tenant_id, recipient_email, document_id, event_type FROM email_find_log_by_message_id(${inReplyTo})`)) as unknown as Array<{
        id: string; tenant_id: string; recipient_email: string; document_id: string | null; event_type: string;
      }>;
      const log = rows?.[0];
      if (!log || log.event_type !== "document_shared" || !log.document_id) {
        // Ignora silenciosamente (não é partilha ou não existe).
        return { data: { ignored: true } };
      }
      // Valida o remetente: tem de ser o destinatário do e-mail original.
      if (log.recipient_email.toLowerCase() !== from) {
        // Regista como ignorado.
        try {
          await withTenant(log.tenant_id, (tx) => tx.insert(emailReplyMessages).values({
            tenantId: log.tenant_id, messageId: inReplyTo, fromAddress: from,
            subject: body?.subject ? String(body.subject).slice(0, 300) : null,
            documentId: log.document_id, status: "ignored", error: "remetente diferente do destinatário",
          }).onConflictDoNothing());
        } catch { /* dedupe */ }
        return { data: { ignored: true } };
      }

      // Dedupe por message_id.
      const tenantId = log.tenant_id;
      const documentId = log.document_id;
      let commenterUserId: string | null = null;
      await withTenant(tenantId, async (tx) => {
        const [u] = await tx.select({ id: users.id }).from(users).where(and(eq(users.tenantId, tenantId), eq(users.email, from)));
        commenterUserId = u?.id ?? null;
        // Registo do evento (dedupe).
        const inserted = await tx.insert(emailReplyMessages).values({
          tenantId, messageId: inReplyTo, fromAddress: from,
          subject: body?.subject ? String(body.subject).slice(0, 300) : null,
          documentId, status: "processed",
        }).onConflictDoNothing().returning({ id: emailReplyMessages.id });
        if (inserted.length === 0) {
          // Já processado: não duplicar comentário.
          return;
        }
        await addComment(tx, {
          tenantId, documentId,
          authorUserId: commenterUserId,
          authorEmail: from,
          body: bodyText,
          source: "email",
          emailMessageId: inReplyTo,
        });
        // Notifica quem carregou o documento.
        try {
          const { onDocumentCommented } = await import("../services/email/tenant-email.service");
          await onDocumentCommented(tx, { tenantId, documentId, commenterId: commenterUserId, body: bodyText, viaEmail: true });
        } catch { /* não bloquear */ }
      });

      return { data: { processed: true } };
    } catch (err: any) {
      set.status = 500;
      return { error: { code: "REPLY_ERROR", message: safeError(err) } };
    }
  }, {
    body: t.Object({
      inReplyTo: t.String({ minLength: 1, maxLength: 400 }),
      from: t.String({ minLength: 3, maxLength: 320 }),
      subject: t.Optional(t.String({ maxLength: 300 })),
      text: t.String({ minLength: 1, maxLength: 20000 }),
    }),
    detail: { summary: "Resposta por e-mail cria comentário", tags: ["Público"] },
  });