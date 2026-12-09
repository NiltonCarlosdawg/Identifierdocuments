/**
 * Retenção e legal hold (0054).
 *
 * 1. Cada organização define políticas: "guardar N meses" por categoria (ou para tudo).
 * 2. O job diário vê os documentos cujo prazo passou e cria uma revisão pendente.
 * 3. Um administrador decide manter (novo prazo) ou eliminar. Eliminar apaga o ficheiro e os
 *    registos do documento, mas nunca um documento sob legal hold.
 *
 * A auditoria registra tudo (RETENTION_*), e o identificador mantém-se: só o documento é apagado.
 */
import { and, asc, desc, eq, inArray, isNull, or } from "drizzle-orm";
import { unlink } from "node:fs/promises";
import type { DB } from "../db";
import { workerDb } from "../db";
import { withTenant } from "../db/withTenant";
import {
  approvals, auditLogs, categories, classifierFeedback, documentAccessRequests, documentShares, documentVersions,
  documents, emailLogs, identifiers, legalHolds, organizations, retentionPolicies, retentionReviews, roles,
  signatureRequests, signatureSigners, userRoles, users,
} from "../db/schema";
import { emitWebhook } from "./webhook.service";
import type { AuthPayload } from "../middleware/auth";
import { getFreshRoles } from "../middleware/auth";
import { isTenantAdmin } from "./access-decision.service";
import { notify } from "./notification.service";

export type RetentionError = { httpStatus: number; error: { code: string; message: string } };
type Result<T> = T | RetentionError;
const fail = (httpStatus: number, code: string, message: string): RetentionError => ({ httpStatus, error: { code, message } });

/** Soma meses sem "escorregar" de mês (31 de Janeiro + 1 mês = 28/29 de Fevereiro). */
export function addMonths(date: Date, months: number): Date {
  const base = new Date(date.getTime());
  const day = base.getUTCDate();
  base.setUTCDate(1);
  base.setUTCMonth(base.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + 1, 0)).getUTCDate();
  base.setUTCDate(Math.min(day, lastDay));
  return base;
}

/** Quando o prazo de uma política termina para um documento criado em `createdAt`. */
export function retentionDueAt(createdAt: Date, months: number): Date {
  return addMonths(createdAt, months);
}

/** Um documento está bloqueado se houver hold activo nele ou no identificador a que pertence. */
export function isDocumentHeld(holds: Array<{ documentId: string | null; identifierId: string | null }>, documentId: string, identifierId: string | null): boolean {
  return holds.some((h) => h.documentId === documentId || (identifierId !== null && h.identifierId === identifierId));
}

/** Escolhe a política aplicável: a da categoria manda; senão a da organização (category_id nulo). */
export function policyForCategory<T extends { categoryId: string | null }>(policies: T[], categoryId: string | null): T | null {
  return policies.find((p) => categoryId !== null && p.categoryId === categoryId)
    ?? policies.find((p) => p.categoryId === null)
    ?? null;
}

async function requireAdmin(tx: DB, auth: AuthPayload): Promise<RetentionError | null> {
  const roles_ = await getFreshRoles(auth.userId, auth.tenantId, tx);
  if (!isTenantAdmin(roles_)) return fail(403, "FORBIDDEN", "Só um administrador da organização pode gerir a retenção.");
  return null;
}

export async function listRetentionPolicies(tx: DB, tenantId: string) {
  const rows = await tx.select({
    id: retentionPolicies.id, name: retentionPolicies.name, categoryId: retentionPolicies.categoryId,
    retentionMonths: retentionPolicies.retentionMonths, active: retentionPolicies.active,
    createdAt: retentionPolicies.createdAt, categoryName: categories.name,
  }).from(retentionPolicies)
    .leftJoin(categories, eq(categories.id, retentionPolicies.categoryId))
    .where(eq(retentionPolicies.tenantId, tenantId))
    .orderBy(asc(retentionPolicies.createdAt));
  return rows;
}

