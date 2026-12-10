/**
 * Alerta de taxa de falhas de entrega (0068).
 *
 * O fornecedor confirma a entrega por webhook (`delivered`, `bounced`, `complained`)
 * e o worker marca `failed` quando o envio não passa. Aqui olhamos para as últimas
 * 24 horas de cada organização e avisamos os administradores quando há muitas falhas:
 * pelo menos `MIN_FAILURES` e pelo menos `MIN_RATE` do total. Uma organização com
 * pouco volume não gera ruído, e a dedupe diária garante um só aviso por dia.
 */
import { and, eq, gte, sql } from "drizzle-orm";
import { lookupDb } from "../db";
import { withTenant } from "../db/withTenant";
import { emailLogs, organizations } from "../db/schema";
import { logger } from "../lib/logger";
import { onDeliveryAlert } from "../services/email/tenant-email.service";

/** Janela do alerta: as últimas 24 horas. */
export const DELIVERY_WINDOW_HOURS = 24;
/** Abaixo disto não vale a pena avisar: uma falha isolada não é um problema. */
export const DELIVERY_MIN_FAILURES = 5;
/** Taxa de falhas (0–1) a partir da qual o alerta sai. */
export const DELIVERY_MIN_RATE = 0.2;

export interface DeliveryCounts {
  /** E-mails com resultado conhecido: entregues, enviados, devolvidos, marcados como spam ou falhados. */
  total: number;
  /** Devolvidos, marcados como spam ou falhados. */
  failed: number;
}

/**
 * Regra pura: devolve a taxa de falhas quando o alerta deve sair, ou `null`.
 * Ainda na fila (`queued`/`sending`) e os ignorados (`skipped`) não contam.
 */
export function deliveryAlertRate(
  c: DeliveryCounts,
  minFailures = DELIVERY_MIN_FAILURES,
  minRate = DELIVERY_MIN_RATE,
): number | null {
  if (c.total <= 0 || c.failed <= 0) return null;
  const rate = c.failed / c.total;
  return c.failed >= minFailures && rate >= minRate ? rate : null;
}

/** Dia UTC, usado na chave de dedupe: um aviso por organização e por dia. */
export function deliveryAlertDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/** Percorre as organizações, mede a janela e põe na fila os avisos devidos. */
export async function runDeliveryAlerts(now: Date): Promise<number> {
  const since = new Date(now.getTime() - DELIVERY_WINDOW_HOURS * 3600 * 1000);
  const orgs = await lookupDb.select({ id: organizations.id }).from(organizations);
  let queued = 0;

  for (const org of orgs) {
    try {
      queued += await withTenant(org.id, async (tx) => {
        const [row] = await tx.select({
          total: sql<number>`count(*) FILTER (WHERE ${emailLogs.status} IN ('sent','delivered','bounced','complained','failed'))::int`,
          failed: sql<number>`count(*) FILTER (WHERE ${emailLogs.status} IN ('failed','bounced','complained'))::int`,
        }).from(emailLogs).where(and(
          eq(emailLogs.tenantId, org.id),
          gte(emailLogs.createdAt, since),
        ));
        const rate = deliveryAlertRate({ total: row?.total ?? 0, failed: row?.failed ?? 0 });
        if (rate === null) return 0;
        return onDeliveryAlert(tx, {
          tenantId: org.id,
          windowHours: DELIVERY_WINDOW_HOURS,
          total: row.total,
          failed: row.failed,
          rate,
          day: deliveryAlertDay(now),
          now,
        });
      });
    } catch (err) {
      logger.warn({ err, tenantId: org.id }, "[EMAIL] Falha ao medir a taxa de falhas de entrega.");
    }
  }
  if (queued > 0) logger.info({ queued }, "[EMAIL] alertas de taxa de falhas em fila");
  return queued;
}
