import { and, desc, eq, gte, inArray, isNull, or, sql } from "drizzle-orm";
import type { DB } from "../../db";
import {
  documents, documentVersions, emailLogs, organizations, plans, roles, sectors, signatureRequests, signatureSigners,
  tenantEmailSettings, userRoles, users, type EmailEventType,
} from "../../db/schema";
import { decryptSecret } from "../../lib/secret-box";
import { resolveSafeSmtpHost } from "../../lib/smtp-guard";
import { isValidEmail, type ResolvedSender } from "./transport";
import type { AttentionData, DocumentApprovedData, DocumentSharedData } from "./templates";
import { enqueueWhatsApp } from "../whatsapp.service";

/* ───────────────────────── Configuração do remetente ───────────────────────── */

export type SenderResolution =
  | { ok: true; sender: ResolvedSender }
  | { ok: false; reason: "NOT_CONFIGURED" | "DISABLED" | "CONFIG_ERROR"; message: string };

/** "platform" (defeito): sem configuração própria, envia pelo SMTP da plataforma em nome do tenant.
 *  "block": sem configuração própria, o e-mail fica registado como `skipped`. */
export function fallbackMode(): "platform" | "block" {
  return process.env.EMAIL_FALLBACK_MODE === "block" ? "block" : "platform";
}

function parseAddress(raw: string): { name: string; email: string } {
  const m = raw.match(/^\s*"?([^"<]*)"?\s*<([^>]+)>\s*$/);
  return m ? { name: m[1].trim(), email: m[2].trim() } : { name: "", email: raw.trim() };
}

export async function platformSender(tenantName: string): Promise<SenderResolution> {
  const host = process.env.SMTP_HOST;
  if (!host) return { ok: false, reason: "NOT_CONFIGURED", message: "Sem configuração de e-mail do tenant nem SMTP da plataforma." };
  const port = Number(process.env.SMTP_PORT || 587);
  const from = parseAddress(process.env.SMTP_FROM || "DocID <no-reply@docid.local>");
  return {
    ok: true,
    sender: {
      source: "platform",
      provider: "smtp",
      fromEmail: from.email,
      // O destinatário vê a organização, mas o domínio é o da plataforma (SPF/DKIM correctos).
      fromName: `${tenantName} via DocID`,
      smtp: {
        host,
        connectHost: host, // SMTP da plataforma é configuração do operador, não do tenant
        port,
        // Igual ao mailer.service: SSL se SMTP_SECURE=true; senão STARTTLS quando disponível.
        security: process.env.SMTP_SECURE === "true" ? "ssl" : "auto",
        user: process.env.SMTP_USER || null,
        pass: process.env.SMTP_PASS || null,
      },
    },
  };
}

/**
 * Carrega a configuração de envio do tenant, em tempo de execução.
 * `tx` TEM de estar dentro de withTenant(tenantId): o RLS garante que só a linha
 * desse tenant é visível, e a desencriptação usa o tenant_id como dado autenticado.
 */
export async function resolveSender(tx: DB, tenantId: string): Promise<SenderResolution> {
  const org = await tx.query.organizations.findFirst({ where: eq(organizations.id, tenantId) });
  const tenantName = org?.name ?? "DocID";
  const cfg = await tx.query.tenantEmailSettings.findFirst({ where: eq(tenantEmailSettings.tenantId, tenantId) });

  if (cfg && cfg.tenantId !== tenantId) {
    // Defesa em profundidade: nunca deve acontecer com o RLS activo.
    return { ok: false, reason: "CONFIG_ERROR", message: "Configuração de e-mail de outro tenant." };
  }
  if (!cfg) {
    return fallbackMode() === "platform"
      ? platformSender(tenantName)
      : { ok: false, reason: "NOT_CONFIGURED", message: "A organização ainda não configurou o envio de e-mail." };
  }
  if (!cfg.enabled) return { ok: false, reason: "DISABLED", message: "Envio de e-mail desactivado pela organização." };

  try {
    const secret = cfg.secretEncrypted ? decryptSecret(cfg.secretEncrypted, tenantId) : null;
    const base = {
      source: "tenant" as const,
      provider: cfg.provider,
      fromEmail: cfg.fromEmail,
      fromName: cfg.fromName || tenantName,
      replyTo: cfg.replyTo,
    };
    if (cfg.provider === "smtp") {
      const connectHost = await resolveSafeSmtpHost(cfg.smtpHost!, cfg.smtpPort!);
      return {
        ok: true,
        sender: {
          ...base,
          smtp: { host: cfg.smtpHost!, connectHost, port: cfg.smtpPort!, security: cfg.smtpSecurity ?? "starttls", user: cfg.smtpUser, pass: secret },
        },
      };
    }
    if (!secret) return { ok: false, reason: "CONFIG_ERROR", message: "Falta a chave de API do fornecedor de e-mail." };
    return { ok: true, sender: { ...base, apiKey: secret } };
  } catch (err: any) {
    return { ok: false, reason: "CONFIG_ERROR", message: err?.message ?? String(err) };
  }
}

/* ───────────────────────────── Fila (outbox) ───────────────────────────── */

export function emailNotificationsEnabled(): boolean {
  return process.env.EMAIL_NOTIFICATIONS_ENABLED !== "false";
}

interface EnqueueInput {
  tenantId: string;
  eventType: EmailEventType;
  recipientEmail: string;
  recipientUserId?: string | null;
  documentId?: string | null;
  subject: string;
  templateData: Record<string, unknown>;
  dedupeKey?: string | null;
  language?: string | null;
}

/** Marca do `last_error` de um e-mail que não entrou na fila por falta de quota (0067). */
export const QUOTA_EXCEEDED = "QUOTA_EXCEEDED: limite de e-mails do plano atingido";

/**
 * Quota já lida nesta transacção: uma leitura por tenant, não por e-mail.
 * O `WeakMap` desaparece com a transacção; nada fica guardado entre pedidos.
 */
const quotaCache = new WeakMap<object, Map<string, number | null>>();

/** E-mails que ainda cabem este mês (0067). `null` = plano sem limite. Uma leitura por transacção. */
export async function emailQuotaLeft(tx: DB, tenantId: string): Promise<number | null> {
  let perTx = quotaCache.get(tx);
  if (!perTx) {
    perTx = new Map();
    quotaCache.set(tx, perTx);
  }
  if (perTx.has(tenantId)) return perTx.get(tenantId)!;

  const [row] = await tx.select({ limit: plans.monthlyEmails })
    .from(organizations)
    .innerJoin(plans, eq(organizations.planId, plans.id))
    .where(eq(organizations.id, tenantId))
    .limit(1);
  if (!row || row.limit == null) {
    perTx.set(tenantId, null);
    return null;
  }
  // Conta o volume pedido, incluindo falhas, mas não os bloqueios por quota: senão
  // cada tentativa bloqueada gastava mais quota.
  const [used] = await tx.select({ n: sql<number>`count(*)::int` })
    .from(emailLogs)
    .where(and(
      eq(emailLogs.tenantId, tenantId),
      gte(emailLogs.createdAt, sql`date_trunc('month', now())`),
      sql`coalesce(${emailLogs.lastError}, '') NOT LIKE 'QUOTA_EXCEEDED%'`,
    ));
  const left = Math.max(0, row.limit - used.n);
  perTx.set(tenantId, left);
  return left;
}

