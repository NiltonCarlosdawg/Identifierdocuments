/**
 * Verificação pública do QR de autenticidade (semana 3): POST /public/verify e
 * GET /public/revocations. Sem autenticação, por isso:
 *  - nunca aceita só o identificador: exige o QR assinado inteiro (os identificadores são
 *    sequenciais e podiam ser enumerados);
 *  - só lê com o GUC app.qr_verify (políticas só de leitura da migração 0039), dentro desta
 *    transacção;
 *  - devolve o mínimo: estado, organização, tipo, data, versão. Nunca o conteúdo, o ficheiro,
 *    utilizadores ou sectores.
 */
import { failureReason, recordVerifyFailure } from "./qr-security.service";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { and, desc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { db, lookupDb, type DB } from "../db";
import { withTenant } from "../db/withTenant";
import {
  categories, documentVersions, documents, identifierQrIssues, identifiers, organizations, qrVerificationCounts,
} from "../db/schema";
import { logger } from "../lib/logger";
import { checkQr, loadTrustList, type QrCheck, type TrustedKey } from "./qr.service";

export function qrVerifyTx<T>(fn: (tx: DB) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('app.qr_verify', 'on', true)`);
    return fn(tx as unknown as DB);
  });
}

/* Lista de chaves em memória durante 5 minutos (mudam uma vez por ano). */
let trustCache: { at: number; trust: Map<string, TrustedKey> } | null = null;
export async function trustList(force = false) {
  if (!force && trustCache && Date.now() - trustCache.at < 5 * 60_000) return trustCache.trust;
  trustCache = { at: Date.now(), trust: await loadTrustList() };
  return trustCache.trust;
}
export function resetTrustCache() { trustCache = null; }

export type PublicStatus = "valid" | "no_document" | "superseded" | "revoked" | "invalid";

export interface PublicVerification {
  status: PublicStatus;
  identifier?: string;
  organization?: string;
  category?: string;
  issueDate?: string;
  /** Versão actual do documento e quando foi registada. */
  version?: { number: number; registeredAt: string };
  revokedAt?: string;
  /** Só se a organização o marcou como público. */
  revokedReason?: string;
  supersededBy?: string;
  /** A chave que assinou foi comprometida, mas este QR está no registo: reemitir. */
  reissueRecommended?: boolean;
  /** Resultado da comparação do ficheiro, quando foi enviado o SHA-256. */
  file?: { match: true; version: number; registeredAt: string } | { match: false };
  checkedAt: string;
}

const HEX64 = /^[0-9a-f]{64}$/;

export async function verifyPublic(input: { qr: string; fileSha256?: string }, now = new Date()): Promise<PublicVerification> {
  const checkedAt = now.toISOString();
  const first = checkQr(input.qr, await trustList());
  // Chave desconhecida: pode ser uma rotação recente; relê a lista uma vez.
  const r = "reason" in first && first.reason === "unknown_key" ? checkQr(input.qr, await trustList(true)) : first;
  if (!r.ok) {
    const reason = failureReason((r as Extract<QrCheck, { ok: false }>).reason);
    await qrVerifyTx((tx) => recordVerifyFailure(tx, reason, {}, now)).catch(() => {});
    return { status: "invalid", checkedAt };
  }
  const ok = r as Extract<QrCheck, { ok: true }>;

  return qrVerifyTx(async (tx) => {
    // O registo decide: uma assinatura válida que não foi emitida por nós (chave roubada) é inválida.
    const [issue] = await tx.select({ identifierId: identifierQrIssues.identifierId, tenantId: identifierQrIssues.tenantId })
      .from(identifierQrIssues).where(eq(identifierQrIssues.sigSha256, ok.sigSha256)).limit(1);
    if (!issue) {
      await recordVerifyFailure(tx, "not_registered", { kid: ok.kid, identifier: ok.claims.identifier }, now);
      return { status: "invalid" as const, checkedAt };
    }

    const [row] = await tx.select({
      id: identifiers.id, identifier: identifiers.identifier, status: identifiers.status,
      revokedAt: identifiers.revokedAt, revokedReason: identifiers.revokedReason,
      revokedReasonPublic: identifiers.revokedReasonPublic, supersededBy: identifiers.supersededBy,
      orgName: organizations.name, categoryName: categories.name,
    }).from(identifiers)
      .innerJoin(organizations, eq(organizations.id, identifiers.tenantId))
      .innerJoin(categories, eq(categories.id, identifiers.categoryId))
      .where(eq(identifiers.id, issue.identifierId)).limit(1);
    if (!row || row.identifier !== ok.claims.identifier) {
      await recordVerifyFailure(tx, "identifier_mismatch", { kid: ok.kid, identifier: ok.claims.identifier }, now);
      return { status: "invalid" as const, checkedAt };
    }

    const docIds = (await tx.select({ id: documents.id }).from(documents)
      .where(eq(documents.identifierId, row.id))).map((d) => d.id);
    const [current] = docIds.length ? await tx.select({ version: documentVersions.version, createdAt: documentVersions.createdAt })
      .from(documentVersions)
      .innerJoin(documents, eq(documents.id, documentVersions.documentId))
      .where(and(inArray(documentVersions.documentId, docIds), eq(documentVersions.isCurrent, true), eq(documents.kind, "primary")))
      .orderBy(desc(documentVersions.createdAt)).limit(1) : [];

    let file: PublicVerification["file"];
    if (input.fileSha256 !== undefined) {
      const sha = input.fileSha256.toLowerCase();
      const [m] = HEX64.test(sha) && docIds.length ? await tx.select({ version: documentVersions.version, createdAt: documentVersions.createdAt })
        .from(documentVersions)
        .where(and(inArray(documentVersions.documentId, docIds), eq(documentVersions.sha256, sha)))
        .orderBy(desc(documentVersions.createdAt)).limit(1) : [];
      file = m ? { match: true, version: m.version, registeredAt: m.createdAt.toISOString() } : { match: false };
    }

    // Contagem agregada por dia, sem IP.
    await tx.insert(qrVerificationCounts).values({ tenantId: issue.tenantId, identifierId: row.id, day: checkedAt.slice(0, 10), count: 1 })
      .onConflictDoUpdate({ target: [qrVerificationCounts.identifierId, qrVerificationCounts.day], set: { count: sql`${qrVerificationCounts.count} + 1` } });

    const revoked = row.revokedAt || row.status === "cancelled";
    const status: PublicStatus = revoked ? "revoked" : row.supersededBy ? "superseded" : current ? "valid" : "no_document";
    return {
      status,
      identifier: row.identifier,
      organization: row.orgName,
      category: row.categoryName,
      issueDate: ok.claims.issueDate,
      ...(current ? { version: { number: current.version, registeredAt: current.createdAt.toISOString() } } : {}),
      ...(revoked && row.revokedAt ? { revokedAt: row.revokedAt.toISOString() } : {}),
      ...(revoked && row.revokedReasonPublic && row.revokedReason ? { revokedReason: row.revokedReason } : {}),
      ...(row.supersededBy && !revoked ? { supersededBy: row.supersededBy } : {}),
      ...(ok.key === "compromised" ? { reissueRecommended: true } : {}),
      ...(file ? { file } : {}),
      checkedAt,
    };
  });
}

/**
 * Lista para verificar sem rede: SHA-256 dos identificadores revogados ou cancelados que têm QR.
 * Nunca os identificadores em claro (não se podem enumerar a partir daqui).
 */
export async function revocationList(now = new Date()) {
  const rows = await qrVerifyTx((tx) => tx.selectDistinct({ identifier: identifiers.identifier })
    .from(identifiers)
    .innerJoin(identifierQrIssues, eq(identifierQrIssues.identifierId, identifiers.id))
    .where(or(isNotNull(identifiers.revokedAt), eq(identifiers.status, "cancelled"))));
  return {
    generatedAt: now.toISOString(),
    revoked: rows.map((r) => createHash("sha256").update(r.identifier).digest("hex")).sort(),
  };
}

/** Calcula o SHA-256 dos ficheiros enviados antes da migração 0039 (corre no arranque, em lotes). */
export async function backfillVersionHashes(batch = 200): Promise<number> {
  const orgs = await lookupDb.select({ id: organizations.id }).from(organizations);
  let done = 0;
  for (const org of orgs) {
    await withTenant(org.id, async (tx) => {
      const rows = await tx.select({ id: documentVersions.id, filePath: documentVersions.filePath })
        .from(documentVersions).where(and(eq(documentVersions.tenantId, org.id), isNull(documentVersions.sha256))).limit(batch);
      for (const r of rows) {
        try {
          const sha = createHash("sha256").update(await readFile(r.filePath)).digest("hex");
          await tx.update(documentVersions).set({ sha256: sha }).where(eq(documentVersions.id, r.id));
          done++;
        } catch (err: any) {
          if (err?.code !== "ENOENT") logger.warn({ err, versionId: r.id }, "[QR] não consegui calcular o SHA-256");
        }
      }
    });
  }
  return done;
}
