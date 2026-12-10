/**
 * Resumo diário "o que tenho por fazer", na verificação diária (BullMQ, 08:00 UTC): um e-mail por
 * pessoa com as aprovações à espera e os pedidos de assinatura prontos a assinar. Só envia a quem
 * tem algo; a dedupe `daily-digest:<dia>` impede dois e-mails no mesmo dia.
 */
import { and, eq } from "drizzle-orm";
import { lookupDb } from "../db";
import { withTenant } from "../db/withTenant";
import { approvals, documents, identifiers, organizations, signatureRequests } from "../db/schema";
import { logger } from "../lib/logger";
import { onDailyDigest } from "../services/email/tenant-email.service";
import { todayIn } from "../services/identifier-fields.service";
import { signatureExpired } from "../services/signature.service";

const DAY = 86_400_000;

export async function runDailyDigest(now: Date, opts: { onlyOrg?: string } = {}): Promise<number> {
  const day = todayIn(now);
  const orgs = opts.onlyOrg ? [{ id: opts.onlyOrg }] : await lookupDb.select({ id: organizations.id }).from(organizations);
  let sent = 0;

  for (const org of orgs) {
    try {
      sent += await withTenant(org.id, async (tx) => {
        const approvalsBy = new Map<string, { identifier: string; days: number }[]>();
        const approvalRows = await tx.select({
          supervisorId: approvals.supervisorId, requestedAt: approvals.requestedAt, requesterId: approvals.requesterId,
          identifier: identifiers.identifier,
        }).from(approvals)
          .innerJoin(documents, eq(documents.id, approvals.documentId))
          .innerJoin(identifiers, eq(identifiers.id, documents.identifierId))
          .where(and(eq(approvals.tenantId, org.id), eq(approvals.status, "pending")));
        for (const r of approvalRows) {
          if (!r.supervisorId || r.supervisorId === r.requesterId) continue;
          const list = approvalsBy.get(r.supervisorId) ?? [];
          list.push({ identifier: r.identifier, days: Math.max(0, Math.floor((now.getTime() - r.requestedAt.getTime()) / DAY)) });
          approvalsBy.set(r.supervisorId, list);
        }

        const signaturesBy = new Map<string, { identifier: string; title: string; daysLeft: number }[]>();
        const requests = await tx.query.signatureRequests.findMany({
          where: and(eq(signatureRequests.tenantId, org.id), eq(signatureRequests.status, "pending")),
          with: {
            signers: { orderBy: (s: any) => [s.orderIndex] },
            document: { with: { identifier: true } },
          },
        });
        for (const request of requests) {
          if (signatureExpired(request.expiresAt, now)) continue;
          for (const signer of request.signers) {
            if (signer.status !== "pending") continue;
            // Só entra quem já pode assinar (os anteriores já assinaram).
            const ready = request.signers.filter((s: any) => s.orderIndex < signer.orderIndex).every((s: any) => s.status === "signed");
            if (!ready) continue;
            const list = signaturesBy.get(signer.userId) ?? [];
            list.push({
              identifier: request.document?.identifier?.identifier ?? "",
              title: request.title,
              daysLeft: Math.max(0, Math.ceil((request.expiresAt.getTime() - now.getTime()) / DAY)),
            });
            signaturesBy.set(signer.userId, list);
          }
        }

        let n = 0;
        for (const userId of new Set([...approvalsBy.keys(), ...signaturesBy.keys()])) {
          const approvalsList = (approvalsBy.get(userId) ?? []).sort((a, b) => b.days - a.days);
          const signaturesList = (signaturesBy.get(userId) ?? []).sort((a, b) => a.daysLeft - b.daysLeft);
          await onDailyDigest(tx, { tenantId: org.id, userId, day, approvals: approvalsList, signatures: signaturesList });
          n++;
        }
        return n;
      });
    } catch (err) {
      logger.warn({ err, tenantId: org.id }, "[DIGEST] falha no resumo diário");
    }
  }
  return sent;
}
