import { and, gt, isNotNull, lte, ne } from "drizzle-orm";
import { runApprovalReminders } from "./approval-reminders";
import { runExpiryDigest } from "./expiry-digest";
import { runDailyDigest } from "./daily-digest";
// Job corre fora de qualquer tenant: organizations tem RLS (ver lookupDb).
import { lookupDb as db } from "../db";
import { organizations } from "../db/schema";
import { logger } from "../lib/logger";
import { sendProviderExpiryAlertEmail } from "../services/mailer.service";
import { getTenantContactEmail } from "../services/subscription.service";
import { runLicenseAlerts } from "./license-alerts";
import { runDeliveryAlerts } from "./delivery-alerts";
import { runReportEmailSweep } from "./report-email";
import { runExpiryAlerts } from "./document-expiry";
import { expireSignatureRequests } from "../services/signature.service";
import { runRetentionReviews } from "../services/retention.service";
import { dispatchWebhookDeliveries } from "../services/webhook.service";

const DAY = 24 * 60 * 60 * 1000;

/**
 * Organizações cuja licença terminou nas últimas 24 h (e não estão suspensas). A verificação
 * corre uma vez por dia, por isso cada fim de licença cai numa única execução e a provedora
 * recebe um só alerta por organização.
 */
export async function findLicensesEndedSince(now: Date): Promise<Array<{ tenantId: string; tenantName: string; contactEmail: string | null }>> {
  const rows = await db.select({ tenantId: organizations.id, tenantName: organizations.name })
    .from(organizations)
    .where(and(
      isNotNull(organizations.licenseValidUntil),
      gt(organizations.licenseValidUntil, new Date(now.getTime() - DAY)),
      lte(organizations.licenseValidUntil, now),
      ne(organizations.licenseStatus, "suspended"),
    ));
  return Promise.all(rows.map(async (row) => ({ ...row, contactEmail: await getTenantContactEmail(row.tenantId) })));
}

/**
 * Verificação diária (BullMQ, 08:00 UTC): alerta a provedora das licenças que terminaram e
 * põe na fila os avisos de licença aos administradores de cada organização
 * (a terminar, tolerância, só consulta — jobs/license-alerts.ts).
 */
export async function runRenewalSweep(now: Date): Promise<{ providerAlerts: number; licenseAlerts: number; deliveryAlerts: number; expiryAlerts: number; approvalReminders: number; expiryDigests: number; dailyDigests: number; signatureExpiries: number; retentionReviews: number; webhookDeliveries: number; reportEmails: number }> {
  let providerAlerts = 0;
  for (const org of await findLicensesEndedSince(now)) {
    try {
      await sendProviderExpiryAlertEmail(process.env.PROVIDER_NOTIFY_EMAIL || "", org);
      providerAlerts++;
    } catch (err) {
      logger.warn({ err, tenantId: org.tenantId }, "[SWEEP] Falha ao alertar a provedora.");
    }
  }

  let licenseAlerts = 0;
  try {
    licenseAlerts = await runLicenseAlerts(now);
  } catch (err) {
    logger.warn({ err }, "[SWEEP] Falha nos avisos de licença.");
  }

  // Relatório mensal em PDF aos administradores (dia 1, jobs/report-email.ts, migração 0069).
  let reportEmails = 0;
  try {
    reportEmails = await runReportEmailSweep(now);
  } catch (err) {
    logger.warn({ err }, "[SWEEP] Falha no envio do relatório mensal.");
  }

  // Taxa de falhas de entrega alta (jobs/delivery-alerts.ts, migração 0068).
  let deliveryAlerts = 0;
  try {
    deliveryAlerts = await runDeliveryAlerts(now);
  } catch (err) {
    logger.warn({ err }, "[SWEEP] Falha nos alertas de taxa de falhas de entrega.");
  }

  // Documentos a expirar (campos do documento, migração 0041).
  let expiryAlerts = 0;
  try {
    expiryAlerts = await runExpiryAlerts(now);
  } catch (err) {
    logger.warn({ err }, "[SWEEP] Falha nos avisos de documentos a expirar.");
  }

  // Aprovações paradas há 3 dias ou mais (jobs/approval-reminders.ts).
  let approvalReminders = 0;
  try {
    approvalReminders = await runApprovalReminders(now);
  } catch (err) {
    logger.warn({ err }, "[SWEEP] Falha nos lembretes de aprovações.");
  }

  // Resumo semanal de validades (às segundas; jobs/expiry-digest.ts).
  let expiryDigests = 0;
  try {
    expiryDigests = await runExpiryDigest(now);
  } catch (err) {
    logger.warn({ err }, "[SWEEP] Falha no resumo semanal de validades.");
  }

  // Resumo diário do que cada pessoa tem por fazer (jobs/daily-digest.ts).
  let dailyDigests = 0;
  try {
    dailyDigests = await runDailyDigest(now);
  } catch (err) {
    logger.warn({ err }, "[SWEEP] Falha no resumo diário.");
  }

  // Pedidos de assinatura cujo prazo passou (0053).
  let signatureExpiries = 0;
  try {
    signatureExpiries = await expireSignatureRequests(now);
  } catch (err) {
    logger.warn({ err }, "[SWEEP] Falha ao expirar pedidos de assinatura.");
  }

  // Documentos que chegaram ao fim do prazo de retenção (0054).
  let retentionReviews = 0;
  try {
    retentionReviews = await runRetentionReviews(now);
  } catch (err) {
    logger.warn({ err }, "[SWEEP] Falha nas revisões de retenção.");
  }

  // Webhooks de saída em atraso (0058). Corre a cada passagem, não só uma vez por dia.
  let webhookDeliveries = 0;
  try {
    webhookDeliveries = await dispatchWebhookDeliveries(now);
  } catch (err) {
    logger.warn({ err }, "[SWEEP] Falha no envio de webhooks.");
  }

  return { providerAlerts, licenseAlerts, deliveryAlerts, expiryAlerts, approvalReminders, expiryDigests, dailyDigests, signatureExpiries, retentionReviews, webhookDeliveries, reportEmails };
}
