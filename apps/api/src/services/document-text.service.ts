/**
 * Texto completo dos documentos (migração 0040): o que a API extrai ao receber o ficheiro e o que
 * o desktop lê por OCR nos digitalizados, para a pesquisa e, a seguir, para o assistente de IA.
 *
 * O OCR corre nos computadores (Tesseract, sem rede): cada um pede um lote (`claimOcrBatch`), faz
 * o OCR e devolve o texto (`saveOcrText`). A reserva de 15 minutos evita que dois computadores
 * leiam o mesmo ficheiro.
 */
import { and, desc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { lookupDb, type DB } from "../db";
import { withTenant } from "../db/withTenant";
import { auditLogs, documents, documentVersions, identifiers, organizations } from "../db/schema";
import type { AuthPayload } from "../middleware/auth";
import { getFreshRoles } from "../middleware/auth";
import { isTenantAdmin } from "./access-decision.service";
import { getSharedDocIds } from "./identifier.service";
import { extractDocumentText, identifierExcerpt, isOcrCandidate } from "./document.service";
import { normalizeSearch } from "./attachment.service";
import { logger } from "../lib/logger";

export const MAX_CONTENT_TEXT = 100_000;
export const OCR_CLAIM_MINUTES = 15;

/** Menos de 30 caracteres visíveis: é um digitalizado (ou um PDF só com imagens). */
export function hasMeaningfulText(text: string | null | undefined): boolean {
  return !!text && text.replace(/\s+/g, "").length >= 30;
}

/** Colunas de texto de uma versão nova, a partir do que a API conseguiu extrair. */
export function textColumns(text: string | null | undefined, mimeType: string, filename: string) {
  if (hasMeaningfulText(text)) return { contentText: text!.slice(0, MAX_CONTENT_TEXT), textSource: "extracted" as const };
  if (isOcrCandidate(mimeType, filename)) return { contentText: null, textSource: "none" as const };
  return { contentText: null, textSource: null };
}

/** Palavras da pesquisa que o índice de texto entende (minúsculas, sem acentos, só letras e números). */
export function searchWords(q: string): string[] {
  return [...new Set(normalizeSearch(q).split(/\s+/).map((w) => w.replace(/[^a-z0-9]/g, "")).filter((w) => w.length >= 2))].slice(0, 8);
}

/**
 * Para cada palavra, os documentos cuja versão actual a contém no texto (prefixo: "factur"
 * encontra "facturação"). O RLS da transacção limita à organização.
 */
export async function findTextMatches(tx: DB, words: string[]): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  for (const w of words) {
    const rows = await tx.select({ documentId: documentVersions.documentId }).from(documentVersions)
      .where(and(eq(documentVersions.isCurrent, true), sql`content_tsv @@ to_tsquery('simple', ${w + ":*"})`));
    out.set(w, new Set(rows.map((r) => r.documentId)));
  }
  return out;
}

export interface OcrJob {
  documentId: string;
  versionId: string;
  identifier: string | null;
  filename: string;
  mimeType: string;
  fileSize: number;
  version: number;
}

/**
 * Reserva até `limit` digitalizados à espera de OCR que este utilizador pode abrir (as mesmas
 * regras da lista de documentos). Só ficam com ele os que nenhum outro computador reservou.
 */
export async function claimOcrBatch(tx: DB, auth: AuthPayload, limit = 3): Promise<OcrJob[]> {
  const cutoff = new Date(Date.now() - OCR_CLAIM_MINUTES * 60_000);
  const rows = await tx.select({
    versionId: documentVersions.id, documentId: documents.id, version: documentVersions.version,
    filename: documentVersions.filename, mimeType: documentVersions.mimeType, fileSize: documentVersions.fileSize,
    uploadedBy: documents.uploadedBy, identifier: identifiers.identifier, visibility: identifiers.visibility, sectorId: identifiers.sectorId,
  }).from(documentVersions)
    .innerJoin(documents, eq(documents.id, documentVersions.documentId))
    .leftJoin(identifiers, eq(identifiers.id, documents.identifierId))
    .where(and(
      eq(documentVersions.tenantId, auth.tenantId), eq(documentVersions.isCurrent, true), eq(documentVersions.textSource, "none"),
      or(isNull(documentVersions.ocrClaimedAt), lt(documentVersions.ocrClaimedAt, cutoff)),
    ))
    .orderBy(desc(documentVersions.createdAt)).limit(50);
  if (!rows.length) return [];

  const isAdmin = isTenantAdmin(await getFreshRoles(auth.userId, auth.tenantId, tx));
  const shared = isAdmin ? new Set<string>() : await getSharedDocIds(tx, auth);
  const visible = rows.filter((r) => isAdmin || r.uploadedBy === auth.userId || (r.visibility ?? "public") === "public"
    || (r.sectorId != null && r.sectorId === auth.sectorId) || shared.has(r.documentId)).slice(0, Math.min(Math.max(limit, 1), 10));
  if (!visible.length) return [];

  // A condição repete-se no UPDATE: se outro computador reservou entretanto, não volta.
  const claimed = await tx.update(documentVersions).set({ ocrClaimedAt: new Date() })
    .where(and(inArray(documentVersions.id, visible.map((r) => r.versionId)), eq(documentVersions.textSource, "none"),
      or(isNull(documentVersions.ocrClaimedAt), lt(documentVersions.ocrClaimedAt, cutoff))))
    .returning({ id: documentVersions.id });
  const ids = new Set(claimed.map((c) => c.id));
  return visible.filter((r) => ids.has(r.versionId)).map((r) => ({
    documentId: r.documentId, versionId: r.versionId, identifier: r.identifier, filename: r.filename,
    mimeType: r.mimeType, fileSize: r.fileSize, version: r.version,
  }));
}

