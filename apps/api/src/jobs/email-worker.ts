import { and, eq, sql } from "drizzle-orm";
import fs from "node:fs";
import path from "node:path";
import { isPathInsideDir } from "../services/attachment.service";
import { monthlyReport } from "../services/reports.service";
import { textPdf } from "../lib/simple-pdf";
import { db } from "../db";
import { withTenant } from "../db/withTenant";
import { documents, documentVersions, emailLogs, organizations, tenantEmailSettings } from "../db/schema";
import { logger } from "../lib/logger";
import { buildApprovalUrl, buildDownloadUrl, buildSignatureUrl, unsubscribeHeaders } from "../lib/signed-link";
import { isSuppressed } from "../services/email/suppression.service";
import { renderEmail } from "../services/email/templates";
import { EmailSendError, sendEmail, formatAddress } from "../services/email/transport";
import { MANDATORY_EMAIL_EVENTS, fallbackMode, onEmailEnqueued, platformSender, resolveSender } from "../services/email/tenant-email.service";

/**
 * Worker da fila de e-mails (outbox em PostgreSQL).
 *
 * 1. `email_outbox_claim` reclama um lote (FOR UPDATE SKIP LOCKED + lease), para
 *    várias instâncias da API nunca enviarem o mesmo e-mail.
 * 2. Cada e-mail é preparado dentro de withTenant(tenant_id): o RLS limita a leitura
 *    à configuração e aos dados desse tenant.
 * 3. O envio acontece fora da transacção (não prende ligações à BD durante a rede).
 * 4. Falha temporária → nova tentativa com espera exponencial; falha definitiva ou
 *    tentativas esgotadas → `failed` com a mensagem de erro.
 */

const BATCH = 10;
const LEASE_SECONDS = 120;

/** Tamanho máximo do PDF em anexo a um e-mail de partilha (5 MB por defeito). */
export const MAX_EMAIL_ATTACHMENT_BYTES = Number(process.env.EMAIL_ATTACHMENT_MAX_BYTES) || 5 * 1024 * 1024;

/** Espera antes da tentativa seguinte: 1 min, 5 min, 25 min, ~2 h, máx. 6 h. */
export function backoffSeconds(attempt: number): number {
  return Math.min(60 * 5 ** Math.max(0, attempt - 1), 6 * 3600);
}

/** Decide o estado depois de uma falha. */
export function nextStateAfterFailure(attempts: number, maxAttempts: number, permanent: boolean, now = Date.now()) {
  if (permanent || attempts >= maxAttempts) return { status: "failed" as const, nextAttemptAt: null };
  return { status: "queued" as const, nextAttemptAt: new Date(now + backoffSeconds(attempts) * 1000) };
}

function truncate(s: string, n = 1000) { return s.length > n ? `${s.slice(0, n)}…` : s; }