export async function createRetentionPolicy(
  tx: DB, auth: AuthPayload, tenantId: string, body: { name: string; categoryId?: string | null; retentionMonths: number },
  clientIp: string | null,
): Promise<Result<typeof retentionPolicies.$inferSelect>> {
  const denied = await requireAdmin(tx, auth);
  if (denied) return denied;
  const name = body.name.trim().slice(0, 120);
  if (!name) return fail(400, "NAME_REQUIRED", "Dê um nome à política.");
  if (!Number.isInteger(body.retentionMonths) || body.retentionMonths < 1 || body.retentionMonths > 600) {
    return fail(400, "INVALID_MONTHS", "O prazo tem de ser entre 1 e 600 meses.");
  }
  if (body.categoryId) {
    const [cat] = await tx.select({ id: categories.id }).from(categories).where(eq(categories.id, body.categoryId));
    if (!cat) return fail(400, "UNKNOWN_CATEGORY", "Categoria desconhecida.");
  }
  const existing = await listRetentionPolicies(tx, tenantId);
  if (existing.some((p) => (p.categoryId ?? null) === (body.categoryId ?? null))) {
    return fail(409, "POLICY_EXISTS", "Já existe uma política para esse âmbito. Altere a existente.");
  }
  const [row] = await tx.insert(retentionPolicies).values({
    tenantId, name, categoryId: body.categoryId || null, retentionMonths: body.retentionMonths, createdBy: auth.userId,
  }).returning();
  await tx.insert(auditLogs).values({
    tenantId, userId: auth.userId, action: "RETENTION_POLICY_CREATED", resource: "retention_policies", resourceId: row.id,
    metadata: JSON.stringify({ name, categoryId: row.categoryId, months: row.retentionMonths }), ip: clientIp ?? "",
  });
  return row;
}

export async function updateRetentionPolicy(
  tx: DB, auth: AuthPayload, tenantId: string, id: string,
  body: { name?: string; retentionMonths?: number; active?: boolean }, clientIp: string | null,
): Promise<Result<typeof retentionPolicies.$inferSelect>> {
  const denied = await requireAdmin(tx, auth);
  if (denied) return denied;
  const [existing] = await tx.select().from(retentionPolicies)
    .where(and(eq(retentionPolicies.id, id), eq(retentionPolicies.tenantId, tenantId)));
  if (!existing) return fail(404, "NOT_FOUND", "Política não encontrada.");
  if (body.retentionMonths !== undefined && (!Number.isInteger(body.retentionMonths) || body.retentionMonths < 1 || body.retentionMonths > 600)) {
    return fail(400, "INVALID_MONTHS", "O prazo tem de ser entre 1 e 600 meses.");
  }
  const [row] = await tx.update(retentionPolicies).set({
    name: body.name?.trim().slice(0, 120) || existing.name,
    retentionMonths: body.retentionMonths ?? existing.retentionMonths,
    active: body.active ?? existing.active,
  }).where(and(eq(retentionPolicies.id, id), eq(retentionPolicies.tenantId, tenantId))).returning();
  await tx.insert(auditLogs).values({
    tenantId, userId: auth.userId, action: "RETENTION_POLICY_UPDATED", resource: "retention_policies", resourceId: id,
    metadata: JSON.stringify({ active: row.active, months: row.retentionMonths }), ip: clientIp ?? "",
  });
  return row;
}

export async function listLegalHolds(tx: DB, tenantId: string, onlyActive = true) {
  return tx.select({
    id: legalHolds.id, documentId: legalHolds.documentId, identifierId: legalHolds.identifierId,
    reason: legalHolds.reason, caseReference: legalHolds.caseReference,
    placedBy: legalHolds.placedBy, placedAt: legalHolds.placedAt, releasedAt: legalHolds.releasedAt,
    identifier: identifiers.identifier,
  }).from(legalHolds)
    .leftJoin(identifiers, eq(identifiers.id, legalHolds.identifierId))
    .where(onlyActive
      ? and(eq(legalHolds.tenantId, tenantId), isNull(legalHolds.releasedAt))
      : eq(legalHolds.tenantId, tenantId))
    .orderBy(desc(legalHolds.placedAt));
}

