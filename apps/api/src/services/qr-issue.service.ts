/**
 * Emitir o QR de autenticidade de um identificador (semana 2). O QR nasce com o identificador e
 * fica registado em identifier_qr_issues: um pedido seguinte devolve o mesmo QR, e uma
 * reemissão cria outro sem invalidar o anterior, que pode já estar impresso.
 */
import { and, desc, eq, isNull } from "drizzle-orm";
import type { DB } from "../db";
import { auditLogs, identifierQrIssues, identifiers, organizations, signingKeys } from "../db/schema";
import type { AuthPayload } from "../middleware/auth";
import { getIdentifier } from "./identifier.service";
import { onIdentifierRevoked } from "./email/tenant-email.service";
import { currentSigningKey, issueQr, qrUrl } from "./qr.service";

export class QrError extends Error {
  constructor(public code: string, message: string, public status: number) { super(message); }
}

/** AAAA-MM-DD a partir do identificador (…-2026-1129-007); senão, a data de criação em Luanda. */
export function issueDateOf(identifier: string, createdAt: Date): string {
  const m = identifier.match(/-(\d{4})-(\d{2})(\d{2})-\d+$/);
  if (m) {
    const iso = `${m[1]}-${m[2]}-${m[3]}`;
    if (!Number.isNaN(Date.parse(`${iso}T00:00:00Z`))) return iso;
  }
  return new Intl.DateTimeFormat("en-CA", { timeZone: process.env.IDENTIFIER_TIMEZONE || "Africa/Luanda" }).format(createdAt);
}

export interface QrView {
  identifier: string;
  payload: string;
  url: string;
  kid: string;
  issuedAt: string;
  reissued: boolean;
}

export async function getOrIssueQr(
  tx: DB, auth: AuthPayload, identifierStr: string, opts: { reissue?: boolean; ip?: string } = {},
): Promise<QrView> {
  const key = currentSigningKey();
  if (!key) throw new QrError("QR_DISABLED", "O QR de autenticidade ainda não está activo neste servidor.", 503);

  const row = await getIdentifier(tx, auth, identifierStr, opts.ip);
  if (!row) throw new QrError("NOT_FOUND", "Identificador não encontrado.", 404);
  if (row.status === "cancelled") throw new QrError("IDENTIFIER_CANCELLED", "Um identificador cancelado não recebe QR.", 409);
  if (row.revokedAt) throw new QrError("IDENTIFIER_REVOKED", "Um identificador revogado não recebe QR novo.", 409);

  const [current] = await tx.select().from(identifierQrIssues)
    .where(and(eq(identifierQrIssues.identifierId, row.id), isNull(identifierQrIssues.replacedAt)))
    .orderBy(desc(identifierQrIssues.issuedAt)).limit(1);
  if (current && !opts.reissue) {
    return {
      identifier: row.identifier, payload: current.payload, url: qrUrl(current.payload),
      kid: current.kid, issuedAt: current.issuedAt.toISOString(), reissued: false,
    };
  }

  const org = await tx.query.organizations.findFirst({ where: eq(organizations.id, auth.tenantId), columns: { name: true } });
  if (!org) throw new QrError("NOT_FOUND", "Organização não encontrada.", 404);

  const issuedAt = new Date();
  const qr = issueQr({
    identifier: row.identifier, orgId: auth.tenantId, orgName: org.name, category: row.categoryId,
    issueDate: issueDateOf(row.identifier, row.createdAt), issuedAt,
  }, key);

  // A chave é publicada no arranque; isto cobre a corrida de um pedido feito antes disso.
  await tx.insert(signingKeys).values({ kid: key.kid, publicJwk: key.publicKey.export({ format: "jwk" }) as any }).onConflictDoNothing();
  if (current) {
    await tx.update(identifierQrIssues).set({ replacedAt: issuedAt }).where(eq(identifierQrIssues.id, current.id));
  }
  await tx.insert(identifierQrIssues).values({
    tenantId: auth.tenantId, identifierId: row.id, payload: qr.payload, sigSha256: qr.sigSha256,
    kid: qr.kid, issuedAt, issuedBy: auth.userId,
  });
  await tx.insert(auditLogs).values({
    tenantId: auth.tenantId, userId: auth.userId, action: current ? "QR_REISSUED" : "QR_ISSUED",
    resource: "identifiers", resourceId: row.id, ip: opts.ip ?? null,
    metadata: JSON.stringify({ identifier: row.identifier, kid: qr.kid, sigSha256: qr.sigSha256 }),
  });
  return {
    identifier: row.identifier, payload: qr.payload, url: qr.url, kid: qr.kid,
    issuedAt: issuedAt.toISOString(), reissued: Boolean(current),
  };
}