async function processOne(id: string, tenantId: string): Promise<void> {
  // Fase 1 — preparar, no contexto RLS do tenant do e-mail.
  const prepared = await withTenant(tenantId, async (tx) => {
    const row = await tx.query.emailLogs.findFirst({ where: and(eq(emailLogs.id, id), eq(emailLogs.tenantId, tenantId)) });
    if (!row || row.status !== "sending") return null;
    const org = await tx.query.organizations.findFirst({ where: eq(organizations.id, tenantId), columns: { name: true } });
    const tenantName = org?.name ?? "DocID";
    let resolution = await resolveSender(tx, tenantId);
    let usedFallback = false;
    // Task 16: se o remetente do tenant falhar na resolução e existir plataforma, usar a plataforma.
    if (resolution.ok === false && resolution.reason === "CONFIG_ERROR" && fallbackMode() === "platform" && process.env.SMTP_HOST) {
      const p = await platformSender(tenantName);
      if (p.ok) { resolution = p; usedFallback = true; }
    }
    const suppressed = await isSuppressed(tx, tenantId, row.recipientEmail);
    const cfg = await tx.query.tenantEmailSettings.findFirst({
      where: eq(tenantEmailSettings.tenantId, tenantId),
      columns: { logoUrl: true, accentColor: true, footerNote: true },
    });
    // Para o e-mail de partilha, carrega os dados do ficheiro actual (para o anexo PDF).
    let attachmentVersion: { filename: string; mimeType: string | null; fileSize: number | null; filePath: string } | null = null;
    let reportAttachment: { filename: string; content: Buffer; contentType: string } | null = null;
    if (row.eventType === "document_shared" && row.documentId) {
      const version = await tx.query.documentVersions.findFirst({
        where: and(eq(documentVersions.documentId, row.documentId), eq(documentVersions.isCurrent, true)),
        columns: { filename: true, mimeType: true, fileSize: true, filePath: true },
      });
      if (version) attachmentVersion = version as any;
    }
    if (row.eventType === "report_ready") {
      try {
        const td = (row.templateData ?? {}) as Record<string, unknown>;
        const month = typeof td.month === "string" ? td.month : new Date().toISOString().slice(0, 7);
        const report = await monthlyReport(tx, tenantId, month);
        const lines: string[] = [
          `Identificadores: ${report.identifiers.total}`,
          `Documentos: ${report.documents.total} (enviados no mês: ${report.documents.uploaded})`,
          `Assinaturas concluídas: ${report.signatures.completed}`,
          `Fluxos aprovados: ${report.workflows.approved} / recusados: ${report.workflows.rejected}`,
          `Documentos eliminados por retenção: ${report.retention.deleted}`,
          "",
          "Por categoria:",
          ...report.byCategory.map((c) => `${c.category}: ${c.total}`),
          "",
          "Por sector:",
          ...report.bySector.map((s) => `${s.sector}: ${s.total}`),
        ];
        const bytes = textPdf({ title: `Relatório ${report.month}`, subtitle: `DocID · organização`, lines });
        reportAttachment = { filename: `relatorio-${report.month}.pdf`, content: Buffer.from(bytes), contentType: "application/pdf" };
      } catch (err) {
        logger.warn({ err, tenantId }, "[EMAIL] falha ao gerar PDF do relatório");
      }
    }
    return { row, resolution, suppressed, branding: cfg ?? null, attachmentVersion, reportAttachment, usedFallback, tenantName };
  });
  if (!prepared) return;
  const { row, resolution: resolution0, suppressed, branding, attachmentVersion, reportAttachment, usedFallback: usedFallback0, tenantName } = prepared;
  let resolution = resolution0;
  let usedFallback = usedFallback0;

  if (suppressed) {
    await withTenant(tenantId, (tx) => tx.update(emailLogs).set({
      status: "skipped", lastError: "SUPPRESSED: endereço na lista de bloqueio", lockedUntil: null, updatedAt: new Date(),
    }).where(eq(emailLogs.id, id)));
    logger.warn({ emailId: id, tenantId }, "[EMAIL] envio bloqueado pela lista de bloqueio");
    return;
  }

  if (resolution.ok === false) {
    await withTenant(tenantId, (tx) => tx.update(emailLogs).set({
      status: "skipped", lastError: `${resolution.reason}: ${resolution.message}`, lockedUntil: null, updatedAt: new Date(),
    }).where(eq(emailLogs.id, id)));
    logger.warn({ emailId: id, tenantId, reason: resolution.reason }, "[EMAIL] envio ignorado");
    return;
  }

  // Fase 2 — renderizar e enviar (fora da transacção).
  const sender = resolution.sender;
  let rendered: ReturnType<typeof renderEmail> | undefined;
  try {
    const data = { ...(row.templateData as Record<string, unknown>) };
    if (branding) data.branding = branding;
    // Anexo PDF ao e-mail de partilha, se o ficheiro for PDF e couber no limite.
    let attachments: { filename: string; content: Buffer; contentType?: string | null }[] | undefined;
    if (attachmentVersion && attachmentVersion.mimeType === "application/pdf"
        && typeof attachmentVersion.fileSize === "number"
        && attachmentVersion.fileSize <= MAX_EMAIL_ATTACHMENT_BYTES
        && isPathInsideDir(attachmentVersion.filePath, process.env.UPLOAD_DIR || "uploads")
        && fs.existsSync(attachmentVersion.filePath)) {
      try {
        attachments = [{
          filename: attachmentVersion.filename,
          content: fs.readFileSync(attachmentVersion.filePath),
          contentType: attachmentVersion.mimeType,
        }];
        data.attachment = true;
      } catch { attachments = undefined; }
    }
    if (reportAttachment) {
      attachments = attachments ?? [];
      attachments.push(reportAttachment);
      data.attachment = true;
    }
    if (data.withLink && row.recipientUserId && row.documentId) {
      data.link = data.linkKind === "sign" && typeof data.requestId === "string"
        ? buildSignatureUrl({ t: tenantId, r: data.requestId, u: row.recipientUserId })
        : data.linkKind === "approval" && typeof data.approvalId === "string"
          ? buildApprovalUrl({ t: tenantId, a: data.approvalId, u: row.recipientUserId })
          : buildDownloadUrl({ t: tenantId, d: row.documentId, u: row.recipientUserId });
    }
    rendered = renderEmail(row.eventType, data, row.language ?? "pt");
    // Avisos obrigatórios e o teste não levam "cancelar subscrição" (não podem ser desligados).
    const headers = row.recipientUserId && row.eventType !== "test" && !MANDATORY_EMAIL_EVENTS.has(row.eventType)
      ? unsubscribeHeaders(tenantId, row.recipientUserId)
      : undefined;
    const messageId = await sendEmail(sender, { ...rendered, to: row.recipientEmail, headers, attachments });
    await withTenant(tenantId, (tx) => tx.update(emailLogs).set({
      status: "sent", sentAt: new Date(), messageId, lastError: null, lockedUntil: null,
      provider: `${sender.source}:${sender.provider}`, sender: formatAddress(sender.fromName, sender.fromEmail),
      subject: rendered.subject, updatedAt: new Date(),
    }).where(eq(emailLogs.id, id)));
    logger.info({ emailId: id, tenantId, event: row.eventType }, "[EMAIL] enviado");
  } catch (err: any) {
    // Task 16: se o remetente do tenant falhar no envio, tentar uma vez com a plataforma.
    if (rendered && sender.source === "tenant" && fallbackMode() === "platform" && process.env.SMTP_HOST) {
      try {
        const ps = await platformSender(tenantName);
        if (ps.ok) {
          const retryMessageId = await sendEmail(ps.sender, { ...rendered, to: row.recipientEmail });
          await withTenant(tenantId, (tx) => tx.update(emailLogs).set({
            status: "sent", sentAt: new Date(), messageId: retryMessageId, lastError: `fallback: ${String(err?.message ?? err).slice(0, 200)}`,
            lockedUntil: null, provider: `${ps.sender.source}:${ps.sender.provider}`,
            sender: formatAddress(ps.sender.fromName, ps.sender.fromEmail), subject: rendered.subject, updatedAt: new Date(),
          }).where(eq(emailLogs.id, id)));
          logger.info({ emailId: id, tenantId }, "[EMAIL] enviado via fallback para plataforma");
          return;
        }
      } catch { /* cai para o tratamento normal */ }
    }
    const permanent = err instanceof EmailSendError ? err.permanent : false;
    const next = nextStateAfterFailure(row.attempts, row.maxAttempts, permanent);
    await withTenant(tenantId, (tx) => tx.update(emailLogs).set({
      status: next.status,
      ...(next.nextAttemptAt ? { nextAttemptAt: next.nextAttemptAt } : {}),
      lastError: truncate(String(err?.message ?? err)),
      lockedUntil: null,
      provider: `${sender.source}:${sender.provider}`,
      updatedAt: new Date(),
    }).where(eq(emailLogs.id, id)));
    logger.warn({ emailId: id, tenantId, attempts: row.attempts, permanent, status: next.status, err: err?.message }, "[EMAIL] falha no envio");
  }
}