export type SaveOcrError = "NOT_FOUND" | "ALREADY_HAS_TEXT";

/**
 * Guarda o texto lido por OCR numa versão que estava à espera ("" = o OCR não encontrou texto:
 * não volta a ser pedido). Só quem pode abrir o documento, e nunca por cima de texto extraído.
 */
export async function saveOcrText(tx: DB, auth: AuthPayload, versionId: string, text: string, ip?: string | null)
  : Promise<{ ok: true; identifierFound: boolean } | { error: SaveOcrError }> {
  const [row] = await tx.select({
    id: documentVersions.id, documentId: documentVersions.documentId, textSource: documentVersions.textSource,
    uploadedBy: documents.uploadedBy, identifier: identifiers.identifier, visibility: identifiers.visibility, sectorId: identifiers.sectorId,
  }).from(documentVersions)
    .innerJoin(documents, eq(documents.id, documentVersions.documentId))
    .leftJoin(identifiers, eq(identifiers.id, documents.identifierId))
    .where(and(eq(documentVersions.id, versionId), eq(documentVersions.tenantId, auth.tenantId))).limit(1);
  if (!row) return { error: "NOT_FOUND" };
  const isAdmin = isTenantAdmin(await getFreshRoles(auth.userId, auth.tenantId, tx));
  const canSee = isAdmin || row.uploadedBy === auth.userId || (row.visibility ?? "public") === "public"
    || (row.sectorId != null && row.sectorId === auth.sectorId) || (await getSharedDocIds(tx, auth)).has(row.documentId);
  if (!canSee) return { error: "NOT_FOUND" }; // não revela que existe
  if (row.textSource === "extracted") return { error: "ALREADY_HAS_TEXT" };

  const clean = text.replace(/\u0000/g, "").slice(0, MAX_CONTENT_TEXT);
  const excerpt = row.identifier ? identifierExcerpt(clean, row.identifier) : undefined;
  await tx.update(documentVersions).set({
    contentText: clean || null, textSource: "ocr", ocrClaimedAt: null,
    ...(excerpt ? { extractedText: excerpt } : {}),
  }).where(eq(documentVersions.id, versionId));
  await tx.insert(auditLogs).values({
    tenantId: auth.tenantId, userId: auth.userId, action: "OCR_TEXT", resource: "documents", resourceId: row.documentId,
    metadata: JSON.stringify({ versionId, chars: clean.length, identifierFound: !!excerpt }), ip: ip ?? null,
  });
  return { ok: true, identifierFound: !!excerpt };
}

/**
 * Ficheiros enviados antes da migração 0040: extrai o texto (ou marca os digitalizados para OCR).
 * Corre no arranque, em lotes, como o backfill do SHA-256.
 */
export async function backfillVersionText(batch = 200, onlyOrg?: string): Promise<number> {
  const orgs = onlyOrg ? [{ id: onlyOrg }] : await lookupDb.select({ id: organizations.id }).from(organizations);
  let done = 0;
  for (const org of orgs) {
    await withTenant(org.id, async (tx) => {
      const rows = await tx.select({ id: documentVersions.id, filePath: documentVersions.filePath, mimeType: documentVersions.mimeType, filename: documentVersions.filename })
        .from(documentVersions).where(and(eq(documentVersions.tenantId, org.id), isNull(documentVersions.textSource))).limit(batch);
      for (const r of rows) {
        let text = "";
        try {
          text = (await extractDocumentText(r.filePath, r.mimeType)).text;
        } catch (err: any) {
          if (err?.code !== "ENOENT" && !/ENOENT/.test(String(err?.message))) logger.warn({ err, versionId: r.id }, "[TEXTO] não consegui extrair o texto");
        }
        const cols = textColumns(text, r.mimeType, r.filename);
        // Sem texto nem OCR possível (DOCX ilegível, ficheiro em falta): 'none' só para candidatos ao OCR.
        await tx.update(documentVersions).set({ contentText: cols.contentText, textSource: cols.textSource ?? "extracted" })
          .where(eq(documentVersions.id, r.id));
        done++;
      }
    });
  }
  return done;
}
