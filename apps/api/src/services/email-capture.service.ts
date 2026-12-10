/**
 * Captura de documentos por e-mail (0055).
 *
 * A caixa de cada organização tem um endereço e um segredo. O fornecedor de e-mail entrega o
 * e-mail em JSON no webhook público; aqui aplicam-se as regras (remetente, assunto), arquiva-se
 * cada anexo como documento novo e o mesmo e-mail nunca é arquivado duas vezes (message_id).
 */
import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import type { DB } from "../db";
import type { AuthPayload } from "../middleware/auth";
import { lookupDb } from "../db";
import {
  auditLogs, categories, documents, emailCaptureAccounts, emailCaptureMessages, emailCaptureRules, identifiers, users,
} from "../db/schema";
import { getFreshRoles } from "../middleware/auth";
import { isTenantAdmin } from "./access-decision.service";
import { attachDocument, createDocumentVersion } from "./attachment.service";
import { generateIdentifier } from "./identifier.service";
import { suggestCategory } from "./classifier.service";
import * as mailer from "./mailer.service";

export const MAX_ATTACHMENTS = 10;
export const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024;

export type CaptureError = { httpStatus: number; error: { code: string; message: string } };
const fail = (httpStatus: number, code: string, message: string): CaptureError => ({ httpStatus, error: { code, message } });

export interface CaptureAttachment { filename: string; contentType: string; contentBase64: string }
export interface CapturePayload {
  messageId: string;
  from: string;
  subject?: string;
  receivedAt?: string;
  attachments: CaptureAttachment[];
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const BASE64_RE = /^[A-Za-z0-9+/=\r\n]+$/;

export function normalizeAddress(raw: string): string {
  const match = String(raw ?? "").match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/);
  return (match ? match[0] : String(raw ?? "")).trim().toLowerCase();
}

/** A primeira regra activa (menor prioridade) que casa com o remetente e o assunto. */
export function matchCaptureRule<T extends { senderContains: string | null; subjectContains: string | null; priority: number }>(
  rules: T[], from: string, subject: string | null,
): T | null {
  const f = normalizeAddress(from);
  const s = (subject ?? "").toLowerCase();
  return [...rules]
    .filter((r) => r.senderContains || r.subjectContains)
    .sort((a, b) => a.priority - b.priority)
    .find((r) =>
      (!r.senderContains || f.includes(r.senderContains.trim().toLowerCase()))
      && (!r.subjectContains || s.includes(r.subjectContains.trim().toLowerCase())))
    ?? null;
}

/** Valida o corpo do webhook e devolve tudo o que é preciso para arquivar. */
export function parseCapturePayload(body: any): CapturePayload | CaptureError {
  const messageId = String(body?.messageId ?? "").trim();
  if (!messageId || messageId.length > 300) return fail(400, "MISSING_MESSAGE_ID", "O e-mail tem de trazer messageId.");
  const from = normalizeAddress(body?.from ?? "");
  if (!EMAIL_RE.test(from)) return fail(400, "INVALID_FROM", "O remetente não é um e-mail válido.");
  const raw = Array.isArray(body?.attachments) ? body.attachments : [];
  if (raw.length > MAX_ATTACHMENTS) return fail(413, "TOO_MANY_ATTACHMENTS", `No máximo ${MAX_ATTACHMENTS} anexos por e-mail.`);
  const attachments: CaptureAttachment[] = [];
  for (const a of raw) {
    const content = String(a?.contentBase64 ?? "").replace(/\s+/g, "");
    if (!content || !BASE64_RE.test(content)) return fail(400, "INVALID_ATTACHMENT", "Anexo sem conteúdo base64 válido.");
    if (Buffer.byteLength(content, "base64") > MAX_ATTACHMENT_BYTES) {
      return fail(413, "ATTACHMENT_TOO_LARGE", "Um anexo passa dos 15 MB.");
    }
    attachments.push({
      filename: String(a?.filename ?? "anexo").replace(/[/\\]/g, "_").slice(0, 200) || "anexo",
      contentType: String(a?.contentType ?? "application/octet-stream").slice(0, 120),
      contentBase64: content,
    });
  }
  return {
    messageId,
    from,
    subject: body?.subject ? String(body.subject).slice(0, 300) : undefined,
    receivedAt: body?.receivedAt ? String(body.receivedAt) : undefined,
    attachments,
  };
}

export const hashSecret = (secret: string) => createHash("sha256").update(secret).digest("hex");