/**
 * Insere o e-mail na fila dentro da transacção do evento (commit/rollback juntos).
 * Com a quota do plano esgotada, o e-mail não entra na fila e fica registado como
 * `skipped` com o motivo. Os avisos obrigatórios (password alterada, licença) saem sempre.
 */
export async function enqueueEmail(tx: DB, input: EnqueueInput): Promise<void> {
  let language = input.language ?? null;
  if (!language && input.recipientUserId) {
    const u = await tx.query.users.findFirst({ where: and(eq(users.id, input.recipientUserId), eq(users.tenantId, input.tenantId)), columns: { language: true } });
    language = u?.language ?? "pt";
  }
  if (!language) language = "pt";
  const values = {
    tenantId: input.tenantId,
    eventType: input.eventType,
    recipientEmail: input.recipientEmail,
    recipientUserId: input.recipientUserId ?? null,
    documentId: input.documentId ?? null,
    subject: input.subject,
    templateData: input.templateData,
    dedupeKey: input.dedupeKey ?? null,
    language,
  };

  if (!MANDATORY_EMAIL_EVENTS.has(input.eventType)) {
    const left = await emailQuotaLeft(tx, input.tenantId);
    if (left !== null && left <= 0) {
      await tx.insert(emailLogs).values({ ...values, status: "skipped", lastError: QUOTA_EXCEEDED })
        .onConflictDoNothing();
      return;
    }
  }

  const [queued] = await tx.insert(emailLogs).values(values)
    .onConflictDoNothing()
    .returning({ id: emailLogs.id });
  if (!queued) return; // dedupe: já estava na fila, não gasta quota

  if (!MANDATORY_EMAIL_EVENTS.has(input.eventType)) {
    const perTx = quotaCache.get(tx);
    const left = perTx?.get(input.tenantId);
    if (perTx && typeof left === "number") perTx.set(input.tenantId, Math.max(0, left - 1));
  }
  scheduleKick();
}

let kickHook: (() => void) | null = null;
/** O worker regista-se aqui para acordar logo após novos e-mails (em vez de esperar pelo intervalo). */
export function onEmailEnqueued(fn: () => void) { kickHook = fn; }
function scheduleKick() {
  // Pequeno atraso: dá tempo à transacção do pedido para fazer commit.
  if (kickHook) setTimeout(kickHook, 1500).unref?.();
}

/* ─────────────────────── Destinatários e dados do documento ─────────────────────── */

type Prefs = Record<string, unknown> | null | undefined;

/**
 * Desliga os e-mails do utilizador. Sem `event`, desliga todos (`email: false`); com `event`,
 * desliga só esse tipo (`email_<evento>: false`). Usado pelo link List-Unsubscribe.
 */
export async function optOutEmail(tx: DB, tenantId: string, userId: string, event?: EmailEventType): Promise<boolean> {
  const u = await tx.query.users.findFirst({
    where: and(eq(users.id, userId), eq(users.tenantId, tenantId)),
    columns: { notificationPreferences: true, isActive: true },
  });
  if (!u || !u.isActive) return false;
  const current = u.notificationPreferences;
  const prefs: Record<string, unknown> = current && typeof current === "object" ? { ...(current as Record<string, unknown>) } : {};
  if (event) prefs[`email_${event}`] = false;
  else prefs.email = false;
  await tx.update(users).set({ notificationPreferences: prefs })
    .where(and(eq(users.id, userId), eq(users.tenantId, tenantId)));
  return true;
}

/** O utilizador pode desligar e-mails em notification_preferences: `email: false` ou `email_<evento>: false`. */
/** Avisos de segurança: saem sempre, mesmo com os e-mails desligados nas preferências. */
// license_alert: sem ele um administrador podia não saber que a organização vai deixar de poder criar documentos.
export const MANDATORY_EMAIL_EVENTS: ReadonlySet<EmailEventType> = new Set(["password_changed", "license_alert"]);

export function wantsEmail(prefs: Prefs, event: EmailEventType): boolean {
  if (MANDATORY_EMAIL_EVENTS.has(event)) return true;
  if (!prefs || typeof prefs !== "object") return true;
  if (prefs.email === false) return false;
  return prefs[`email_${event}`] !== false;
}

async function loadRecipients(tx: DB, tenantId: string, userIds: string[], event: EmailEventType) {
  const ids = [...new Set(userIds.filter(Boolean))];
  if (ids.length === 0) return [];
  const rows = await tx.select({
    id: users.id, email: users.email, fullName: users.fullName, isActive: users.isActive,
    tenantId: users.tenantId, prefs: users.notificationPreferences, language: users.language,
  }).from(users).where(and(inArray(users.id, ids), eq(users.tenantId, tenantId)));
  return rows.filter((u) => u.isActive && isValidEmail(u.email) && wantsEmail(u.prefs as Prefs, event));
}

async function loadDocumentInfo(tx: DB, tenantId: string, documentId: string) {
  const doc = await tx.query.documents.findFirst({
    where: and(eq(documents.id, documentId), eq(documents.tenantId, tenantId)),
    with: { identifier: true },
  });
  if (!doc) return null;
  const [version] = await tx.select({ filename: documentVersions.filename })
    .from(documentVersions)
    .where(eq(documentVersions.documentId, documentId))
    .orderBy(desc(documentVersions.version))
    .limit(1);
  const org = await tx.query.organizations.findFirst({ where: eq(organizations.id, tenantId) });
  const identifier = doc.identifier?.identifier ?? documentId;
  const description = doc.identifier?.description?.trim() || null;
  return {
    doc,
    tenantName: org?.name ?? "DocID",
    identifier,
    title: doc.label?.trim() || version?.filename || identifier,
    summary: description ? description.slice(0, 300) : null,
  };
}

async function userName(tx: DB, userId: string): Promise<string> {
  const u = await tx.query.users.findFirst({ where: eq(users.id, userId), columns: { fullName: true } });
  return u?.fullName ?? "Um utilizador";
}

/* ───────────────────────────── Handlers de eventos ───────────────────────────── */

/**
 * Evento "Documento aprovado". Destinatários: quem carregou o documento e os
 * interessados indicados (requerente do pedido de acesso, autor da partilha), sem o aprovador.
 */