export async function placeLegalHold(
  tx: DB, auth: AuthPayload, tenantId: string,
  body: { documentId?: string; identifierId?: string; identifier?: string; reason: string; caseReference?: string }, clientIp: string | null,
): Promise<Result<typeof legalHolds.$inferSelect>> {
  const denied = await requireAdmin(tx, auth);
  if (denied) return denied;
  const reason = body.reason?.trim().slice(0, 500) ?? "";
  if (!reason) return fail(400, "REASON_REQUIRED", "Diga por que motivo o documento fica bloqueado.");

  // A pessoa escreve o código do documento; a app não tem de saber o id do identificador.
  let identifierId = body.identifierId ?? null;
  const code = body.identifier?.trim().toUpperCase() ?? "";
  if (!body.documentId && !identifierId && code) {
    const [ident] = await tx.select({ id: identifiers.id }).from(identifiers)
      .where(and(eq(identifiers.identifier, code), eq(identifiers.tenantId, tenantId)));
    if (!ident) return fail(404, "NOT_FOUND", "Identificador não encontrado.");
    identifierId = ident.id;
  }
  if (!body.documentId && !identifierId) return fail(400, "NO_TARGET", "Escolha um documento ou um identificador.");

  if (body.documentId) {
    const [doc] = await tx.select({ id: documents.id }).from(documents)
      .where(and(eq(documents.id, body.documentId), eq(documents.tenantId, tenantId)));
    if (!doc) return fail(404, "NOT_FOUND", "Documento não encontrado.");
  }
  if (identifierId) {
    const [ident] = await tx.select({ id: identifiers.id }).from(identifiers)
      .where(and(eq(identifiers.id, identifierId), eq(identifiers.tenantId, tenantId)));
    if (!ident) return fail(404, "NOT_FOUND", "Identificador não encontrado.");
  }

  const [row] = await tx.insert(legalHolds).values({
    tenantId, documentId: body.documentId ?? null, identifierId,
    reason, caseReference: body.caseReference?.trim().slice(0, 200) || null, placedBy: auth.userId,
  }).returning();
  await tx.insert(auditLogs).values({
    tenantId, userId: auth.userId, action: "RETENTION_HOLD_PLACED", resource: "legal_holds", resourceId: row.id,
    metadata: JSON.stringify({ documentId: row.documentId, identifierId: row.identifierId, reason }), ip: clientIp ?? "",
  });
  return row;
}

export async function releaseLegalHold(
  tx: DB, auth: AuthPayload, tenantId: string, id: string, clientIp: string | null,
): Promise<Result<typeof legalHolds.$inferSelect>> {
  const denied = await requireAdmin(tx, auth);
  if (denied) return denied;
  const [existing] = await tx.select().from(legalHolds)
    .where(and(eq(legalHolds.id, id), eq(legalHolds.tenantId, tenantId)));
  if (!existing) return fail(404, "NOT_FOUND", "Bloqueio não encontrado.");
  if (existing.releasedAt) return fail(400, "ALREADY_RELEASED", "Este bloqueio já foi levantado.");
  const [row] = await tx.update(legalHolds).set({ releasedBy: auth.userId, releasedAt: new Date() })
    .where(and(eq(legalHolds.id, id), eq(legalHolds.tenantId, tenantId))).returning();
  await tx.insert(auditLogs).values({
    tenantId, userId: auth.userId, action: "RETENTION_HOLD_RELEASED", resource: "legal_holds", resourceId: id,
    metadata: JSON.stringify({ documentId: row.documentId, identifierId: row.identifierId }), ip: clientIp ?? "",
  });
  return row;
}

