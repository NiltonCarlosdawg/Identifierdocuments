import { and, eq, inArray, isNull, or } from "drizzle-orm";
import type { DB } from "../db";
import { approvals, documentShares, auditLogs, users, userRoles, roles } from "../db/schema";
import type { AuthPayload } from "../middleware/auth";
import { getFreshRoles } from "../middleware/auth";
import { notify } from "./notification.service";
import { onApprovalRequested, onDocumentApproved, onDocumentRejected, onDocumentShared } from "./email/tenant-email.service";
import { approvalAuditEntry, canResolveApproval, shouldCreateShare, syncCounterpart } from "./access-decision.service";

export type ApprovalResult =
  | { httpStatus?: undefined; data: typeof approvals.$inferSelect }
  | { httpStatus: number; error: { code: string; message: string } };

/**
 * Decide um pedido de aprovação (partilha entre setores ou pedido de acesso): o mesmo para
 * PATCH /approvals/:id e para a decisão em lote. Ativa ou revoga a partilha, avisa e regista.
 */
export async function resolveApproval(tx: DB, auth: AuthPayload, tenantId: string, id: string,
  status: "approved" | "rejected", notes: string | undefined, clientIp: string | null): Promise<ApprovalResult> {
  const existing = await tx.query.approvals.findFirst({
    where: and(eq(approvals.id, id), eq(approvals.tenantId, tenantId)),
    with: { document: { with: { identifier: true } } },
  });

  if (!existing) {
    return { httpStatus: 404, error: { code: "NOT_FOUND", message: "Aprovação não encontrada." } };
  }

  if (existing.status !== "pending") {
    return { httpStatus: 400, error: { code: "ALREADY_RESOLVED", message: "Aprovação já foi resolvida." } };
  }

  const roleNames = await getFreshRoles(auth.userId, auth.tenantId, tx);
  if (!canResolveApproval(roleNames, auth.userId, existing)) {
    return { httpStatus: 403, error: { code: "FORBIDDEN", message: "Sem permissão para aprovar este documento." } };
  }

  const now = new Date();
  const [approval] = await tx.update(approvals)
    .set({ status: status, notes: notes ?? null, resolvedAt: now })
    .where(and(eq(approvals.id, id), eq(approvals.tenantId, tenantId)))
    .returning();

  await tx.insert(auditLogs).values(approvalAuditEntry({
    tenantId,
    userId: auth.userId,
    status: status,
    documentId: approval.documentId,
    approvalId: approval.id,
    notes: notes,
    ip: clientIp,
  }));

  const doc = existing.document;
  const identifierStr = doc?.identifier?.identifier;
  let activatedShare: typeof documentShares.$inferSelect | undefined;

  if (status === "approved") {
    if (existing.type === "cross_sector" && existing.shareId) {
      const [updatedShare] = await tx.update(documentShares)
        .set({ status: "active" })
        .where(eq(documentShares.id, existing.shareId))
        .returning();
      activatedShare = updatedShare;

      if (updatedShare?.sharedWithUserId) {
        await notify(tx, {
          type: "document:shared",
          userId: updatedShare.sharedWithUserId,
          tenantId,
          payload: { documentId: approval.documentId, identifier: identifierStr },
        });
      } else if (updatedShare?.sharedWithSectorId) {
        const members = await tx.query.users.findMany({ where: eq(users.sectorId, updatedShare.sharedWithSectorId) });
        for (const member of members) {
          await notify(tx, {
            type: "document:shared",
            userId: member.id,
            tenantId,
            payload: { documentId: approval.documentId, identifier: identifierStr },
          });
        }
      }
    }

    if (existing.type === "access_request" && existing.requesterId) {
      const existingShare = await tx.query.documentShares.findFirst({
        where: and(
          eq(documentShares.documentId, approval.documentId),
          eq(documentShares.sharedWithUserId, existing.requesterId),
          eq(documentShares.status, "active"),
          isNull(documentShares.revokedAt),
        ),
      });
      if (shouldCreateShare(existingShare)) {
        await tx.insert(documentShares).values({
          documentId: approval.documentId,
          sharedWithUserId: existing.requesterId,
          sharedBy: auth.userId,
          status: "active",
        });
        await notify(tx, {
          type: "document:shared",
          userId: existing.requesterId,
          tenantId,
          payload: { documentId: approval.documentId, identifier: identifierStr },
        });
      }
    }
  }

  if (status === "rejected") {
    let rejectedShareBy: string | null = null;
    if (existing.type === "cross_sector" && existing.shareId) {
      const [revoked] = await tx.update(documentShares)
        .set({ revokedAt: now })
        .where(eq(documentShares.id, existing.shareId))
        .returning({ sharedBy: documentShares.sharedBy });
      rejectedShareBy = revoked?.sharedBy ?? null;
    }
    // E-mail: a partilha recusada vai para quem partilhou; o acesso recusado, para quem pediu.
    await onDocumentRejected(tx, {
      tenantId,
      kind: existing.type === "access_request" ? "access" : "share",
      documentId: approval.documentId,
      approvalId: approval.id,
      rejecterId: auth.userId,
      recipientIds: existing.type === "access_request"
        ? [existing.requesterId]
        : [rejectedShareBy ?? doc?.uploadedBy],
      notes: notes ?? null,
      at: now,
    });
    if (existing.requesterId) {
      await notify(tx, {
        type: "access:rejected",
        userId: existing.requesterId,
        tenantId,
        payload: {
          documentId: approval.documentId,
          identifier: identifierStr,
          notes: notes,
        },
      });
    }
  }

  if (doc?.uploadedBy) {
    await notify(tx, {
      type: `approval:${status}`,
      userId: doc.uploadedBy,
      tenantId,
      payload: {
        approvalId: id,
        documentId: approval.documentId,
        identifier: identifierStr,
        notes: notes,
        status: status,
      },
    });
  }

  // E-mails (fila transaccional): só entram se esta transacção fizer commit.
  if (status === "approved") {
    await onDocumentApproved(tx, {
      tenantId,
      documentId: approval.documentId,
      approvalId: approval.id,
      approverId: auth.userId,
      approvedAt: now,
      notes: notes ?? null,
      interestedUserIds: [existing.requesterId, activatedShare?.sharedBy],
    });
    if (activatedShare) {
      await onDocumentShared(tx, {
        tenantId,
        documentId: approval.documentId,
        shareId: activatedShare.id,
        senderId: activatedShare.sharedBy,
        sharedWithUserId: activatedShare.sharedWithUserId,
        sharedWithSectorId: activatedShare.sharedWithSectorId,
        sharedAt: now,
      });
    }
  }

  if (existing.type === "access_request" && existing.requesterId) {
    await syncCounterpart(tx, {
      documentId: approval.documentId,
      requesterId: existing.requesterId,
      status: status === "approved" ? "approved" : "denied",
      resolvedBy: auth.userId,
      resolvedAt: now,
    });
  }

  return { data: approval };
  return { data: approval };
}