export async function onDocumentApproved(tx: DB, e: {
  tenantId: string;
  documentId: string;
  approvalId: string;
  approverId: string;
  approvedAt: Date;
  notes?: string | null;
  interestedUserIds?: Array<string | null | undefined>;
}): Promise<number> {
  if (!emailNotificationsEnabled()) return 0;
  const info = await loadDocumentInfo(tx, e.tenantId, e.documentId);
  if (!info) return 0;
  const candidateIds = [info.doc.uploadedBy, ...(e.interestedUserIds ?? [])]
    .filter((id): id is string => typeof id === "string" && id !== e.approverId);
  const recipients = await loadRecipients(tx, e.tenantId, candidateIds, "document_approved");
  if (recipients.length === 0) return 0;
  const approverName = await userName(tx, e.approverId);

  for (const r of recipients) {
    const lang = (r as any).language ?? "pt";
    const en = lang === "en";
    const data: DocumentApprovedData & { withLink: boolean } = {
      tenantName: info.tenantName,
      recipientName: r.fullName,
      documentIdentifier: info.identifier,
      documentTitle: info.title,
      approverName,
      approvedAt: e.approvedAt.toISOString(),
      notes: e.notes ?? null,
      withLink: true, // o link assinado é gerado no envio, nunca guardado na BD
    };
    await enqueueEmail(tx, {
      tenantId: e.tenantId,
      eventType: "document_approved",
      recipientEmail: r.email,
      recipientUserId: r.id,
      documentId: e.documentId,
      subject: en ? `Document approved: ${info.identifier}` : `Documento aprovado: ${info.identifier}`,
      templateData: data as unknown as Record<string, unknown>,
      dedupeKey: `approved:${e.approvalId}:${r.id}`,
      language: lang,
    });
  }
  return recipients.length;
}

/**
 * Evento "Documento enviado a um destinatário". Só se chama quando a partilha fica
 * activa (directa, ou depois da aprovação cross-sector): um destinatário nunca recebe
 * um link para um documento a que ainda não tem acesso.
 */
export async function onDocumentShared(tx: DB, e: {
  tenantId: string;
  documentId: string;
  shareId: string;
  senderId: string;
  sharedWithUserId?: string | null;
  sharedWithSectorId?: string | null;
  sharedAt?: Date;
}): Promise<number> {
  if (!emailNotificationsEnabled()) return 0;
  const info = await loadDocumentInfo(tx, e.tenantId, e.documentId);
  if (!info) return 0;

  let candidateIds: string[] = [];
  let sectorName: string | null = null;
  if (e.sharedWithUserId) {
    candidateIds = [e.sharedWithUserId];
  } else if (e.sharedWithSectorId) {
    const sector = await tx.query.sectors.findFirst({
      where: and(eq(sectors.id, e.sharedWithSectorId), eq(sectors.tenantId, e.tenantId)),
    });
    if (!sector) return 0;
    sectorName = sector.name;
    const members = await tx.select({ id: users.id }).from(users)
      .where(and(eq(users.sectorId, e.sharedWithSectorId), eq(users.tenantId, e.tenantId)));
    candidateIds = members.map((m) => m.id);
  }
  candidateIds = candidateIds.filter((id) => id !== e.senderId);
  const recipients = await loadRecipients(tx, e.tenantId, candidateIds, "document_shared");
  if (recipients.length === 0) return 0;
  const senderName = await userName(tx, e.senderId);

  for (const r of recipients) {
    const lang = (r as any).language ?? "pt";
    const en = lang === "en";
    const data: DocumentSharedData & { withLink: boolean } = {
      tenantName: info.tenantName,
      recipientName: r.fullName,
      senderName,
      documentIdentifier: info.identifier,
      documentTitle: info.title,
      summary: info.summary,
      sectorName,
      sharedAt: (e.sharedAt ?? new Date()).toISOString(),
      withLink: true,
    };
    await enqueueEmail(tx, {
      tenantId: e.tenantId,
      eventType: "document_shared",
      recipientEmail: r.email,
      recipientUserId: r.id,
      documentId: e.documentId,
      subject: en ? `${senderName} sent you a document [${info.identifier}]` : `${senderName} enviou-lhe um documento [${info.identifier}]`,
      templateData: data as unknown as Record<string, unknown>,
      dedupeKey: `shared:${e.shareId}:${r.id}`,
      language: lang,
    });
  }
  return recipients.length;
}

/* ───────────────────── Acções que pedem atenção (aviso genérico) ───────────────────── */

const ROLE_LABELS: Record<string, string> = {
  ORG_ADMIN: "Administrador",
  MEMBER: "Membro",
  SECTOR_SUPERVISOR: "Supervisor de sector",
};

async function tenantName(tx: DB, tenantId: string): Promise<string> {
  const org = await tx.query.organizations.findFirst({ where: eq(organizations.id, tenantId), columns: { name: true } });
  return org?.name ?? "DocID";
}

/** Administradores activos da organização (excepto quem fez a acção). */
async function adminIds(tx: DB, tenantId: string, exceptUserId?: string | null): Promise<string[]> {
  const rows = await tx.select({ id: users.id }).from(users)
    .innerJoin(userRoles, eq(userRoles.userId, users.id))
    .innerJoin(roles, eq(roles.id, userRoles.roleId))
    .where(and(
      eq(users.tenantId, tenantId),
      eq(roles.name, "ORG_ADMIN"),
      or(isNull(roles.tenantId), eq(roles.tenantId, tenantId)),
    ));
  return [...new Set(rows.map((r) => r.id))].filter((id) => id !== exceptUserId);
}

type AttentionBase = Omit<AttentionData, "tenantName" | "recipientName">;

/** Põe na fila um aviso genérico para cada destinatário que o quer receber. */
async function enqueueAttention(tx: DB, e: {
  tenantId: string;
  event: EmailEventType;
  recipientIds: Array<string | null | undefined>;
  documentId?: string | null;
  dedupe: string;
  build: AttentionBase | ((lang: string) => AttentionBase);
}): Promise<number> {
  if (!emailNotificationsEnabled()) return 0;
  const recipients = await loadRecipients(tx, e.tenantId, e.recipientIds.filter((id): id is string => !!id), e.event);
  if (recipients.length === 0) return 0;
  const org = await tenantName(tx, e.tenantId);
  for (const r of recipients) {
    const lang = (r as any).language ?? "pt";
    const build = typeof e.build === "function" ? (e.build as (l: string) => AttentionBase)(lang) : e.build;
    const data: AttentionData = { ...build, tenantName: org, recipientName: r.fullName };
    await enqueueEmail(tx, {
      tenantId: e.tenantId,
      eventType: e.event,
      recipientEmail: r.email,
      recipientUserId: r.id,
      documentId: e.documentId ?? null,
      subject: build.subject,
      templateData: data as unknown as Record<string, unknown>,
      dedupeKey: `${e.dedupe}:${r.id}`,
      language: lang,
    });
  }
  return recipients.length;
}

/**
 * Pedido de aprovação: partilha entre sectores (`share`) ou pedido de acesso (`access`).
 * Destinatário: o supervisor que tem de decidir. Sem link: ainda não há decisão a ver.
 */
