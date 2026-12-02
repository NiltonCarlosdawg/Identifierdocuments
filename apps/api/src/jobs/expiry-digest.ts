/**
 * Resumo semanal de validades, às segundas-feiras na verificação diária (BullMQ, 08:00 UTC): cada
 * pessoa recebe um e-mail com os documentos que criou, ou do setor que supervisiona, a expirar nos
 * próximos 30 dias ou expirados na última semana. Complementa os avisos por documento
 * (document-expiry.ts), que continuam.
 */
import { and, eq, gte, isNotNull, isNull, lte, ne } from "drizzle-orm";
import { lookupDb } from "../db";
import { withTenant } from "../db/withTenant";
import { categories, identifiers, organizations, sectors } from "../db/schema";
import { logger } from "../lib/logger";
import { onExpiryDigest } from "../services/email/tenant-email.service";
import { daysUntil, todayIn } from "../services/identifier-fields.service";

const shift = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Segunda-feira da semana de `day` (AAAA-MM-DD): chave do resumo, um por semana. */
export function weekKey(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  return shift(day, -((d.getUTCDay() + 6) % 7));
}

export async function runExpiryDigest(now: Date, opts: { onlyOrg?: string; force?: boolean } = {}): Promise<number> {
  const today = todayIn(now);
  if (!opts.force && new Date(`${today}T00:00:00Z`).getUTCDay() !== 1) return 0; // só às segundas (Luanda)
  const week = weekKey(today);
  const orgs = opts.onlyOrg ? [{ id: opts.onlyOrg }] : await lookupDb.select({ id: organizations.id }).from(organizations);
  let sent = 0;
  for (const org of orgs) {
    try {
      sent += await withTenant(org.id, async (tx) => {
        const rows = await tx.select({
          identifier: identifiers.identifier, validUntil: identifiers.validUntil, createdBy: identifiers.createdBy,
          supervisorId: sectors.supervisorId, categoryName: categories.name,
        }).from(identifiers)
          .leftJoin(categories, eq(categories.id, identifiers.categoryId))
          .leftJoin(sectors, eq(sectors.id, identifiers.sectorId))
          .where(and(
            eq(identifiers.tenantId, org.id), isNotNull(identifiers.validUntil), ne(identifiers.status, "cancelled"), isNull(identifiers.revokedAt),
            gte(identifiers.validUntil, shift(today, -7)), lte(identifiers.validUntil, shift(today, 30)),
          ));
        const byPerson = new Map<string, { identifier: string; validUntil: string; daysLeft: number; categoryName: string | null }[]>();
        for (const r of rows) {
          const item = { identifier: r.identifier, validUntil: r.validUntil!, daysLeft: daysUntil(r.validUntil!, today), categoryName: r.categoryName };
          for (const who of new Set([r.createdBy, r.supervisorId].filter((x): x is string => !!x))) {
            const list = byPerson.get(who) ?? [];
            list.push(item);
            byPerson.set(who, list);
          }
        }
        let n = 0;
        for (const [userId, items] of byPerson) {
          items.sort((a, b) => a.daysLeft - b.daysLeft);
          await onExpiryDigest(tx, { tenantId: org.id, userId, week, items });
          n++;
        }
        return n;
      });
    } catch (err) {
      logger.warn({ err, tenantId: org.id }, "[VALIDADE] falha no resumo semanal");
    }
  }
  return sent;
}