/** Quem pode receber um pedido encaminhado: supervisores e administradores ativos da organização. */
export async function listApprovers(tx: DB, tenantId: string) {
  return tx.selectDistinct({ id: users.id, fullName: users.fullName, sectorId: users.sectorId })
    .from(users)
    .innerJoin(userRoles, eq(userRoles.userId, users.id))
    .innerJoin(roles, eq(roles.id, userRoles.roleId))
    .where(and(eq(users.tenantId, tenantId), eq(users.isActive, true),
      inArray(roles.name, ["ORG_ADMIN", "SECTOR_SUPERVISOR"]), or(isNull(roles.tenantId), eq(roles.tenantId, tenantId))))
    .orderBy(users.fullName);
}

/**
 * Encaminhar um pedido pendente para outra pessoa que decide (férias, ausência): quem o pode
 * decidir agora (o supervisor atual ou um administrador) passa-o a um supervisor ou administrador.
 */
export async function forwardApproval(tx: DB, auth: AuthPayload, tenantId: string, id: string, toUserId: string, clientIp: string | null): Promise<ApprovalResult> {
  const existing = await tx.query.approvals.findFirst({ where: and(eq(approvals.id, id), eq(approvals.tenantId, tenantId)) });
  if (!existing) return { httpStatus: 404, error: { code: "NOT_FOUND", message: "Aprovação não encontrada." } };
  if (existing.status !== "pending") return { httpStatus: 400, error: { code: "ALREADY_RESOLVED", message: "Aprovação já foi resolvida." } };
  const roleNames = await getFreshRoles(auth.userId, auth.tenantId, tx);
  if (!canResolveApproval(roleNames, auth.userId, existing)) {
    return { httpStatus: 403, error: { code: "FORBIDDEN", message: "Sem permissão para encaminhar este pedido." } };
  }
  if (toUserId === existing.requesterId) {
    return { httpStatus: 400, error: { code: "INVALID_TARGET", message: "Quem fez o pedido não o pode decidir." } };
  }
  const approvers = await listApprovers(tx, tenantId);
  if (!approvers.some(a => a.id === toUserId)) {
    return { httpStatus: 400, error: { code: "INVALID_TARGET", message: "Só se pode encaminhar para um supervisor ou administrador ativo." } };
  }
  const [approval] = await tx.update(approvals).set({ supervisorId: toUserId })
    .where(and(eq(approvals.id, id), eq(approvals.tenantId, tenantId))).returning();
  await tx.insert(auditLogs).values({
    tenantId, userId: auth.userId, action: "APPROVAL_FORWARDED", resource: "approvals", resourceId: id,
    metadata: JSON.stringify({ from: existing.supervisorId, to: toUserId, documentId: existing.documentId }), ip: clientIp,
  });
  await notify(tx, { type: "approval:pending", userId: toUserId, tenantId, payload: { approvalId: id, documentId: existing.documentId, forwardedBy: auth.userId } });
  if (existing.requesterId) {
    await onApprovalRequested(tx, {
      tenantId, kind: existing.type === "access_request" ? "access" : "share", documentId: existing.documentId,
      approvalId: id, supervisorId: toUserId, requesterId: existing.requesterId,
    });
  }
  return { data: approval };
}