export async function onApprovalRequested(tx: DB, e: {
  tenantId: string;
  kind: "share" | "access";
  documentId: string;
  approvalId: string;
  supervisorId: string;
  requesterId: string;
  /** Destino da partilha: nome do sector, ou o utilizador destino. */
  targetName?: string | null;
  targetUserId?: string | null;
  at?: Date;
}): Promise<number> {
  if (!emailNotificationsEnabled() || e.supervisorId === e.requesterId) return 0;
  const info = await loadDocumentInfo(tx, e.tenantId, e.documentId);
  if (!info) return 0;
  const who = await userName(tx, e.requesterId);
  const target = e.targetName ?? (e.targetUserId ? await userName(tx, e.targetUserId) : null);
  const share = e.kind === "share";
  if (share) {
    // Também por WhatsApp, a quem o ligou (services/whatsapp.service.ts).
    await enqueueWhatsApp(tx, { tenantId: e.tenantId, userIds: [e.supervisorId], event: "approval_requested",
      params: ["{nome}", who, info.identifier], dedupe: `approval-req:${e.approvalId}` });
  }
  return enqueueAttention(tx, {
    tenantId: e.tenantId,
    event: share ? "approval_requested" : "access_requested",
    recipientIds: [e.supervisorId],
    documentId: e.documentId,
    dedupe: `${share ? "approval-req" : "access-req"}:${e.approvalId}`,
    build: (lang: string) => {
      const en = lang === "en";
      return {
        subject: share
          ? (en ? `Pending approval: ${info.identifier} — ${info.title}` : `Aprovação pendente: ${info.identifier} — ${info.title}`)
          : (en ? `${who} requests access to ${info.identifier}` : `${who} pede acesso a ${info.identifier}`),
        title: share ? (en ? "A document awaits your approval" : "Um documento aguarda a sua aprovação") : (en ? "Request for access to a document" : "Pedido de acesso a um documento"),
        badge: share ? (en ? "Pending approval" : "Aprovação pendente") : (en ? "Access request" : "Pedido de acesso"),
        tone: "warning",
        intro: [share
          ? (en ? `${who} wants to send a document outside the sector. Sharing only becomes active after you approve.` : `${who} quer enviar um documento para fora do sector. A partilha só fica activa depois de a aprovar.`)
          : (en ? `${who} requested access to a document in your sector.` : `${who} pediu acesso a um documento do seu sector.`)],
        rows: [
          [en ? "Document" : "Documento", info.title],
          [en ? "Identifier" : "Identificador", info.identifier],
          [en ? "Requested by" : "Pedido por", who],
          ...(target ? [[en ? "Target" : "Destino", target] as [string, string]] : []),
        ],
        at: (e.at ?? new Date()).toISOString(),
        action: share
          ? (en ? "You can approve or reject with the button below, without opening the app. Sharing only becomes active after your decision." : "Pode aprovar ou recusar no botão abaixo, sem abrir a aplicação. A partilha só fica activa depois da sua decisão.")
          : (en ? "You can approve or reject with the button below, without opening the app." : "Pode aprovar ou recusar no botão abaixo, sem abrir a aplicação."),
        withLink: true,
        linkKind: "approval",
        approvalId: e.approvalId,
        linkLabel: en ? "Approve or reject" : "Aprovar ou recusar",
        linkNote: en ? "The link is personal and expires. You can also decide in the DocID app, under Approvals." : "O link é pessoal e expira. Também pode decidir na aplicação DocID, em Aprovações.",
      };
    },
  });
}

/**
 * Lembrete diário de pedidos à espera há vários dias (jobs/approval-reminders.ts): um e-mail por
 * pessoa e por dia, com a lista. Mesma preferência que "aprovação pendente".
 */
export async function onApprovalReminder(tx: DB, e: {
  tenantId: string; userId: string; day: string;
  items: { identifier: string; days: number }[]; total: number;
}): Promise<number> {
  if (!emailNotificationsEnabled() || e.items.length === 0) return 0;
  const oldest = Math.max(...e.items.map(i => i.days));
  return enqueueAttention(tx, {
    tenantId: e.tenantId,
    event: "approval_requested",
    recipientIds: [e.userId],
    dedupe: `approval-reminder:${e.day}`,
    build: {
      subject: e.total === 1 ? "Lembrete: 1 pedido aguarda a sua decisão" : `Lembrete: ${e.total} pedidos aguardam a sua decisão`,
      title: "Pedidos à espera da sua decisão",
      badge: "Lembrete",
      tone: "warning",
      intro: [`O pedido mais antigo espera há ${oldest} dias. Quem pediu fica parado até decidir; se estiver ausente, pode encaminhar o pedido a outra pessoa.`],
      rows: e.items.slice(0, 10).map(i => [i.identifier, `há ${i.days} dias`] as [string, string]),
      at: new Date().toISOString(),
      action: "Abra a aplicação DocID, em Aprovações, para aprovar, recusar ou encaminhar.",
    },
  });
}

/** Recusa de uma partilha ou de um pedido de acesso. Destinatários: quem pediu / quem carregou. */
export async function onDocumentRejected(tx: DB, e: {
  tenantId: string;
  documentId: string;
  approvalId: string;
  rejecterId: string;
  recipientIds: Array<string | null | undefined>;
  kind: "share" | "access";
  notes?: string | null;
  at?: Date;
}): Promise<number> {
  if (!emailNotificationsEnabled()) return 0;
  const info = await loadDocumentInfo(tx, e.tenantId, e.documentId);
  if (!info) return 0;
  const who = await userName(tx, e.rejecterId);
  return enqueueAttention(tx, {
    tenantId: e.tenantId,
    event: "document_rejected",
    recipientIds: e.recipientIds.filter((id) => id !== e.rejecterId),
    documentId: e.documentId,
    dedupe: `rejected:${e.approvalId}`,
    build: (lang: string) => {
      const en = lang === "en";
      return {
        subject: e.kind === "access"
          ? (en ? `Access request rejected: ${info.identifier}` : `Pedido de acesso recusado: ${info.identifier}`)
          : (en ? `Sharing rejected: ${info.identifier} — ${info.title}` : `Partilha recusada: ${info.identifier} — ${info.title}`),
        title: e.kind === "access" ? (en ? "Your access request was rejected" : "O seu pedido de acesso foi recusado") : (en ? "Document sharing was rejected" : "A partilha do documento foi recusada"),
        badge: en ? "Rejected" : "Recusado",
        tone: "danger",
        intro: [e.kind === "access"
          ? (en ? `${who} rejected the access request to the document.` : `${who} recusou o pedido de acesso ao documento.`)
          : (en ? `${who} rejected sending the document outside the sector. The recipient did not receive access.` : `${who} recusou o envio do documento para fora do sector. O destinatário não recebeu acesso.`)],
        rows: [[en ? "Document" : "Documento", info.title], [en ? "Identifier" : "Identificador", info.identifier], [en ? "Rejected by" : "Recusado por", who]],
        note: e.notes?.trim() ? { label: en ? `Reason given by ${who}` : `Motivo indicado por ${who}`, text: e.notes } : null,
        at: (e.at ?? new Date()).toISOString(),
      };
    },
  });
}

/* ─────────────────────────── Assinatura electrónica (0061) ─────────────────────────── */

/**
 * Pedido de assinatura: só o assinante da vez recebe o e-mail (a assinatura é em sequência).
 * O botão abre o formulário público, com um link assinado que expira.
 */