export async function listEmailCaptureAccounts(tx: DB, tenantId: string) {
  return tx.select({
    id: emailCaptureAccounts.id, name: emailCaptureAccounts.name, address: emailCaptureAccounts.address,
    secretPrefix: emailCaptureAccounts.secretPrefix, defaultCategoryId: emailCaptureAccounts.defaultCategoryId,
    defaultSectorId: emailCaptureAccounts.defaultSectorId, active: emailCaptureAccounts.active,
    createdAt: emailCaptureAccounts.createdAt, lastReceivedAt: emailCaptureAccounts.lastReceivedAt,
    categoryName: categories.name,
  }).from(emailCaptureAccounts)
    .leftJoin(categories, eq(categories.id, emailCaptureAccounts.defaultCategoryId))
    .where(eq(emailCaptureAccounts.tenantId, tenantId))
    .orderBy(desc(emailCaptureAccounts.createdAt));
}

export async function createEmailCaptureAccount(
  tx: DB, auth: AuthPayload, tenantId: string,
  body: { name: string; address: string; defaultCategoryId?: string; defaultSectorId?: string; autoReply?: boolean },
  clientIp: string | null,
): Promise<{ ok: true; account: typeof emailCaptureAccounts.$inferSelect; secret: string } | CaptureError> {
  const roles = await getFreshRoles(auth.userId, auth.tenantId, tx);
  if (!isTenantAdmin(roles)) return fail(403, "FORBIDDEN", "Só um administrador cria caixas de captura.");
  const address = normalizeAddress(body.address);
  if (!EMAIL_RE.test(address)) return fail(400, "INVALID_ADDRESS", "Endereço de e-mail inválido.");
  if (body.defaultCategoryId) {
    const [cat] = await tx.select({ id: categories.id }).from(categories).where(eq(categories.id, body.defaultCategoryId));
    if (!cat) return fail(400, "UNKNOWN_CATEGORY", "Categoria desconhecida.");
  }
  const secret = `emc_${randomBytes(24).toString("hex")}`;
  const [account] = await tx.insert(emailCaptureAccounts).values({
    tenantId, name: body.name.trim().slice(0, 120) || address, address,
    secretHash: hashSecret(secret), secretPrefix: secret.slice(0, 12),
    defaultCategoryId: body.defaultCategoryId || null, defaultSectorId: body.defaultSectorId || null,
    autoReply: body.autoReply ?? false,
    createdBy: auth.userId,
  }).returning();
  await tx.insert(auditLogs).values({
    tenantId, userId: auth.userId, action: "EMAIL_CAPTURE_ACCOUNT_CREATED", resource: "email_capture_accounts",
    resourceId: account.id, metadata: JSON.stringify({ address }), ip: clientIp ?? "",
  });
  return { ok: true, account, secret };
}

export async function updateEmailCaptureAccount(
  tx: DB, auth: AuthPayload, tenantId: string, id: string, body: { active?: boolean; name?: string; autoReply?: boolean },
): Promise<typeof emailCaptureAccounts.$inferSelect | CaptureError> {
  const roles = await getFreshRoles(auth.userId, auth.tenantId, tx);
  if (!isTenantAdmin(roles)) return fail(403, "FORBIDDEN", "Só um administrador altera caixas de captura.");
  const [existing] = await tx.select().from(emailCaptureAccounts).where(and(
    eq(emailCaptureAccounts.id, id), eq(emailCaptureAccounts.tenantId, tenantId),
  ));
  if (!existing) return fail(404, "NOT_FOUND", "Caixa não encontrada.");
  const [row] = await tx.update(emailCaptureAccounts).set({
    active: body.active ?? existing.active, name: body.name?.trim().slice(0, 120) || existing.name,
    autoReply: body.autoReply ?? existing.autoReply,
  }).where(and(eq(emailCaptureAccounts.id, id), eq(emailCaptureAccounts.tenantId, tenantId))).returning();
  return row;
}

export async function listEmailCaptureRules(tx: DB, tenantId: string) {
  return tx.select({
    id: emailCaptureRules.id, accountId: emailCaptureRules.accountId, name: emailCaptureRules.name,
    priority: emailCaptureRules.priority, senderContains: emailCaptureRules.senderContains,
    subjectContains: emailCaptureRules.subjectContains, categoryId: emailCaptureRules.categoryId,
    sectorId: emailCaptureRules.sectorId, active: emailCaptureRules.active, categoryName: categories.name,
  }).from(emailCaptureRules)
    .leftJoin(categories, eq(categories.id, emailCaptureRules.categoryId))
    .where(eq(emailCaptureRules.tenantId, tenantId))
    .orderBy(emailCaptureRules.accountId, emailCaptureRules.priority);
}

