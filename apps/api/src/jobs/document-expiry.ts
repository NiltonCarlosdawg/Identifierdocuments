/**
 * Avisos de "documento a expirar", na verificação diária (BullMQ, 08:00 UTC): a 30 dias, a 7 dias
 * e no dia em que expirou (até 7 dias depois). `identifiers.expiry_stage` guarda o último aviso:
 * cada um sai uma vez, e "≤ N dias" garante o aviso mesmo que a verificação falhe num dia.
 * Mudar a validade põe a fase a 0 (identifier-fields.service.ts).
 */
import { and, eq, gte, isNotNull, isNull, lte, ne } from "drizzle-orm";
import { lookupDb } from "../db";
import { withTenant } from "../db/withTenant";
import { categories, documents, expiryRules, identifiers, organizations, sectors } from "../db/schema";
import { logger } from "../lib/logger";
import { onDocumentExpiring } from "../services/email/tenant-email.service";
import { daysUntil, expiryStageFor, todayIn } from "../services/identifier-fields.service";

const shift = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export async function runExpiryAlerts(now: Date, onlyOrg?: string): Promise<number> {
  const today = todayIn(now);
  const orgs = onlyOrg ? [{ id: onlyOrg }] : await lookupDb.select({ id: organizations.id }).from(organizations);
  let sent = 0;
  for (const org of orgs) {
    try {
      sent += await withTenant(org.id, async (tx) => {
        // Primeiro aviso: o da categoria (expiry_rules) ou o da organização (30 por omissão).
        const [settings] = await tx.select({ days: organizations.expiryFirstNoticeDays }).from(organizations).where(eq(organizations.id, org.id));
        const orgDays = settings?.days ?? 30;
        const rules = new Map((await tx.select().from(expiryRules).where(eq(expiryRules.tenantId, org.id))).map(r => [r.categoryId, r.firstNoticeDays]));
        const maxDays = Math.max(orgDays, 30, ...rules.values());
        const rows = await tx.select({
          categoryId: identifiers.categoryId,
          id: identifiers.id, identifier: identifiers.identifier, validUntil: identifiers.validUntil, stage: identifiers.expiryStage,
          createdBy: identifiers.createdBy, counterparty: identifiers.counterparty, sectorId: identifiers.sectorId,
          categoryName: categories.name, supervisorId: sectors.supervisorId,
        }).from(identifiers)
          .leftJoin(categories, eq(categories.id, identifiers.categoryId))
          .leftJoin(sectors, eq(sectors.id, identifiers.sectorId))
          .where(and(
            eq(identifiers.tenantId, org.id), isNotNull(identifiers.validUntil), ne(identifiers.status, "cancelled"), isNull(identifiers.revokedAt),
            gte(identifiers.validUntil, shift(today, -7)), lte(identifiers.validUntil, shift(today, maxDays)),
          ));
        let n = 0;
        for (const r of rows) {
          const stage = expiryStageFor(r.validUntil!, today, rules.get(r.categoryId) ?? orgDays);
          if (stage === 0 || stage <= r.stage) continue;
          const primary = await tx.query.documents.findFirst({
            where: and(eq(documents.identifierId, r.id), eq(documents.kind, "primary")), columns: { id: true, uploadedBy: true },
          });
          await onDocumentExpiring(tx, {
            tenantId: org.id, identifier: r.identifier, documentId: primary?.id ?? null, validUntil: r.validUntil!,
            daysLeft: Math.max(0, daysUntil(r.validUntil!, today)), stage, counterparty: r.counterparty, categoryName: r.categoryName,
            recipientIds: [r.createdBy, primary?.uploadedBy, r.supervisorId],
          });
          await tx.update(identifiers).set({ expiryStage: stage }).where(eq(identifiers.id, r.id));
          n++;
        }
        return n;
      });
    } catch (err) {
      logger.warn({ err, tenantId: org.id }, "[VALIDADE] falha nos avisos de documentos a expirar");
    }
  }
  return sent;
}