/** Revisões: por omissão só as pendentes; `all` devolve o histórico recente. */
export async function listRetentionReviews(tx: DB, tenantId: string, status: "pending" | "all" = "pending") {
  const conditions = [eq(retentionReviews.tenantId, tenantId)];
  if (status === "pending") conditions.push(eq(retentionReviews.status, "pending"));
  return tx.select({
    id: retentionReviews.id, documentId: retentionReviews.documentId, policyId: retentionReviews.policyId,
    dueAt: retentionReviews.dueAt, status: retentionReviews.status, decidedAt: retentionReviews.decidedAt,
    notes: retentionReviews.notes, nextReviewAt: retentionReviews.nextReviewAt, createdAt: retentionReviews.createdAt,
    policyName: retentionPolicies.name, retentionMonths: retentionPolicies.retentionMonths,
    identifier: identifiers.identifier, documentRef: retentionReviews.documentRef,
    filename: documentVersions.filename, createdAtDoc: documents.createdAt,
    documentIdentifierId: documents.identifierId,
  }).from(retentionReviews)
    .leftJoin(retentionPolicies, eq(retentionPolicies.id, retentionReviews.policyId))
    .leftJoin(documents, eq(documents.id, retentionReviews.documentId))
    .leftJoin(identifiers, eq(identifiers.id, documents.identifierId))
    .leftJoin(documentVersions, and(eq(documentVersions.documentId, documents.id), eq(documentVersions.isCurrent, true)))
    .where(and(...conditions))
    .orderBy(asc(retentionReviews.dueAt))
    .limit(200);
}

/**
 * Job diário: cria revisões para os documentos cujo prazo passou. Salta documentos bloqueados,
 * documentos com revisão pendente e documentos cuja última decisão foi "manter" e ainda não venceu.
 */
export async function runRetentionReviews(now: Date, onlyOrg?: string): Promise<number> {
  // Só as organizações com políticas activas: sem política nada é revisto, e não vale a pena
  // abrir uma transacção por cada organização da plataforma.
  const orgRows = onlyOrg
    ? [{ id: onlyOrg }]
    : await workerDb.selectDistinct({ id: retentionPolicies.tenantId }).from(retentionPolicies)
        .where(eq(retentionPolicies.active, true));
  let created = 0;
  for (const org of orgRows) {
    try {
      created += await withTenant(org.id, async (tx) => {
        const policies = await tx.select().from(retentionPolicies)
          .where(and(eq(retentionPolicies.tenantId, org.id), eq(retentionPolicies.active, true)));
        if (policies.length === 0) return 0;

        const holds = await tx.select({ documentId: legalHolds.documentId, identifierId: legalHolds.identifierId })
          .from(legalHolds).where(and(eq(legalHolds.tenantId, org.id), isNull(legalHolds.releasedAt)));

        const docs = await tx.select({
          id: documents.id, createdAt: documents.createdAt, identifierId: documents.identifierId,
          categoryId: identifiers.categoryId, identifier: identifiers.identifier,
        }).from(documents)
          .innerJoin(identifiers, eq(identifiers.id, documents.identifierId))
          .where(eq(documents.tenantId, org.id));

        const reviews = await tx.select({
          documentId: retentionReviews.documentId, status: retentionReviews.status, nextReviewAt: retentionReviews.nextReviewAt,
        }).from(retentionReviews).where(eq(retentionReviews.tenantId, org.id));
        const byDoc = new Map<string, typeof reviews>();
        for (const r of reviews) {
          const list = byDoc.get(r.documentId) ?? [];
          list.push(r);
          byDoc.set(r.documentId, list);
        }

        let n = 0;
        for (const doc of docs) {
          if (isDocumentHeld(holds, doc.id, doc.identifierId)) continue;
          const policy = policyForCategory(policies, doc.categoryId);
          if (!policy) continue;
          const due = retentionDueAt(doc.createdAt, policy.retentionMonths);
          if (due.getTime() > now.getTime()) continue;
          const previous = byDoc.get(doc.id) ?? [];
          if (previous.some((r) => r.status === "pending")) continue;
          const kept = previous.filter((r) => r.status === "kept");
          if (kept.some((r) => r.nextReviewAt && r.nextReviewAt.getTime() > now.getTime())) continue;

          await tx.insert(retentionReviews).values({
            tenantId: org.id, documentId: doc.id, documentRef: doc.identifier, policyId: policy.id, dueAt: due,
          });
          n++;
        }

        if (n > 0) {
          const admins = await tx.select({ id: users.id }).from(users)
            .innerJoin(userRoles, eq(userRoles.userId, users.id))
            .innerJoin(roles, eq(roles.id, userRoles.roleId))
            .where(and(eq(users.tenantId, org.id), eq(roles.name, "ORG_ADMIN")));
          for (const admin of admins) {
            await notify(tx, {
              tenantId: org.id, userId: admin.id, type: "retention_review",
              payload: { pending: n, message: `${n} documento(s) chegaram ao fim do prazo de retenção.` },
            });
          }
        }
        return n;
      });
    } catch {
      // Uma organização com erro não impede as outras.
    }
  }
  return created;
}