export async function onSignatureRequested(tx: DB, e: {
  tenantId: string;
  requestId: string;
  signerUserId: string;
}): Promise<number> {
  if (!emailNotificationsEnabled()) return 0;
  const request = await tx.query.signatureRequests.findFirst({
    where: and(eq(signatureRequests.id, e.requestId), eq(signatureRequests.tenantId, e.tenantId)),
    with: { document: { with: { identifier: true } }, creator: true },
  });
  if (!request || request.status !== "pending") return 0;
  const info = await loadDocumentInfo(tx, e.tenantId, request.documentId);
  if (!info) return 0;
  const who = request.creator?.fullName ?? "Um colega";
  return enqueueAttention(tx, {
    tenantId: e.tenantId,
    event: "signature_requested",
    recipientIds: [e.signerUserId],
    documentId: request.documentId,
    dedupe: `signature-req:${request.id}:${new Date().toISOString().slice(0, 10)}`,
    build: {
      subject: `Assinatura pedida: ${info.identifier} — ${request.title}`,
      title: "Pediu-se a sua assinatura",
      badge: "Assinatura",
      tone: "info",
      intro: [`${who} pediu a sua assinatura em "${request.title}". Pode assinar ou recusar no botão abaixo, sem abrir a aplicação.`],
      rows: [
        ["Documento", info.title],
        ["Identificador", info.identifier],
        ["Pedido", request.title],
        ["Pedido por", who],
        ["Prazo", shortDate(request.expiresAt)],
      ],
      note: request.message?.trim() ? { label: `Mensagem de ${who}`, text: request.message } : null,
      action: "Leia o documento na aplicação DocID antes de assinar. O registo da assinatura guarda o seu nome, a hora e o endereço IP.",
      withLink: true,
      linkKind: "sign",
      requestId: request.id,
      linkLabel: "Assinar ou recusar",
      linkNote: "O link é pessoal e expira. Também pode responder na aplicação DocID, em Assinaturas.",
      at: new Date().toISOString(),
    },
  });
}

/** Todas as assinaturas recolhidas: aviso a quem pediu e a todos os assinantes. */
export async function onSignatureCompleted(tx: DB, e: {
  tenantId: string;
  requestId: string;
}): Promise<number> {
  if (!emailNotificationsEnabled()) return 0;
  const request = await tx.query.signatureRequests.findFirst({
    where: and(eq(signatureRequests.id, e.requestId), eq(signatureRequests.tenantId, e.tenantId)),
  });
  if (!request) return 0;
  const info = await loadDocumentInfo(tx, e.tenantId, request.documentId);
  if (!info) return 0;
  const signers = await tx.select({ userId: signatureSigners.userId }).from(signatureSigners)
    .where(and(eq(signatureSigners.requestId, request.id), eq(signatureSigners.tenantId, e.tenantId)));
  return enqueueAttention(tx, {
    tenantId: e.tenantId,
    event: "signature_completed",
    recipientIds: [request.createdBy, ...signers.map((s) => s.userId)],
    documentId: request.documentId,
    dedupe: `signature-done:${request.id}`,
    build: {
      subject: `Assinaturas concluídas: ${info.identifier} — ${request.title}`,
      title: "O pedido de assinatura está concluído",
      badge: "Assinatura",
      tone: "success",
      intro: ["Todas as pessoas assinaram este pedido. O certificado com os hashes de cada assinatura fica na aplicação DocID."],
      rows: [
        ["Documento", info.title],
        ["Identificador", info.identifier],
        ["Pedido", request.title],
        ["Assinantes", String(signers.length)],
      ],
      action: "Abra o documento na aplicação DocID, em Assinaturas, para descarregar o certificado.",
      withLink: true,
      requestId: request.id,
      linkLabel: "Ver documento",
      at: new Date().toISOString(),
    },
  });
}

/** Um assinante recusou: aviso a quem criou o pedido, com o motivo. */
export async function onSignatureDeclined(tx: DB, e: {
  tenantId: string;
  requestId: string;
  signerUserId: string;
  reason?: string | null;
}): Promise<number> {
  if (!emailNotificationsEnabled()) return 0;
  const request = await tx.query.signatureRequests.findFirst({
    where: and(eq(signatureRequests.id, e.requestId), eq(signatureRequests.tenantId, e.tenantId)),
    with: { creator: true },
  });
  if (!request) return 0;
  const info = await loadDocumentInfo(tx, e.tenantId, request.documentId);
  if (!info) return 0;
  const who = await userName(tx, e.signerUserId);
  return enqueueAttention(tx, {
    tenantId: e.tenantId,
    event: "signature_declined",
    recipientIds: [request.createdBy],
    documentId: request.documentId,
    dedupe: `signature-declined:${request.id}`,
    build: {
      subject: `Assinatura recusada: ${info.identifier} — ${request.title}`,
      title: "Uma assinatura foi recusada",
      badge: "Recusado",
      tone: "danger",
      intro: [`${who} recusou assinar "${request.title}". O pedido fica fechado; crie um novo se ainda precisar das assinaturas.`],
      rows: [
        ["Documento", info.title],
        ["Identificador", info.identifier],
        ["Pedido", request.title],
        ["Recusado por", who],
      ],
      note: e.reason?.trim() ? { label: `Motivo indicado por ${who}`, text: e.reason } : null,
      at: new Date().toISOString(),
    },
  });
}

/**
 * Resumo diário do que cada pessoa tem por fazer (jobs/daily-digest.ts): aprovações à espera e
 * pedidos de assinatura prontos a assinar. Só sai se a lista não estiver vazia.
 */
export async function onDailyDigest(tx: DB, e: {
  tenantId: string;
  userId: string;
  day: string;
  approvals: { identifier: string; days: number }[];
  signatures: { identifier: string; title: string; daysLeft: number }[];
}): Promise<number> {
  if (!emailNotificationsEnabled() || (e.approvals.length === 0 && e.signatures.length === 0)) return 0;
  const total = e.approvals.length + e.signatures.length;
  const early = e.signatures.filter((s) => s.daysLeft <= 2).length;
  const rows: Array<[string, string]> = [
    ...e.approvals.slice(0, 8).map((a): [string, string] => [a.identifier, a.days === 0 ? "aprovação pedida hoje" : `aprovação à espera há ${a.days} dia${a.days === 1 ? "" : "s"}`]),
    ...e.signatures.slice(0, 8).map((s): [string, string] => [
      `${s.identifier}${s.title ? ` — ${s.title}` : ""}`,
      s.daysLeft === 0 ? "assinar hoje (último dia)" : `assinar em ${s.daysLeft} dia${s.daysLeft === 1 ? "" : "s"}`,
    ]),
  ];
  return enqueueAttention(tx, {
    tenantId: e.tenantId,
    event: "daily_digest",
    recipientIds: [e.userId],
    dedupe: `daily-digest:${e.day}`,
    build: {
      subject: total === 1 ? "Resumo do dia: 1 tarefa à sua espera" : `Resumo do dia: ${total} tarefas à sua espera`,
      title: "O que tem por fazer hoje",
      badge: "Resumo diário",
      tone: early > 0 ? "warning" : "info",
      intro: [
        e.approvals.length ? `${e.approvals.length} pedido${e.approvals.length === 1 ? "" : "s"} de aprovação à espera da sua decisão.` : "Sem aprovações à espera.",
        e.signatures.length ? `${e.signatures.length} documento${e.signatures.length === 1 ? "" : "s"} pronto${e.signatures.length === 1 ? "" : "s"} a assinar.` : "Sem assinaturas à espera.",
      ],
      rows,
      action: "Abra a aplicação DocID para decidir ou assinar. Se hoje não puder, encaminhe o pedido a outra pessoa.",
      at: new Date().toISOString(),
    },
  });
}

