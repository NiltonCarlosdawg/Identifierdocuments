/**
 * Lembretes de aprovações paradas, na verificação diária (BullMQ, 08:00 UTC): quem tem pedidos
 * pendentes há APPROVAL_REMINDER_DAYS dias ou mais recebe um aviso na app e um e-mail com a lista
 * (um por pessoa e por dia). Sem supervisor atribuído, avisam-se os administradores.
 */
import { and, eq, gte, inArray, isNull, lte, or } from "drizzle-orm";
import { lookupDb } from "../db";
import { withTenant } from "../db/withTenant";
import { approvals, documents, identifiers, notifications, organizations, roles, userRoles, users } from "../db/schema";
import { logger } from "../lib/logger";
import { notify } from "../services/notification.service";
import { onApprovalReminder } from "../services/email/tenant-email.service";
import { todayIn } from "../services/identifier-fields.service";

export const APPROVAL_REMINDER_DAYS = 3;
const DAY = 86_400_000;

export async function runApprovalReminders(now: Date, onlyOrg?: string): Promise<number> {
  const day = todayIn(now);
  const startOfDay = new Date(now.getTime() - 20 * 3_600_000); // no máximo um lembrete a cada 20 h
  const cutoff = new Date(now.getTime() - APPROVAL_REMINDER_DAYS * DAY);
  const orgs = onlyOrg ? [{ id: onlyOrg }] : await lookupDb.select({ id: organizations.id }).from(organizations);
  let sent = 0;
  for (const org of orgs) {
    try {
      sent += await withTenant(org.id, async (tx) => {
        const rows = await tx.select({
          id: approvals.id, supervisorId: approvals.supervisorId, requesterId: approvals.requesterId,
          requestedAt: approvals.requestedAt, identifier: identifiers.identifier,
        }).from(approvals)
          .innerJoin(documents, eq(documents.id, approvals.documentId))
          .innerJoin(identifiers, eq(identifiers.id, documents.identifierId))
          .where(and(eq(approvals.tenantId, org.id), eq(approvals.status, "pending"), lte(approvals.requestedAt, cutoff)));
        if (rows.length === 0) return 0;

        let admins: string[] | null = null;
        const byPerson = new Map<string, { identifier: string; days: number }[]>();
        for (const r of rows) {
          let who = r.supervisorId ? [r.supervisorId] : null;
          if (!who) {
            admins ??= (await tx.selectDistinct({ id: users.id }).from(users)
              .innerJoin(userRoles, eq(userRoles.userId, users.id)).innerJoin(roles, eq(roles.id, userRoles.roleId))
              .where(and(eq(users.tenantId, org.id), eq(users.isActive, true), eq(roles.name, "ORG_ADMIN"),
                or(isNull(roles.tenantId), eq(roles.tenantId, org.id))))).map(u => u.id);
            who = admins;
          }
          const days = Math.floor((now.getTime() - r.requestedAt.getTime()) / DAY);
          for (const id of who) {
            if (id === r.requesterId) continue; // ninguém decide o próprio pedido
            const list = byPerson.get(id) ?? [];
            list.push({ identifier: r.identifier, days });
            byPerson.set(id, list);
          }
        }

        // Quem já recebeu o lembrete nas últimas 20 h não recebe outro.
        const people = [...byPerson.keys()];
        const recent = new Set((await tx.select({ userId: notifications.userId }).from(notifications)
          .where(and(inArray(notifications.userId, people), eq(notifications.type, "approval:reminder"), gte(notifications.createdAt, startOfDay))))
          .map(n => n.userId));
        let n = 0;
        for (const [userId, items] of byPerson) {
          if (recent.has(userId)) continue;
          items.sort((a, b) => b.days - a.days);
          await notify(tx, { type: "approval:reminder", userId, tenantId: org.id, payload: { count: items.length, oldestDays: items[0].days } });
          await onApprovalReminder(tx, { tenantId: org.id, userId, day, items, total: items.length });
          n++;
        }
        return n;
      });
    } catch (err) {
      logger.warn({ err, tenantId: org.id }, "[APPROVAL_REMINDERS] Falha numa organização.");
    }
  }
  return sent;
}