export async function createEmailCaptureRule(
  tx: DB, auth: AuthPayload, tenantId: string,
  body: { accountId: string; name: string; senderContains?: string; subjectContains?: string; categoryId: string; sectorId?: string; priority?: number },
  clientIp: string | null,
): Promise<typeof emailCaptureRules.$inferSelect | CaptureError> {
  const roles = await getFreshRoles(auth.userId, auth.tenantId, tx);
  if (!isTenantAdmin(roles)) return fail(403, "FORBIDDEN", "Só um administrador cria regras.");
  if (!body.senderContains && !body.subjectContains) return fail(400, "NO_CRITERIA", "Indique o remetente ou o assunto a procurar.");
  const [account] = await tx.select({ id: emailCaptureAccounts.id }).from(emailCaptureAccounts).where(and(
    eq(emailCaptureAccounts.id, body.accountId), eq(emailCaptureAccounts.tenantId, tenantId),
  ));
  if (!account) return fail(404, "NOT_FOUND", "Caixa não encontrada.");
  const [cat] = await tx.select({ id: categories.id }).from(categories).where(eq(categories.id, body.categoryId));
  if (!cat) return fail(400, "UNKNOWN_CATEGORY", "Categoria desconhecida.");
  const [row] = await tx.insert(emailCaptureRules).values({
    tenantId, accountId: body.accountId, name: body.name.trim().slice(0, 120) || "Regra",
    senderContains: body.senderContains?.trim().slice(0, 120) || null,
    subjectContains: body.subjectContains?.trim().slice(0, 120) || null,
    categoryId: body.categoryId, sectorId: body.sectorId || null,
    priority: Math.min(Math.max(body.priority ?? 100, 1), 999),
  }).returning();
  await tx.insert(auditLogs).values({
    tenantId, userId: auth.userId, action: "EMAIL_CAPTURE_RULE_CREATED", resource: "email_capture_rules", resourceId: row.id,
    metadata: JSON.stringify({ accountId: row.accountId, categoryId: row.categoryId }), ip: clientIp ?? "",
  });
  return row;
}

export async function listEmailCaptureMessages(tx: DB, tenantId: string) {
  return tx.select().from(emailCaptureMessages).where(eq(emailCaptureMessages.tenantId, tenantId))
    .orderBy(desc(emailCaptureMessages.createdAt)).limit(100);
}

/**
 * Webhook: resolve a caixa pelo id (sem sessão) e só depois entra no tenant. O segredo é
 * comparado em hash. Devolve 404 para caixa inexistente ou inactiva, para não dar pistas.
 */
export async function findCaptureAccount(accountId: string, secret: string) {
  const [row] = await lookupDb.select().from(emailCaptureAccounts)
    .where(and(eq(emailCaptureAccounts.id, accountId), eq(emailCaptureAccounts.active, true)));
  if (!row) return null;
  if (hashSecret(secret) !== row.secretHash) return null;
  return row;
}