/** Password alterada ou reposta. Aviso de segurança obrigatório para o próprio utilizador. */
export async function onPasswordChanged(tx: DB, e: {
  tenantId: string;
  userId: string;
  via: "change" | "reset";
  ip?: string | null;
  at?: Date;
}): Promise<number> {
  const at = e.at ?? new Date();
  return enqueueAttention(tx, {
    tenantId: e.tenantId,
    event: "password_changed",
    recipientIds: [e.userId],
    dedupe: `password:${e.userId}:${at.getTime()}`,
    build: (lang: string) => {
      const en = lang === "en";
      return {
        subject: en ? "Your DocID account password was changed" : "A password da sua conta DocID foi alterada",
        title: en ? "Password changed" : "Password alterada",
        badge: en ? "Security" : "Segurança",
        tone: "info",
        intro: [e.via === "reset"
          ? (en ? "Your account password was reset with a code sent to this email." : "A password da sua conta foi reposta com um código enviado para este e-mail.")
          : (en ? "Your account password was changed." : "A password da sua conta foi alterada.")],
        rows: e.ip ? [[en ? "IP address" : "Endereço IP", e.ip]] : [],
        at: at.toISOString(),
        action: en ? "If this was not you, ask an organization administrator to block the account and reset the password. Sessions open on other computers have already been terminated." : "Se não foi você, peça já a um administrador da organização para bloquear a conta e repor a password. As sessões abertas noutros computadores já foram terminadas.",
      };
    },
  });
}

/** Nova função atribuída a um utilizador (ex.: Administrador, Supervisor de sector). */
export async function onRoleGranted(tx: DB, e: {
  tenantId: string;
  userId: string;
  roleId: string;
  grantedBy: string;
  sectorId?: string | null;
  userRoleId: string;
}): Promise<number> {
  if (!emailNotificationsEnabled() || e.userId === e.grantedBy) return 0;
  const role = await tx.query.roles.findFirst({ where: eq(roles.id, e.roleId), columns: { name: true } });
  if (!role) return 0;
  const label = ROLE_LABELS[role.name] ?? role.name;
  const sector = e.sectorId
    ? await tx.query.sectors.findFirst({ where: and(eq(sectors.id, e.sectorId), eq(sectors.tenantId, e.tenantId)), columns: { name: true } })
    : null;
  const who = await userName(tx, e.grantedBy);
  return enqueueAttention(tx, {
    tenantId: e.tenantId,
    event: "role_granted",
    recipientIds: [e.userId],
    dedupe: `role:${e.userRoleId}`,
    build: {
      subject: `Tem uma nova função no DocID: ${label}`,
      title: "Recebeu uma nova função",
      badge: "Permissões",
      tone: "info",
      intro: [`${who} atribuiu-lhe a função ${label}${sector ? ` no sector ${sector.name}` : ""}.`],
      rows: [["Função", label], ...(sector ? [["Sector", sector.name] as [string, string]] : []), ["Atribuída por", who]],
      at: new Date().toISOString(),
      action: "As novas permissões ficam disponíveis da próxima vez que abrir a aplicação DocID.",
    },
  });
}

/** Novo computador registado na organização. Destinatários: os administradores. */
export async function onDeviceRegistered(tx: DB, e: {
  tenantId: string;
  deviceId: string;
  deviceName: string;
  userId: string;
  ip?: string | null;
}): Promise<number> {
  if (!emailNotificationsEnabled()) return 0;
  const who = await userName(tx, e.userId);
  return enqueueAttention(tx, {
    tenantId: e.tenantId,
    event: "device_registered",
    recipientIds: await adminIds(tx, e.tenantId, e.userId),
    dedupe: `device:${e.deviceId}`,
    build: {
      subject: `Novo computador registado: ${e.deviceName}`,
      title: "Novo computador na organização",
      badge: "Segurança",
      tone: "warning",
      intro: [`${who} registou um novo computador. A partir dele é possível gerar identificadores, incluindo sem ligação à internet.`],
      rows: [["Computador", e.deviceName], ["Registado por", who], ...(e.ip ? [["Endereço IP", e.ip] as [string, string]] : [])],
      at: new Date().toISOString(),
      action: "Se não reconhece este computador, desactive-o em Configurações › Dispositivos.",
    },
  });
}

/** Identificador anulado (afecta a numeração, incluindo a fiscal). Destinatários: os administradores. */
/** QR de autenticidade revogado (semana 3): avisa os outros administradores. */
export async function onIdentifierRevoked(tx: DB, e: {
  tenantId: string;
  identifier: string;
  userId: string;
  reason: string;
}): Promise<number> {
  if (!emailNotificationsEnabled()) return 0;
  const who = await userName(tx, e.userId);
  return enqueueAttention(tx, {
    tenantId: e.tenantId,
    event: "identifier_cancelled", // mesmo tipo de aviso (migração 0031); texto próprio
    recipientIds: await adminIds(tx, e.tenantId, e.userId),
    dedupe: `revoke:${e.identifier}`,
    build: {
      subject: `Documento revogado: ${e.identifier}`,
      title: "Um documento foi revogado",
      badge: "Revogação",
      tone: "warning",
      intro: [`${who} revogou ${e.identifier}. Quem ler o QR de autenticidade passa a ver "revogado".`],
      rows: [["Identificador", e.identifier], ["Revogado por", who]],
      note: { label: "Motivo", text: e.reason },
      at: new Date().toISOString(),
    },
  });
}

export async function onIdentifierCancelled(tx: DB, e: {
  tenantId: string;
  identifier: string;
  userId: string;
  reason?: string | null;
}): Promise<number> {
  if (!emailNotificationsEnabled()) return 0;
  const who = await userName(tx, e.userId);
  return enqueueAttention(tx, {
    tenantId: e.tenantId,
    event: "identifier_cancelled",
    recipientIds: await adminIds(tx, e.tenantId, e.userId),
    dedupe: `cancel:${e.identifier}`,
    build: {
      subject: `Identificador anulado: ${e.identifier}`,
      title: "Um identificador foi anulado",
      badge: "Anulação",
      tone: "warning",
      intro: [`${who} anulou o identificador ${e.identifier}. O número não volta a ser usado e fica registado na auditoria.`],
      rows: [["Identificador", e.identifier], ["Anulado por", who]],
      note: e.reason?.trim() ? { label: "Motivo", text: e.reason } : null,
      at: new Date().toISOString(),
    },
  });
}

/**
 * Documento a expirar (jobs/document-expiry.ts): faltam 30 dias, faltam 7 dias, ou expirou.
 * Destinatários: quem criou o identificador, quem carregou o documento e o supervisor do sector.
 */
