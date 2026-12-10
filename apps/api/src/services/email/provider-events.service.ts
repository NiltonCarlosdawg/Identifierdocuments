/**
 * Estado real de entrega dos e-mails, a partir do webhook do fornecedor (Resend/SendGrid).
 *
 * O envio já guarda em `email_logs.message_id` o id do fornecedor. O fornecedor manda depois
 * `delivered`, `bounced` ou `complained`; aqui procuramos a linha por esse id e actualizamos o
 * estado. Não há tenant no aviso, por isso a leitura usa o pool de trabalho (cross-tenant),
 * como o worker da fila.
 */
import { and, eq, inArray, notInArray, or } from "drizzle-orm";
import { workerDb } from "../../db";
import { withTenant } from "../../db/withTenant";
import { emailLogs, type EmailStatus } from "../../db/schema";
import { addSuppression } from "./suppression.service";

export type ProviderEventKind = "delivered" | "bounced" | "complained";

/** Eventos do Resend: https://resend.com/docs/dashboard/webhooks/event-types */
export function mapResendEvent(type: string): ProviderEventKind | null {
  switch (type) {
    case "email.delivered": return "delivered";
    case "email.bounced": return "bounced";
    case "email.complained": return "complained";
    default: return null; // enviado, aberto, clicado, adiado... não mudam o estado
  }
}

/** Eventos do SendGrid Event Webhook. */
export function mapSendgridEvent(event: string): ProviderEventKind | null {
  switch (event) {
    case "delivered": return "delivered";
    case "bounce":
    case "dropped": return "bounced";
    case "spamreport": return "complained";
    default: return null;
  }
}

/** Segredo partilhado do aviso do fornecedor. Sem segredo configurado, o endpoint fica fechado. */
export function providerWebhookSecret(): string | null {
  const s = process.env.EMAIL_PROVIDER_WEBHOOK_SECRET;
  return s && s.length >= 16 ? s : null;
}

export interface ProviderEventInput {
  provider: "resend" | "sendgrid";
  messageId: string;
  kind: ProviderEventKind;
  reason?: string | null;
  at?: Date;
}

/**
 * Actualiza o estado de um e-mail já enviado. O SendGrid devolve `sg_message_id` com sufixos
 * (`.filterdrecv-...`), por isso também se tenta o id antes do primeiro ponto.
 * Um `delivered` atrasado nunca apaga um `bounced`/`complained` já registado.
 */
export async function applyProviderEvent(e: ProviderEventInput): Promise<number> {
  const at = e.at ?? new Date();
  const id = e.messageId.trim();
  if (!id) return 0;
  const base = id.split(".")[0];
  const matches = base && base !== id
    ? or(eq(emailLogs.messageId, id), eq(emailLogs.messageId, base))
    : eq(emailLogs.messageId, id);
  const conds = [matches, inArray(emailLogs.status, ["sent", "delivered", "bounced", "complained"])];
  if (e.kind === "delivered") conds.push(notInArray(emailLogs.status, ["bounced", "complained"]));

  const rows = await workerDb.update(emailLogs).set({
    status: e.kind as EmailStatus,
    lastError: e.kind === "delivered" ? null : (e.reason?.trim().slice(0, 1000) || null),
    updatedAt: at,
  }).where(and(...conds)).returning({
    id: emailLogs.id, tenantId: emailLogs.tenantId, recipientEmail: emailLogs.recipientEmail,
  });

  // Devolvido ou marcado como spam: o endereço entra na lista de bloqueio do tenant.
  if (e.kind !== "delivered") {
    for (const r of rows) {
      try {
        await withTenant(r.tenantId, (tx) =>
          addSuppression(tx, r.tenantId, r.recipientEmail, e.kind as "bounced" | "complained", e.reason));
      } catch {
        // Um erro na lista de bloqueio não invalida o estado já gravado.
      }
    }
  }
  return rows.length;
}