/* ───────────── Revogar e substituir (semana 3; só o administrador, nas rotas) ───────────── */

export async function revokeIdentifier(
  tx: DB, auth: AuthPayload, identifierStr: string, input: { reason: string; reasonPublic?: boolean }, ip?: string,
) {
  const reason = input.reason.trim();
  if (reason.length < 3) throw new QrError("VALIDATION_ERROR", "Indique o motivo da revogação.", 422);
  const row = await tx.query.identifiers.findFirst({
    where: and(eq(identifiers.identifier, identifierStr), eq(identifiers.tenantId, auth.tenantId)),
  });
  if (!row) throw new QrError("NOT_FOUND", "Identificador não encontrado.", 404);
  if (row.revokedAt) throw new QrError("ALREADY_REVOKED", "Este documento já está revogado.", 409);
  const now = new Date();
  await tx.update(identifiers).set({
    revokedAt: now, revokedReason: reason, revokedReasonPublic: Boolean(input.reasonPublic), revokedBy: auth.userId,
  }).where(eq(identifiers.id, row.id));
  await tx.insert(auditLogs).values({
    tenantId: auth.tenantId, userId: auth.userId, action: "REVOKE", resource: "identifiers", resourceId: row.id, ip: ip ?? null,
    metadata: JSON.stringify({ identifier: row.identifier, reason, reasonPublic: Boolean(input.reasonPublic) }),
  });
  await onIdentifierRevoked(tx, { tenantId: auth.tenantId, identifier: row.identifier, userId: auth.userId, reason });
  return { identifier: row.identifier, revokedAt: now.toISOString() };
}

/** Indica o documento que substitui este (ou null para tirar a indicação). */
export async function supersedeIdentifier(
  tx: DB, auth: AuthPayload, identifierStr: string, by: string | null, ip?: string,
) {
  const row = await tx.query.identifiers.findFirst({
    where: and(eq(identifiers.identifier, identifierStr), eq(identifiers.tenantId, auth.tenantId)),
  });
  if (!row) throw new QrError("NOT_FOUND", "Identificador não encontrado.", 404);
  if (by !== null) {
    if (by === row.identifier) throw new QrError("VALIDATION_ERROR", "Um documento não se pode substituir a si próprio.", 422);
    const target = await tx.query.identifiers.findFirst({
      where: and(eq(identifiers.identifier, by), eq(identifiers.tenantId, auth.tenantId)),
    });
    if (!target) throw new QrError("NOT_FOUND", "O identificador que o substitui não existe nesta organização.", 404);
    if (target.revokedAt || target.status === "cancelled") throw new QrError("VALIDATION_ERROR", "O substituto está revogado ou cancelado.", 422);
  }
  await tx.update(identifiers).set({ supersededBy: by }).where(eq(identifiers.id, row.id));
  await tx.insert(auditLogs).values({
    tenantId: auth.tenantId, userId: auth.userId, action: by ? "SUPERSEDE" : "SUPERSEDE_CLEARED", resource: "identifiers",
    resourceId: row.id, ip: ip ?? null, metadata: JSON.stringify({ identifier: row.identifier, supersededBy: by }),
  });
  return { identifier: row.identifier, supersededBy: by };
}