export async function onDocumentExpiring(tx: DB, e: {
  tenantId: string;
  identifier: string;
  documentId?: string | null;
  /** AAAA-MM-DD */
  validUntil: string;
  daysLeft: number;
  stage: 1 | 2 | 3;
  counterparty?: string | null;
  categoryName?: string | null;
  recipientIds: Array<string | null | undefined>;
}): Promise<number> {
  if (!emailNotificationsEnabled()) return 0;
  const when = shortDate(new Date(`${e.validUntil}T12:00:00Z`));
  const expired = e.stage === 3;
  const left = e.daysLeft === 0 ? "expira hoje" : e.daysLeft === 1 ? "expira amanhã" : `expira daqui a ${e.daysLeft} dias`;
  await enqueueWhatsApp(tx, { tenantId: e.tenantId, userIds: e.recipientIds, event: "document_expiring",
    params: ["{nome}", e.identifier, e.categoryName ?? "documento", expired ? `expirou a ${when}` : `${left} (${when})`],
    dedupe: `expiry:${e.identifier}:${e.validUntil}:${e.stage}` });
  return enqueueAttention(tx, {
    tenantId: e.tenantId,
    event: "document_expiring",
    recipientIds: e.recipientIds,
    documentId: e.documentId ?? null,
    dedupe: `expiry:${e.identifier}:${e.validUntil}:${e.stage}`,
    build: {
      subject: expired ? `Documento expirado: ${e.identifier}` : `Documento a expirar: ${e.identifier} (${when})`,
      title: expired ? "Um documento expirou" : "Um documento está a expirar",
      badge: expired ? "Expirado" : "Validade",
      tone: "warning",
      intro: [expired
        ? `O documento ${e.identifier} expirou a ${when}. Se já foi renovado, actualize a validade na aplicação.`
        : `O documento ${e.identifier} ${left} (${when}). Trate da renovação a tempo.`],
      rows: [
        ["Identificador", e.identifier],
        ...(e.categoryName ? [["Tipo", e.categoryName] as [string, string]] : []),
        ...(e.counterparty ? [["Outra parte", e.counterparty] as [string, string]] : []),
        ["Válido até", when],
      ],
      action: "Abra o documento na aplicação DocID para o renovar ou actualizar a validade.",
      at: new Date().toISOString(),
    },
  });
}

/**
 * Resumo semanal de validades (jobs/expiry-digest.ts): os documentos de quem os criou ou supervisiona
 * que expiram nos próximos 30 dias ou expiraram na última semana. Um por pessoa e por semana;
 * mesma preferência que "documento a expirar".
 */
export async function onExpiryDigest(tx: DB, e: {
  tenantId: string; userId: string; week: string;
  items: { identifier: string; validUntil: string; daysLeft: number; categoryName: string | null }[];
}): Promise<number> {
  if (!emailNotificationsEnabled() || e.items.length === 0) return 0;
  const expired = e.items.filter(i => i.daysLeft < 0).length;
  const soon = e.items.length - expired;
  const parts = [soon ? `${soon} a expirar nos próximos 30 dias` : null, expired ? `${expired} expirado${expired === 1 ? "" : "s"} na última semana` : null].filter(Boolean);
  return enqueueAttention(tx, {
    tenantId: e.tenantId,
    event: "document_expiring",
    recipientIds: [e.userId],
    dedupe: `expiry-digest:${e.week}`,
    build: {
      subject: `Resumo semanal de validades: ${parts.join(", ")}`,
      title: "Validades desta semana",
      badge: "Resumo semanal",
      tone: "warning",
      intro: [`Documentos seus ou do seu setor: ${parts.join(" e ")}.`],
      rows: e.items.slice(0, 15).map(i => [
        `${i.identifier}${i.categoryName ? ` (${i.categoryName})` : ""}`,
        i.daysLeft < 0 ? `expirou a ${shortDate(new Date(`${i.validUntil}T12:00:00Z`))}`
          : i.daysLeft === 0 ? "expira hoje" : `expira a ${shortDate(new Date(`${i.validUntil}T12:00:00Z`))} (${i.daysLeft} dias)`,
      ] as [string, string]),
      action: "Abra a aplicação DocID, em Documentos → Validade, para ver todos e renovar.",
      at: new Date().toISOString(),
    },
  });
}

/** Data por extenso curta (dd/mm/aaaa), no fuso dos e-mails. */
function shortDate(d: Date): string {
  return new Intl.DateTimeFormat("pt-PT", { timeZone: process.env.EMAIL_TIMEZONE || "Africa/Luanda", day: "2-digit", month: "2-digit", year: "numeric" }).format(d);
}

/**
 * Licença a terminar / em tolerância / em só consulta. Destinatários: todos os
 * administradores (aviso obrigatório). Ver jobs/license-alerts.ts.
 */
export async function onLicenseAlert(tx: DB, e: {
  tenantId: string;
  milestone: import("../../jobs/license-alerts").LicenseMilestone;
  key: string;
  validUntil: Date;
  now: Date;
}): Promise<number> {
  const org = await tx.query.organizations.findFirst({
    where: eq(organizations.id, e.tenantId),
    columns: { name: true, licenseNumber: true },
    with: { plan: true },
  });
  if (!org) return 0;
  const m = e.milestone;
  const until = shortDate(e.validUntil);
  const rows: Array<[string, string]> = [
    ["Organização", org.name],
    ...(org.licenseNumber ? [["Licença", org.licenseNumber] as [string, string]] : []),
    ...(org.plan?.name ? [["Plano", org.plan.name] as [string, string]] : []),
    ["Válida até", until],
  ];
  const renew = "Para renovar: na aplicação DocID, Configurações › Organização › \"Renovar / Actualizar\".";
  const readOnly = "Em só consulta continua a entrar, ver e descarregar documentos, mas não pode criar documentos nem identificadores.";

  let build: AttentionBase;
  if (m.kind === "expiring") {
    const dias = m.daysLeft <= 1 ? (m.daysLeft === 1 ? "amanhã" : "hoje") : `daqui a ${m.daysLeft} dias`;
    build = {
      subject: m.daysLeft <= 1 ? `A licença do DocID termina ${dias}` : `A licença do DocID termina daqui a ${m.daysLeft} dias`,
      title: "A licença está a terminar",
      badge: "Licença",
      tone: m.bucket <= 3 ? "danger" : "warning",
      intro: [
        `A licença de ${org.name} termina ${dias} (${until}).`,
        `Depois disso há um período de tolerância; no fim dele a organização passa a só consulta. ${readOnly}`,
      ],
      rows,
      action: renew,
    };
  } else if (m.kind === "grace" || m.kind === "grace_last") {
    const last = m.kind === "grace_last";
    build = {
      subject: last ? "Último dia de tolerância da licença do DocID" : "A licença do DocID terminou: período de tolerância",
      title: last ? "Último dia de tolerância" : "A licença terminou",
      badge: "Licença",
      tone: "danger",
      intro: [
        last
          ? `A licença de ${org.name} terminou a ${until} e a tolerância acaba a ${shortDate(m.graceUntil)}. A partir daí a organização passa a só consulta.`
          : `A licença de ${org.name} terminou a ${until}. Tudo continua a funcionar até ${shortDate(m.graceUntil)}; depois a organização passa a só consulta.`,
        readOnly,
      ],
      rows: [...rows, ["Tolerância até", shortDate(m.graceUntil)]],
      action: renew,
    };
  } else {
    build = {
      subject: "A organização está em só consulta no DocID",
      title: "Organização em só consulta",
      badge: "Licença",
      tone: "danger",
      intro: [`A licença de ${org.name} terminou a ${until} e o período de tolerância acabou.`, readOnly],
      rows,
      action: `${renew} Assim que a renovação for aprovada, tudo volta a funcionar.`,
    };
  }
  const admins = await adminIds(tx, e.tenantId);
  const waState = m.kind === "expiring" ? `termina a ${until}`
    : m.kind === "read_only" ? "está em só consulta"
    : `terminou a ${until} e está em tolerância até ${shortDate(m.graceUntil)}`;
  await enqueueWhatsApp(tx, { tenantId: e.tenantId, userIds: admins, event: "license_alert",
    params: ["{nome}", org.name, waState], dedupe: `license:${e.validUntil.toISOString().slice(0, 10)}:${e.key}` });
  return enqueueAttention(tx, {
    tenantId: e.tenantId,
    event: "license_alert",
    recipientIds: admins,
    dedupe: `license:${e.validUntil.toISOString().slice(0, 10)}:${e.key}`,
    build: { ...build, at: e.now.toISOString() },
  });
}