let running = false;
let timer: ReturnType<typeof setInterval> | null = null;

/** Processa a fila até a esvaziar (ou até não haver nada pronto para envio). */
export async function runEmailWorkerOnce(): Promise<number> {
  if (running) return 0;
  running = true;
  let processed = 0;
  try {
    await db.execute(sql`SELECT email_outbox_expire_stuck()`);
    for (;;) {
      const claimed = (await db.execute(
        sql`SELECT id, tenant_id FROM email_outbox_claim(${BATCH}, ${LEASE_SECONDS})`,
      )) as unknown as Array<{ id: string; tenant_id: string }>;
      if (claimed.length === 0) break;
      for (const c of claimed) {
        try { await processOne(c.id, c.tenant_id); } catch (err) {
          logger.error({ err, emailId: c.id }, "[EMAIL] erro inesperado a processar e-mail");
        }
        processed++;
      }
      if (claimed.length < BATCH) break;
    }
  } catch (err) {
    logger.error({ err }, "[EMAIL] ciclo do worker falhou");
  } finally {
    running = false;
  }
  return processed;
}

export function startEmailWorker(): void {
  if (timer || process.env.NODE_ENV === "test" || process.env.EMAIL_WORKER_ENABLED === "false") return;
  const interval = Math.max(1000, Number(process.env.EMAIL_WORKER_INTERVAL_MS) || 10_000);
  timer = setInterval(() => { void runEmailWorkerOnce(); }, interval);
  timer.unref?.();
  onEmailEnqueued(() => { void runEmailWorkerOnce(); });
  logger.info({ intervalMs: interval }, "[EMAIL] worker da fila de e-mails activo");
}
