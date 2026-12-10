import { and, eq } from "drizzle-orm";
import { lookupDb as db } from "../db";
import { organizations } from "../db/schema";
import { withTenant } from "../db/withTenant";
import { logger } from "../lib/logger";
import { onReportReady } from "../services/email/tenant-email.service";

/** Relatório mensal: corre no dia 1 (envia o mês anterior). */
function previousMonthKey(now: Date): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  return d.toISOString().slice(0, 7);
}

/** Corre no sweep diário; só envia no dia 1 do mês. */
export async function runReportEmailSweep(now: Date): Promise<number> {
  if (now.getUTCDate() !== 1) return 0;
  const month = previousMonthKey(now);
  const orgs = await db.select({ id: organizations.id }).from(organizations);
  let queued = 0;
  for (const org of orgs) {
    try {
      queued += await withTenant(org.id, async (tx) => onReportReady(tx, {
        tenantId: org.id,
        period: "monthly",
        month,
        now,
      }));
    } catch (err) {
      logger.warn({ err, tenantId: org.id }, "[EMAIL] Falha ao pôr em fila o relatório mensal.");
    }
  }
  if (queued > 0) logger.info({ queued, month }, "[EMAIL] relatórios mensais em fila");
  return queued;
}