/** Há um pedido de assinatura aberto? Nesse caso não se elimina o documento. */
async function hasPendingSignature(tx: DB, tenantId: string, documentId: string): Promise<boolean> {
  const [row] = await tx.select({ id: signatureRequests.id }).from(signatureRequests).where(and(
    eq(signatureRequests.documentId, documentId), eq(signatureRequests.tenantId, tenantId), eq(signatureRequests.status, "pending"),
  )).limit(1);
  return !!row;
}

/** Elimina o documento: ficheiros e registos. Nunca com legal hold activo. */
async function purgeDocument(tx: DB, tenantId: string, documentId: string, userId: string, ip: string | null) {
  const versions = await tx.select({ filePath: documentVersions.filePath }).from(documentVersions)
    .where(and(eq(documentVersions.documentId, documentId), eq(documentVersions.tenantId, tenantId)));

  const requests = await tx.select({ id: signatureRequests.id }).from(signatureRequests)
    .where(and(eq(signatureRequests.documentId, documentId), eq(signatureRequests.tenantId, tenantId)));
  if (requests.length > 0) {
    const ids = requests.map((r) => r.id);
    await tx.delete(signatureSigners).where(and(eq(signatureSigners.tenantId, tenantId), inArray(signatureSigners.requestId, ids)));
    await tx.delete(signatureRequests).where(and(eq(signatureRequests.tenantId, tenantId), inArray(signatureRequests.id, ids)));
  }
  // Registos que só apontam para o documento (histórico de e-mails e feedback do classificador)
  // ficam sem referência, mas não se apagam: são auditoria.
  await tx.update(classifierFeedback).set({ documentId: null }).where(and(
    eq(classifierFeedback.tenantId, tenantId), eq(classifierFeedback.documentId, documentId),
  ));
  await tx.update(emailLogs).set({ documentId: null }).where(and(
    eq(emailLogs.tenantId, tenantId), eq(emailLogs.documentId, documentId),
  ));
  await tx.delete(approvals).where(and(eq(approvals.tenantId, tenantId), eq(approvals.documentId, documentId)));
  await tx.delete(documentAccessRequests).where(and(eq(documentAccessRequests.tenantId, tenantId), eq(documentAccessRequests.documentId, documentId)));
  await tx.delete(documentShares).where(eq(documentShares.documentId, documentId));
  await tx.delete(documentVersions).where(and(eq(documentVersions.tenantId, tenantId), eq(documentVersions.documentId, documentId)));
  await tx.delete(documents).where(and(eq(documents.tenantId, tenantId), eq(documents.id, documentId)));

  for (const version of versions) {
    if (!version.filePath) continue;
    await unlink(version.filePath).catch(() => {});
  }

  await tx.insert(auditLogs).values({
    tenantId, userId, action: "RETENTION_DOCUMENT_DELETED", resource: "documents", resourceId: documentId,
    metadata: JSON.stringify({ versions: versions.length }), ip: ip ?? "",
  });
  await emitWebhook(tx, tenantId, "retention.deleted", { documentId, versions: versions.length });
  return { deleted: true as const, versions: versions.length };
}

