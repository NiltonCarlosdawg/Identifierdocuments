/**
 * Webhooks de saída (0058, docs/WEBHOOKS.md): a organização recebe um POST quando algo acontece.
 *
 * - Cada entrega leva `x-docid-signature: sha256=HMAC(segredo, "<timestamp>.<corpo>")`, para quem
 *   recebe confirmar que veio do DocID e que o corpo não foi mudado.
 * - O envio tenta 5 vezes com espera crescente (1, 5, 30, 120, 360 minutos). Depois fica `failed`.
 * - Só administradores criam e apagam endereços. O segredo mostra-se uma vez.
 */
import { createHmac, randomBytes } from "node:crypto";
import { and, desc, eq, lte } from "drizzle-orm";
import type { DB } from "../db";
import { workerDb } from "../db";
import { withTenant } from "../db/withTenant";
import { auditLogs, webhookDeliveries, webhookEndpoints } from "../db/schema";
import type { AuthPayload } from "../middleware/auth";
import { getFreshRoles } from "../middleware/auth";
import { logger } from "../lib/logger";

/** Eventos que a organização pode receber (vazio = todos). */
export const WEBHOOK_EVENTS = [
  "document.created", "document.shared", "signature.completed", "signature.declined",
  "workflow.approved", "workflow.rejected", "retention.deleted", "ping",
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

const MAX_ATTEMPTS = 5;
const BACKOFF_MS = [60_000, 5 * 60_000, 30 * 60_000, 120 * 60_000, 360 * 60_000];

type Fail = { error: { code: string; message: string }; httpStatus: number };
const fail = (httpStatus: number, code: string, message: string): Fail => ({ error: { code, message }, httpStatus });

/** Só https (http só para este computador: testes e desenvolvimento). */
export function isValidWebhookUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === "https:" || (u.protocol === "http:" && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname));
  } catch {
    return false;
  }
}

