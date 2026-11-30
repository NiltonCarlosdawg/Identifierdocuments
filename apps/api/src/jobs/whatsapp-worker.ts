/**
 * Worker da fila do WhatsApp (whatsapp_messages), no mesmo modelo do worker de e-mails:
 * `whatsapp_outbox_claim` reclama um lote (FOR UPDATE SKIP LOCKED + lease), o envio acontece
 * fora da transacção, falhas temporárias voltam à fila com espera exponencial.
 * Só arranca com o WhatsApp configurado (services/whatsapp.service.ts → whatsappConfig).
 */
import { and, eq, sql } from "drizzle-orm";
import { db } from "../db";
import { withTenant } from "../db/withTenant";
import { whatsappMessages } from "../db/schema";
import { logger } from "../lib/logger";
import { nextStateAfterFailure } from "./email-worker";
import { onWhatsAppEnqueued, sendTemplate, whatsappConfig, WhatsAppSendError } from "../services/whatsapp.service";

const BATCH = 10;
const LEASE_SECONDS = 120;

async function processOne(id: string, tenantId: string): Promise<void> {
  const row = await withTenant(tenantId, (tx) => tx.query.whatsappMessages.findFirst({
    where: and(eq(whatsappMessages.id, id), eq(whatsappMessages.tenantId, tenantId)),
  }));
  if (!row || row.status !== "sending") return;
  try {
    const waId = await sendTemplate(row.toPhone, row.template, (row.params as string[]) ?? []);
    await withTenant(tenantId, (tx) => tx.update(whatsappMessages).set({
      status: "sent", waMessageId: waId, sentAt: new Date(), lastError: null, lockedUntil: null, updatedAt: new Date(),
    }).where(eq(whatsappMessages.id, id)));
  } catch (err: any) {
    const permanent = err instanceof WhatsAppSendError ? err.permanent : false;
    const next = nextStateAfterFailure(row.attempts, row.maxAttempts, permanent);
    await withTenant(tenantId, (tx) => tx.update(whatsappMessages).set({
      status: next.status, lastError: String(err?.message ?? err).slice(0, 1000), lockedUntil: null, updatedAt: new Date(),
      ...(next.nextAttemptAt ? { nextAttemptAt: next.nextAttemptAt } : {}),
    }).where(eq(whatsappMessages.id, id)));
    logger.warn({ waMsgId: id, tenantId, attempts: row.attempts, permanent, status: next.status, err: err?.message }, "[WHATSAPP] falha no envio");
  }
}

let running = false;
export async function runWhatsAppWorkerOnce(): Promise<number> {
  if (running || !whatsappConfig().enabled) return 0;
  running = true;
  let processed = 0;
  try {
    for (;;) {
      const claimed = (await db.execute(sql`SELECT id, tenant_id FROM whatsapp_outbox_claim(${BATCH}, ${LEASE_SECONDS})`)) as unknown as Array<{ id: string; tenant_id: string }>;
      const rows = (claimed as any).rows ?? claimed;
      if (!rows.length) break;
      for (const c of rows) { await processOne(c.id, c.tenant_id); processed++; }
      if (rows.length < BATCH) break;
    }
  } catch (err) {
    logger.error({ err }, "[WHATSAPP] erro no worker");
  } finally {
    running = false;
  }
  return processed;
}

let timer: ReturnType<typeof setInterval> | null = null;
export function startWhatsAppWorker(): void {
  if (timer || process.env.NODE_ENV === "test" || !whatsappConfig().enabled) return;
  timer = setInterval(() => { void runWhatsAppWorkerOnce(); }, 15_000);
  timer.unref?.();
  onWhatsAppEnqueued(() => { void runWhatsAppWorkerOnce(); });
  logger.info("[WHATSAPP] worker da fila activo");
}