export async function captureEmail(
  tx: DB, account: typeof emailCaptureAccounts.$inferSelect, payload: CapturePayload, ip: string | null,
) {
  const tenantId = account.tenantId;

  // O mesmo e-mail (message_id) só entra uma vez. A chave unique resolve corridas.
  const inserted = await tx.insert(emailCaptureMessages).values({
    tenantId, accountId: account.id, messageId: payload.messageId, fromAddress: payload.from,
    subject: payload.subject ?? null, receivedAt: payload.receivedAt ? new Date(payload.receivedAt) : null,
    attachments: payload.attachments.length, archived: 0, status: "archived",
  }).onConflictDoNothing().returning({ id: emailCaptureMessages.id });
  if (inserted.length === 0) return { duplicate: true, archived: 0 };

  const rules = await tx.select().from(emailCaptureRules).where(and(
    eq(emailCaptureRules.tenantId, tenantId), eq(emailCaptureRules.accountId, account.id), eq(emailCaptureRules.active, true),
  ));
  const rule = matchCaptureRule(rules, payload.from, payload.subject ?? null);

  // Identificadores existentes no tenant (para detetar nova versão).
  const existingIds = await tx.select({ id: identifiers.id, identifier: identifiers.identifier }).from(identifiers)
    .where(eq(identifiers.tenantId, tenantId));
  const findExistingIdentifier = (text: string | null | undefined): { id: string; identifier: string } | null => {
    if (!text) return null;
    const hay = text.toLowerCase();
    for (const row of existingIds) {
      if (row.identifier && hay.includes(row.identifier.toLowerCase())) return row;
    }
    return null;
  };

  let categoryId = rule?.categoryId ?? account.defaultCategoryId ?? null;

  // Classificação automática pela IA quando não há regra que case e não há categoria por omissão.
  if (!rule && !account.defaultCategoryId && payload.attachments.length > 0 && process.env.CLASSIFIER_ENABLED === "true") {
    try {
      const first = payload.attachments[0];
      const bytes = Buffer.from(first.contentBase64, "base64");
      const text = bytes.toString("utf-8").slice(0, 4000);
      const res = await suggestCategory(text, first.filename);
      if (res.categoryId && res.categoryId !== "UNKNOWN") {
        const [cat] = await tx.select({ id: categories.id }).from(categories).where(eq(categories.id, res.categoryId));
        if (cat) categoryId = res.categoryId;
      }
    } catch { /* ignora falha de IA */ }
  }

  if (!categoryId || payload.attachments.length === 0) {
    await tx.update(emailCaptureMessages).set({
      status: "ignored", error: categoryId ? "sem anexos" : "sem categoria (crie uma regra)",
      action: "ignored",
    }).where(eq(emailCaptureMessages.id, inserted[0].id));
    return { duplicate: false, archived: 0 };
  }

  const [owner] = await tx.select({ id: users.id, sectorId: users.sectorId }).from(users)
    .where(eq(users.id, account.createdBy ?? "00000000-0000-0000-0000-000000000000"));
  if (!owner?.id) {
    await tx.update(emailCaptureMessages).set({ status: "error", error: "caixa sem responsável", action: "ignored" }).where(eq(emailCaptureMessages.id, inserted[0].id));
    return { duplicate: false, archived: 0, error: "caixa sem responsável" };
  }
  const auth: AuthPayload = {
    userId: owner.id, tenantId, sectorId: rule?.sectorId ?? account.defaultSectorId ?? owner.sectorId ?? null,
    roles: await getFreshRoles(owner.id, tenantId, tx),
  };

  let archived = 0;
  const errors: string[] = [];
  let resolvedIdentifier: string | null = null;
  let actionTaken: "new_document" | "new_version" | "ignored" = "new_document";
  const createdIdentifiers: string[] = [];

  for (const [index, attachment] of payload.attachments.entries()) {
    try {
      const candidateText = `${payload.subject ?? ""} ${attachment.filename ?? ""}`;
      const existing = findExistingIdentifier(candidateText);
      const bytes = Buffer.from(attachment.contentBase64, "base64");
      const file = new File([bytes], attachment.filename, { type: attachment.contentType });

      if (existing) {
        const doc = await tx.query.documents.findFirst({
          where: and(eq(documents.identifierId, existing.id), eq(documents.kind, "primary"), eq(documents.tenantId, tenantId)),
        });
        if (doc) {
          const r: any = await createDocumentVersion(tx, auth, { documentId: doc.id, file, uploadSource: "integration" }, ip ?? undefined);
          if (r?.success) {
            archived++;
            resolvedIdentifier = existing.identifier;
            actionTaken = "new_version";
            continue;
          }
        }
      }

      const generated: any = await generateIdentifier(tx, auth, {
        categoryId, origin: "digital", sectorId: auth.sectorId ?? undefined,
        description: payload.subject?.slice(0, 200) || undefined,
        issuedTo: payload.from, visibility: "sector_only",
      }, ip ?? undefined);
      await tx.update(identifiers).set({
        externalSystem: "email", externalRef: `${payload.messageId}#${index}`,
      }).where(eq(identifiers.id, generated.id));
      const attached = await attachDocument(tx, auth, { identifier: generated.identifier, file, uploadSource: "integration" }, ip ?? undefined);
      if ((attached as any).success) {
        archived++;
        createdIdentifiers.push(generated.identifier);
        if (!resolvedIdentifier) resolvedIdentifier = generated.identifier;
        actionTaken = "new_document";
      } else errors.push((attached as any).message ?? "falha ao anexar");
    } catch (err) {
      errors.push(err instanceof Error ? err.message : "erro ao arquivar");
    }
  }

  await tx.update(emailCaptureMessages).set({
    archived,
    status: errors.length && archived === 0 ? "error" : "archived",
    error: errors.length ? errors.join("; ").slice(0, 1000) : null,
    resolvedIdentifier,
    action: archived === 0 && errors.length === 0 ? "ignored" : actionTaken,
  }).where(eq(emailCaptureMessages.id, inserted[0].id));
  await tx.update(emailCaptureAccounts).set({ lastReceivedAt: new Date() }).where(eq(emailCaptureAccounts.id, account.id));
  await tx.insert(auditLogs).values({
    tenantId, userId: owner.id, action: "EMAIL_CAPTURE_ARCHIVED", resource: "email_capture_accounts", resourceId: account.id,
    metadata: JSON.stringify({ from: payload.from, subject: payload.subject ?? null, archived, action: actionTaken, resolvedIdentifier }), ip: ip ?? "",
  });

  // Resposta automática (opcional por caixa): confirma ao remetente.
  if (account.autoReply && archived > 0 && resolvedIdentifier) {
    try {
      await mailer.sendCaptureConfirmationEmail(payload.from, resolvedIdentifier);
    } catch { /* não bloquear */ }
  }

  return { duplicate: false, archived, errors, action: actionTaken, resolvedIdentifier };
}