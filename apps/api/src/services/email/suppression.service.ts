/**
 * Lista de bloqueio de e-mails (0063).
 *
 * Um endereço entra na lista quando o fornecedor avisa que devolveu (bounced) ou que o
 * destinatário marcou a mensagem como spam. O worker consulta a lista antes de enviar, para
 * não repetir envios que só gastam reputação do domínio.
 */
import { and, desc, eq, sql } from "drizzle-orm";
import type { DB } from "../../db";
import { emailSuppressions } from "../../db/schema";

export type SuppressionReason = "bounced" | "complained" | "manual";

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export async function isSuppressed(tx: DB, tenantId: string, email: string): Promise<boolean> {
  const row = await tx.query.emailSuppressions.findFirst({
    where: and(
      eq(emailSuppressions.tenantId, tenantId),
      sql`lower(${emailSuppressions.email}) = ${normalizeEmail(email)}`,
    ),
    columns: { id: true },
  });
  return Boolean(row);
}

export async function addSuppression(
  tx: DB, tenantId: string, email: string, reason: SuppressionReason, detail?: string | null,
): Promise<void> {
  await tx.insert(emailSuppressions).values({
    tenantId,
    email: normalizeEmail(email),
    reason,
    detail: detail?.trim().slice(0, 500) || null,
  }).onConflictDoNothing();
}

export async function listSuppressions(tx: DB, tenantId: string) {
  return tx.select().from(emailSuppressions)
    .where(eq(emailSuppressions.tenantId, tenantId))
    .orderBy(desc(emailSuppressions.createdAt))
    .limit(200);
}

export async function removeSuppression(tx: DB, tenantId: string, id: string): Promise<boolean> {
  const rows = await tx.delete(emailSuppressions)
    .where(and(eq(emailSuppressions.id, id), eq(emailSuppressions.tenantId, tenantId)))
    .returning({ id: emailSuppressions.id });
  return rows.length > 0;
}