export async function decideRetentionReview(
  tx: DB, auth: AuthPayload, tenantId: string, id: string,
  body: { decision: "keep" | "delete"; extendMonths?: number; notes?: string }, clientIp: string | null, now = new Date(),
): Promise<Result<{ id: string; status: string; documentDeleted?: boolean }>> {
  const denied = await requireAdmin(tx, auth);
  if (denied) return denied;
  const [review] = await tx.select().from(retentionReviews)
    .where(and(eq(retentionReviews.id, id), eq(retentionReviews.tenantId, tenantId)));
  if (!review) return fail(404, "NOT_FOUND", "Revisão não encontrada.");
  if (review.status !== "pending") return fail(400, "ALREADY_DECIDED", "Esta revisão já foi decidida.");

  if (body.decision === "keep") {
    const [policy] = await tx.select().from(retentionPolicies).where(eq(retentionPolicies.id, review.policyId));
    const months = body.extendMonths ?? policy?.retentionMonths ?? 12;
    if (!Number.isInteger(months) || months < 1 || months > 600) {
      return fail(400, "INVALID_MONTHS", "O novo prazo tem de ser entre 1 e 600 meses.");
    }
    await tx.update(retentionReviews).set({
      status: "kept", decidedBy: auth.userId, decidedAt: now, notes: body.notes?.trim().slice(0, 1000) || null,
      nextReviewAt: addMonths(now, months),
    }).where(and(eq(retentionReviews.id, id), eq(retentionReviews.tenantId, tenantId)));
    await tx.insert(auditLogs).values({
      tenantId, userId: auth.userId, action: "RETENTION_KEPT", resource: "retention_reviews", resourceId: id,
      metadata: JSON.stringify({ months, notes: body.notes ?? null }), ip: clientIp ?? "",
    });
    return { id, status: "kept" };
  }

  if (!review.documentId) return fail(409, "NO_DOCUMENT", "A revisão já não tem documento associado.");
  const [doc] = await tx.select({ id: documents.id, identifierId: documents.identifierId }).from(documents)
    .where(and(eq(documents.id, review.documentId), eq(documents.tenantId, tenantId)));
  if (!doc) return fail(404, "NOT_FOUND", "O documento já não existe.");

  const holds = await tx.select({ documentId: legalHolds.documentId, identifierId: legalHolds.identifierId })
    .from(legalHolds).where(and(eq(legalHolds.tenantId, tenantId), isNull(legalHolds.releasedAt)));
  if (isDocumentHeld(holds, doc.id, doc.identifierId)) {
    return fail(409, "LEGAL_HOLD", "O documento está sob legal hold: levante o bloqueio antes de eliminar.");
  }
  if (await hasPendingSignature(tx, tenantId, doc.id)) {
    return fail(409, "SIGNATURE_PENDING", "Há um pedido de assinatura aberto neste documento.");
  }

  // A revisão deixa de estar pendente antes de o documento desaparecer (tem chave estrangeira
  // para documents). Se a eliminação falhar, a excepção desfaz tudo.
  await tx.update(retentionReviews).set({
    status: "deleted", decidedBy: auth.userId, decidedAt: now, notes: body.notes?.trim().slice(0, 1000) || null,
  }).where(and(eq(retentionReviews.id, id), eq(retentionReviews.tenantId, tenantId)));

  await purgeDocument(tx, tenantId, doc.id, auth.userId, clientIp);
  return { id, status: "deleted", documentDeleted: true };
}

/** Retenção de um documento, para o painel (bloqueios e revisões). */
export async function documentRetention(tx: DB, tenantId: string, documentId: string) {
  const [doc] = await tx.select({ id: documents.id, identifierId: documents.identifierId }).from(documents)
    .where(and(eq(documents.id, documentId), eq(documents.tenantId, tenantId)));
  if (!doc) return fail(404, "NOT_FOUND", "Documento não encontrado.");
  const target = doc.identifierId
    ? or(eq(legalHolds.documentId, documentId), eq(legalHolds.identifierId, doc.identifierId))!
    : eq(legalHolds.documentId, documentId);
  const holds = await tx.select().from(legalHolds).where(and(
    eq(legalHolds.tenantId, tenantId), isNull(legalHolds.releasedAt), target,
  ));
  const reviews = await tx.select().from(retentionReviews)
    .where(and(eq(retentionReviews.tenantId, tenantId), eq(retentionReviews.documentId, documentId)))
    .orderBy(desc(retentionReviews.createdAt)).limit(10);
  return { holds, reviews };
}