export function signPayload(secret: string, timestamp: string, body: string): string {
  return `sha256=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;
}

export function wantsEvent(events: string[], event: string): boolean {
  return events.length === 0 || events.includes(event);
}

async function requireAdmin(tx: DB, auth: AuthPayload): Promise<Fail | null> {
  const roles = await getFreshRoles(auth.userId, auth.tenantId, tx);
  if (!roles.includes("ORG_ADMIN")) return fail(403, "FORBIDDEN", "Só um administrador gere os webhooks.");
  return null;
}

export async function listWebhookEndpoints(tx: DB, tenantId: string) {
  const rows = await tx.select({
    id: webhookEndpoints.id, url: webhookEndpoints.url, description: webhookEndpoints.description,
    events: webhookEndpoints.events, active: webhookEndpoints.active, secretPrefix: webhookEndpoints.secretPrefix,
    createdAt: webhookEndpoints.createdAt, lastSuccessAt: webhookEndpoints.lastSuccessAt, lastFailureAt: webhookEndpoints.lastFailureAt,
  }).from(webhookEndpoints).where(eq(webhookEndpoints.tenantId, tenantId)).orderBy(desc(webhookEndpoints.createdAt));
  return rows;
}

export async function createWebhookEndpoint(
  tx: DB, auth: AuthPayload, tenantId: string,
  body: { url: string; description?: string; events?: string[] }, clientIp: string | null,
): Promise<{ endpoint: typeof webhookEndpoints.$inferSelect; secret: string } | Fail> {
  const denied = await requireAdmin(tx, auth);
  if (denied) return denied;
  const url = body.url.trim();
  if (!isValidWebhookUrl(url)) return fail(400, "INVALID_URL", "O endereço tem de começar por https://.");
  const events = [...new Set((body.events ?? []).filter((e): e is WebhookEvent => (WEBHOOK_EVENTS as readonly string[]).includes(e)))];
  const secret = `whs_${randomBytes(24).toString("hex")}`;
  const [endpoint] = await tx.insert(webhookEndpoints).values({
    tenantId, url: url.slice(0, 500), description: body.description?.trim().slice(0, 200) || null,
    secret, secretPrefix: secret.slice(0, 10), events, createdBy: auth.userId,
  }).returning();
  await tx.insert(auditLogs).values({
    tenantId, userId: auth.userId, action: "WEBHOOK_CREATED", resource: "webhook_endpoints", resourceId: endpoint.id,
    metadata: JSON.stringify({ url: endpoint.url, events }), ip: clientIp ?? "",
  });
  return { endpoint, secret };
}

export async function deleteWebhookEndpoint(tx: DB, auth: AuthPayload, tenantId: string, id: string, clientIp: string | null): Promise<{ deleted: true } | Fail> {
  const denied = await requireAdmin(tx, auth);
  if (denied) return denied;
  const [row] = await tx.delete(webhookEndpoints)
    .where(and(eq(webhookEndpoints.id, id), eq(webhookEndpoints.tenantId, tenantId))).returning({ id: webhookEndpoints.id });
  if (!row) return fail(404, "NOT_FOUND", "Webhook não encontrado.");
  await tx.insert(auditLogs).values({
    tenantId, userId: auth.userId, action: "WEBHOOK_DELETED", resource: "webhook_endpoints", resourceId: id,
    metadata: "{}", ip: clientIp ?? "",
  });
  return { deleted: true };
}

export async function listWebhookDeliveries(tx: DB, tenantId: string, limit = 20) {
  return tx.select({
    id: webhookDeliveries.id, endpointId: webhookDeliveries.endpointId, event: webhookDeliveries.event,
    status: webhookDeliveries.status, attempts: webhookDeliveries.attempts, responseStatus: webhookDeliveries.responseStatus,
    error: webhookDeliveries.error, createdAt: webhookDeliveries.createdAt, deliveredAt: webhookDeliveries.deliveredAt,
  }).from(webhookDeliveries).where(eq(webhookDeliveries.tenantId, tenantId))
    .orderBy(desc(webhookDeliveries.createdAt)).limit(Math.min(Math.max(limit, 1), 100));
}

/**
 * Cria uma entrega por cada endereço activo que queira este evento. Corre dentro da transacção da
 * acção (o mesmo commit): se a acção falhar, não sai aviso.
 */
export async function emitWebhook(tx: DB, tenantId: string, event: WebhookEvent, payload: Record<string, unknown>): Promise<number> {
  const endpoints = await tx.select({ id: webhookEndpoints.id, events: webhookEndpoints.events }).from(webhookEndpoints)
    .where(and(eq(webhookEndpoints.tenantId, tenantId), eq(webhookEndpoints.active, true)));
  const target = endpoints.filter((e) => wantsEvent(e.events ?? [], event));
  if (!target.length) return 0;
  await tx.insert(webhookDeliveries).values(target.map((e) => ({ tenantId, endpointId: e.id, event, payload })));
  return target.length;
}

export async function sendTestWebhook(tx: DB, auth: AuthPayload, tenantId: string, id: string): Promise<{ queued: true } | Fail> {
  const denied = await requireAdmin(tx, auth);
  if (denied) return denied;
  const [endpoint] = await tx.select({ id: webhookEndpoints.id }).from(webhookEndpoints)
    .where(and(eq(webhookEndpoints.id, id), eq(webhookEndpoints.tenantId, tenantId)));
  if (!endpoint) return fail(404, "NOT_FOUND", "Webhook não encontrado.");
  await tx.insert(webhookDeliveries).values({
    tenantId, endpointId: id, event: "ping", payload: { message: "Teste do DocID" },
  });
  return { queued: true };
}

/** Envia as entregas em atraso. Devolve quantas foram aceites (2xx). */
export async function dispatchWebhookDeliveries(now = new Date(), limit = 20, fetchImpl: typeof fetch = fetch): Promise<number> {
  const due = await workerDb.select({
    id: webhookDeliveries.id, tenantId: webhookDeliveries.tenantId, endpointId: webhookDeliveries.endpointId,
    event: webhookDeliveries.event, payload: webhookDeliveries.payload, attempts: webhookDeliveries.attempts,
  }).from(webhookDeliveries)
    .where(and(eq(webhookDeliveries.status, "pending"), lte(webhookDeliveries.nextAttemptAt, now)))
    .orderBy(webhookDeliveries.nextAttemptAt).limit(limit);

  let accepted = 0;
  for (const d of due) {
    const [endpoint] = await withTenant(d.tenantId, (tx) => tx.select({ url: webhookEndpoints.url, secret: webhookEndpoints.secret })
      .from(webhookEndpoints).where(eq(webhookEndpoints.id, d.endpointId)));
    if (!endpoint) {
      await withTenant(d.tenantId, (tx) => tx.update(webhookDeliveries)
        .set({ status: "failed", error: "endereço removido" }).where(eq(webhookDeliveries.id, d.id)));
      continue;
    }

    const body = JSON.stringify({ event: d.event, deliveryId: d.id, createdAt: now.toISOString(), data: d.payload });
    const timestamp = String(Math.floor(now.getTime() / 1000));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    let ok = false;
    let status = 0;
    let error: string | null = null;
    try {
      const res = await fetchImpl(endpoint.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "user-agent": "DocID-Webhooks/1",
          "x-docid-event": d.event,
          "x-docid-delivery": d.id,
          "x-docid-timestamp": timestamp,
          "x-docid-signature": signPayload(endpoint.secret, timestamp, body),
        },
        body,
        signal: controller.signal,
      });
      status = res.status;
      ok = res.ok;
      if (!ok) error = `HTTP ${res.status}`;
    } catch (err) {
      error = err instanceof Error ? err.message : "sem ligação";
    } finally {
      clearTimeout(timer);
    }

    const attempts = d.attempts + 1;
    await withTenant(d.tenantId, async (tx) => {
      await tx.update(webhookDeliveries).set({
        status: ok ? "delivered" : attempts >= MAX_ATTEMPTS ? "failed" : "pending",
        attempts, responseStatus: status || null, error: error?.slice(0, 300) ?? null,
        deliveredAt: ok ? now : null,
        nextAttemptAt: ok ? now : new Date(now.getTime() + (BACKOFF_MS[d.attempts] ?? 3_600_000)),
      }).where(eq(webhookDeliveries.id, d.id));
      await tx.update(webhookEndpoints).set(ok ? { lastSuccessAt: now } : { lastFailureAt: now })
        .where(eq(webhookEndpoints.id, d.endpointId));
    });
    if (ok) accepted++;
  }
  if (due.length) logger.info({ due: due.length, accepted }, "[WEBHOOKS] entregas processadas");
  return accepted;
}