/**
 * Taxa de falhas de entrega alta (0068). Destinatários: todos os administradores.
 * Ver jobs/delivery-alerts.ts, que mede a janela e garante um aviso por dia.
 */
export async function onDeliveryAlert(tx: DB, e: {
  tenantId: string;
  windowHours: number;
  total: number;
  failed: number;
  rate: number;
  day: string;
  now: Date;
}): Promise<number> {
  if (!emailNotificationsEnabled()) return 0;
  const pct = Math.round(e.rate * 100);
  return enqueueAttention(tx, {
    tenantId: e.tenantId,
    event: "delivery_alert",
    recipientIds: await adminIds(tx, e.tenantId),
    dedupe: `delivery-alert:${e.day}`,
    build: {
      subject: `Taxa de falhas de entrega de e-mail em ${pct}%`,
      title: "Muitos e-mails não estão a chegar",
      badge: "E-mail",
      tone: "danger",
      intro: [
        `Nas últimas ${e.windowHours} horas, ${e.failed} de ${e.total} e-mails não foram entregues.`,
        "Isto costuma vir do domínio do remetente, do servidor de envio ou de endereços inválidos.",
      ],
      rows: [
        ["E-mails no período", String(e.total)],
        ["Falhas", String(e.failed)],
        ["Taxa de falhas", `${pct}%`],
      ],
      action: "Veja Configurações › E-mail: teste o envio, confirme o domínio do remetente e a lista de endereços bloqueados.",
      at: e.now.toISOString(),
    },
  });
}

/**
 * Relatório pronto (0069): envia aos administradores o relatório em PDF.
 * O PDF é gerado no worker a partir de `period`/`month` em templateData.
 */
export async function onReportReady(tx: DB, e: {
  tenantId: string;
  period: "weekly" | "monthly";
  month: string;
  now?: Date;
}): Promise<number> {
  if (!emailNotificationsEnabled()) return 0;
  const now = e.now ?? new Date();
  const label = e.period === "monthly" ? "mensal" : "semanal";
  return enqueueAttention(tx, {
    tenantId: e.tenantId,
    event: "report_ready",
    recipientIds: await adminIds(tx, e.tenantId),
    dedupe: `report-ready:${e.period}:${e.month}`,
    build: {
      subject: `Relatório ${label}: ${e.month}`,
      title: "Relatório pronto",
      badge: "Relatório",
      tone: "info",
      intro: [`O relatório ${label} da organização está em anexo a este e-mail (PDF).`],
      rows: [["Período", e.month]],
      month: e.month,
      action: "Abra o anexo para consultar os números da organização.",
      at: now.toISOString(),
    },
  });
}

/**
 * Novo comentário num documento (0071): avisa quem carregou o documento.
 * O comentário pode vir da aplicação ou de uma resposta por e-mail.
 */
export async function onDocumentCommented(tx: DB, e: {
  tenantId: string;
  documentId: string;
  commenterId: string | null;
  body: string;
  viaEmail?: boolean;
}): Promise<number> {
  if (!emailNotificationsEnabled()) return 0;
  const info = await loadDocumentInfo(tx, e.tenantId, e.documentId);
  if (!info) return 0;
  const commenterName = e.commenterId ? await userName(tx, e.commenterId) : (e.viaEmail ? "Um destinatário por e-mail" : "Um utilizador");
  if (info.doc.uploadedBy && info.doc.uploadedBy === e.commenterId) return 0;
  return enqueueAttention(tx, {
    tenantId: e.tenantId,
    event: "document_commented",
    recipientIds: info.doc.uploadedBy ? [info.doc.uploadedBy] : [],
    documentId: e.documentId,
    dedupe: `comment:${e.documentId}:${Date.now()}`,
    build: (lang: string) => {
      const en = lang === "en";
      return {
        subject: en ? `New comment on ${info.identifier}` : `Novo comentário em ${info.identifier}`,
        title: en ? "New comment on a document" : "Novo comentário num documento",
        badge: en ? "Comment" : "Comentário",
        tone: "info",
        intro: [en ? `${commenterName} commented on document ${info.identifier}.` : `${commenterName} comentou o documento ${info.identifier}.`],
        rows: [[en ? "Document" : "Documento", info.title], [en ? "Comment" : "Comentário", e.body.slice(0, 400)]],
        action: en ? "Open the document in the DocID app to reply." : "Abra o documento na aplicação DocID para responder.",
        withLink: true,
        linkLabel: en ? "View document" : "Ver documento",
        at: new Date().toISOString(),
      };
    },
  });
}

/**
 * Licença suspensa pela provedora (painel ou plataforma): avisa logo todos os
 * administradores (obrigatório). Chamar só na passagem para "suspensa", não em cada gravação.
 */
export async function onLicenseSuspended(tx: DB, e: { tenantId: string; at?: Date }): Promise<number> {
  const org = await tx.query.organizations.findFirst({
    where: eq(organizations.id, e.tenantId),
    columns: { name: true, licenseNumber: true },
  });
  if (!org) return 0;
  const at = e.at ?? new Date();
  const contacto = process.env.LICENSE_SUPPORT_CONTACT || "o suporte DocID";
  return enqueueAttention(tx, {
    tenantId: e.tenantId,
    event: "license_alert",
    recipientIds: await adminIds(tx, e.tenantId),
    dedupe: `license-suspended:${at.getTime()}`,
    build: {
      subject: "A licença do DocID foi suspensa",
      title: "Licença suspensa",
      badge: "Licença",
      tone: "danger",
      intro: [
        `A licença de ${org.name} foi suspensa pela DocID e a organização passou a só consulta.`,
        "Continua a entrar, ver e descarregar documentos, mas não pode criar documentos nem identificadores.",
      ],
      rows: [["Organização", org.name], ...(org.licenseNumber ? [["Licença", org.licenseNumber] as [string, string]] : [])],
      at: at.toISOString(),
      action: `Para saber o motivo e reactivar a licença, contacte ${contacto}.`,
    },
  });
}
