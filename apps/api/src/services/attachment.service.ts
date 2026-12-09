import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { DB } from "../db";
import { identifiers, documents, documentVersions, documentShares, auditLogs, categories, users } from "../db/schema";
import { eq, and, or, ne, isNull, desc, inArray, count, sql, type SQL } from "drizzle-orm";
import { extractDocumentText, verifyDocumentContainsIdentifier } from "./document.service";
import { findTextMatches, searchWords, textColumns } from "./document-text.service";
import { amountText, matchesValidity, todayIn, type ValidityFilter } from "./identifier-fields.service";
import { getSharedDocIds } from "./identifier.service";
import type { AuthPayload } from "../middleware/auth";
import { getFreshRoles } from "../middleware/auth";
import { isTenantAdmin } from "./access-decision.service";
import { tryEnqueueThumbnail } from "../jobs/queues";
import { withIdempotency } from "../lib/idempotency";

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(APP_ROOT, "uploads");
const THUMBNAIL_DIR = process.env.THUMBNAIL_DIR || path.join(APP_ROOT, "thumbnails");
const THUMBNAIL_SCRIPT = process.env.THUMBNAIL_SCRIPT || path.join(APP_ROOT, "scripts", "generate_thumbnail.py");
const MAX_FILE_SIZE = Number(process.env.MAX_FILE_SIZE) || 52_428_800;

const RESOLVED_UPLOAD_DIR = path.resolve(UPLOAD_DIR);
const RESOLVED_THUMBNAIL_DIR = path.resolve(THUMBNAIL_DIR);

/** True se `candidate` está exactamente no dir ou num subcaminho (evita `/uploads` vs `/uploads_evil`).
 *
 * `candidate` pode ainda não existir (ficheiro por criar) — nesse caso o
 * `realpathSync` lançaria ENOENT e a verificação falharia sempre, pelo que se
 * resolve o ancestral existente mais próximo e se recompõe o caminho a partir
 * dele (mantém a detecção de symlinks que escapam do dir). */
export function isPathInsideDir(candidate: string, dir: string): boolean {
  try {
    const root = fs.realpathSync(path.resolve(dir));
    const target = path.resolve(candidate);
    let anchor = target;
    while (!fs.existsSync(anchor)) {
      const parent = path.dirname(anchor);
      if (parent === anchor) break;
      anchor = parent;
    }
    const resolved = path.resolve(fs.realpathSync(anchor), path.relative(anchor, target));
    return resolved === root || resolved.startsWith(root + path.sep);
  } catch {
    return false;
  }
}

if (!fs.existsSync(RESOLVED_UPLOAD_DIR)) fs.mkdirSync(RESOLVED_UPLOAD_DIR, { recursive: true });
if (!fs.existsSync(RESOLVED_THUMBNAIL_DIR)) fs.mkdirSync(RESOLVED_THUMBNAIL_DIR, { recursive: true });

export type DocumentKind = "primary" | "attachment";

export function pickPrimaryDocument<T extends { kind: string }>(docs: T[] | null | undefined): T | undefined {
  if (!docs?.length) return undefined;
  return docs.find((d) => d.kind === "primary") ?? undefined;
}

export function generateThumbnailAsync(filePath: string, docId: string): void {
  void runThumbnailJob(filePath, docId);
}

/** Gera thumbnail e espera o processo terminar (usado pelo worker BullMQ). */
export async function runThumbnailJob(filePath: string, docId: string): Promise<void> {
  if (!isPathInsideDir(filePath, RESOLVED_UPLOAD_DIR)) {
    console.error(`[THUMBNAIL] filePath fora de UPLOAD_DIR — recusado. docId=${docId}`);
    return;
  }
  // UUID v4-ish: só caracteres seguros no nome do ficheiro de saída
  if (!/^[0-9a-f-]{36}$/i.test(docId)) {
    console.error(`[THUMBNAIL] docId inválido — recusado. docId=${docId}`);
    return;
  }

  const supported = [".pdf", ".png", ".jpg", ".jpeg", ".gif", ".bmp", ".webp", ".docx"];
  const ext = path.extname(filePath).toLowerCase();
  if (!supported.includes(ext)) return;

  const thumbPath = path.join(RESOLVED_THUMBNAIL_DIR, `${docId}.png`);
  if (!isPathInsideDir(thumbPath, RESOLVED_THUMBNAIL_DIR)) {
    console.error(`[THUMBNAIL] thumbPath inválido — recusado. docId=${docId}`);
    return;
  }
  const scriptPath = path.resolve(THUMBNAIL_SCRIPT);

  if (!fs.existsSync(scriptPath)) {
    console.error(`[THUMBNAIL] Script não encontrado em ${scriptPath}. Verifique THUMBNAIL_SCRIPT. docId=${docId}`);
    return;
  }

  const { spawn } = await import("node:child_process");
  const { stderr: stderrText, code: exitCode } = await new Promise<{ stderr: string; code: number }>((resolve) => {
    const child = spawn("python3", [scriptPath, path.resolve(filePath), thumbPath], { stdio: ["ignore", "ignore", "pipe"] });
    let out = "";
    child.stderr?.on("data", (d) => (out += d.toString()));
    child.on("error", (e) => resolve({ stderr: e.message, code: 1 }));
    child.on("close", (code) => resolve({ stderr: out, code: code ?? 1 }));
  }).catch(() => ({ stderr: "", code: 1 }));
  if (exitCode !== 0) {
    console.error(
      `[THUMBNAIL] Falha ao gerar thumbnail para docId=${docId} (exit code ${exitCode}).` +
      (stderrText ? ` stderr: ${stderrText.slice(0, 2000)}` : " Sem output em stderr — verifique se python3 e as dependências do script estão instaladas neste ambiente."),
    );
    return;
  }
  if (!fs.existsSync(thumbPath)) {
    console.error(`[THUMBNAIL] Script terminou com sucesso (exit 0) mas não criou ${thumbPath}. docId=${docId}`);
  }
}

/** Preferência: fila BullMQ; fallback spawn local. */
export function scheduleThumbnail(filePath: string, docId: string): void {
  void tryEnqueueThumbnail(filePath, docId).then((queued) => {
    if (!queued) generateThumbnailAsync(filePath, docId);
  });
}

export function parseDocumentTags(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.filter((t): t is string => typeof t === "string").map((t) => t.trim()).filter(Boolean))];
  } catch {
    return [];
  }
}

export function serializeDocumentTags(tags: string[]): string {
  const unique = [...new Set(tags.map((t) => t.trim()).filter(Boolean))].slice(0, 24);
  return JSON.stringify(unique);
}

function sanitizeFilename(name: string): string {
  return path.basename(name).replace(/[<>:"/\\|?*\x00-\x1F]/g, "_").slice(0, 255);
}

async function writeUploadFile(file: File, identifier: string): Promise<{ finalPath: string; safeName: string; buffer: Buffer; sha256: string }> {
  if (file.size > MAX_FILE_SIZE) throw new Error(`Ficheiro demasiado grande. Máximo: ${MAX_FILE_SIZE / 1024 / 1024}MB`);
  const safeName = sanitizeFilename(file.name);
  const arrayBuffer = await file.arrayBuffer();
  const buffer = Buffer.from(arrayBuffer);
  const ext = path.extname(safeName) || "";
  const finalName = `${identifier.replace(/[^a-zA-Z0-9_-]/g, "_")}_${Date.now()}${ext}`;
  const finalPath = path.join(RESOLVED_UPLOAD_DIR, finalName);
  if (!isPathInsideDir(finalPath, RESOLVED_UPLOAD_DIR)) {
    throw new Error("Caminho de upload inválido.");
  }
  const fd = fs.openSync(finalPath, "wx");
  fs.writeSync(fd, buffer);
  fs.closeSync(fd);
  // SHA-256 do ficheiro: a verificação pública do QR compara ficheiros recebidos com o registado.
  return { finalPath, safeName, buffer, sha256: createHash("sha256").update(buffer).digest("hex") };
}

function hydrateDocument(
  doc: typeof documents.$inferSelect,
  current: typeof documentVersions.$inferSelect | null | undefined,
  extra?: Record<string, unknown>,
) {
  const { tags: tagsRaw, ...rest } = doc;
  return {
    ...rest,
    tags: parseDocumentTags(tagsRaw),
    filename: current?.filename ?? null,
    mimeType: current?.mimeType ?? null,
    // Nunca expor caminho absoluto do filesystem ao cliente
    fileSize: current?.fileSize ?? null,
    extractedText: current?.extractedText ?? null,
    uploadSource: current?.uploadSource ?? null,
    currentVersion: current?.version ?? null,
    ...extra,
  };
}

/**
 * Escrita (attach/version): criador do identificador, mesmo sector, ou ORG_ADMIN.
 * Partilha só concede leitura — não permite versionar/anexar.
 */
export async function canWriteIdentifier(
  tx: DB,
  auth: AuthPayload,
  idRow: { sectorId: string | null; createdBy?: string | null },
): Promise<boolean> {
  if (idRow.createdBy && idRow.createdBy === auth.userId) return true;
  if (idRow.sectorId != null && idRow.sectorId === auth.sectorId) return true;
  const roles = await getFreshRoles(auth.userId, auth.tenantId, tx);
  return roles.includes("ORG_ADMIN");
}

async function getCurrentVersion(tx: DB, documentId: string) {
  return tx.query.documentVersions.findFirst({
    where: and(eq(documentVersions.documentId, documentId), eq(documentVersions.isCurrent, true)),
  });
}

/** Primary attach: creates document kind=primary + version 1. Rejects if primary already exists. */
export async function attachDocument(
  tx: DB,
  auth: AuthPayload,
  opts: { identifier: string; file: File; uploadSource?: "manual" | "scanner" | "sync" | "integration"; idempotencyKey?: string },
  ip: string = "unknown",
) {
  const { identifier, file, uploadSource = "manual", idempotencyKey } = opts;

  return await withIdempotency(tx, auth.tenantId, idempotencyKey, async () => {
    const idRow = await tx.query.identifiers.findFirst({
      where: and(eq(identifiers.identifier, identifier), eq(identifiers.tenantId, auth.tenantId)),
      with: { documents: true },
    });
    if (!idRow) throw new Error(`Identificador '${identifier}' não encontrado.`);
    if (idRow.status === "cancelled") throw new Error("Não é possível associar a um identificador cancelado.");
    if (!(await canWriteIdentifier(tx, auth, idRow as any))) {
      throw new Error("Sem permissão para associar documentos a este identificador.");
    }

    const existingPrimary = pickPrimaryDocument(idRow.documents);
    if (existingPrimary || idRow.status === "attached") {
      throw new Error("Este identificador já possui um documento principal. Use uma nova versão ou um anexo.");
    }

    const { finalPath, safeName, sha256 } = await writeUploadFile(file, identifier);

    // A verificação é apenas informativa: o documento já não precisa de conter
    // o identificador no seu conteúdo para ser anexado.
    let verification: Awaited<ReturnType<typeof verifyDocumentContainsIdentifier>> | null = null;
    try {
      verification = await verifyDocumentContainsIdentifier(finalPath, file.type || "application/octet-stream", identifier);
    } catch {
      verification = null;
    }

    let doc: typeof documents.$inferSelect;
    let version: typeof documentVersions.$inferSelect;
    try {
      const inserted = await tx.transaction(async (tx2) => {
        const [newDoc] = await tx2.insert(documents).values({
          tenantId: auth.tenantId,
          identifierId: idRow.id,
          kind: "primary",
          uploadedBy: auth.userId,
        }).returning();

        const [newVersion] = await tx2.insert(documentVersions).values({
          tenantId: auth.tenantId,
          documentId: newDoc.id,
          version: 1,
          filename: safeName,
          mimeType: file.type || "application/octet-stream",
          filePath: finalPath,
          fileSize: file.size,
          sha256,
          extractedText: verification?.excerpt ?? null,
          ...textColumns(verification?.text, file.type || "application/octet-stream", safeName),
          uploadedBy: auth.userId,
          uploadSource,
          isCurrent: true,
        }).returning();

        await tx2.update(identifiers).set({ status: "attached" }).where(eq(identifiers.id, idRow.id));
        return { newDoc, newVersion };
      });
      doc = inserted.newDoc;
      version = inserted.newVersion;
    } catch (err: any) {
      fs.unlinkSync(finalPath);
      await tx.insert(auditLogs).values({
        tenantId: auth.tenantId, userId: auth.userId, action: "ATTACH_FAILED",
        resource: "documents", resourceId: idRow.id,
        metadata: JSON.stringify({ filename: file.name, reason: "concurrent_attach_or_db_error" }), ip,
      } as any);
      throw new Error("Este identificador já foi associado a um documento entretanto. Tente novamente.");
    }

    scheduleThumbnail(finalPath, doc.id);

    await tx.insert(auditLogs).values({
      tenantId: auth.tenantId, userId: auth.userId, action: "ATTACH",
      resource: "documents", resourceId: doc.id,
      metadata: JSON.stringify({ identifier, filename: safeName, method: verification?.method ?? "none" }), ip,
    } as any);

    const fullDoc = await tx.query.documents.findFirst({
      where: eq(documents.id, doc.id),
      with: { identifier: true },
    });

    return {
      success: true,
      message: "Documento associado com sucesso.",
      document: hydrateDocument(fullDoc!, version),
      verification,
    };
  });
}

/** New version of an existing document (primary or attachment). */
export async function createDocumentVersion(
  tx: DB,
  auth: AuthPayload,
  opts: { documentId: string; file: File; uploadSource?: "manual" | "scanner" | "sync" | "integration"; idempotencyKey?: string },
  ip: string = "unknown",
) {
  const { documentId, file, uploadSource = "manual", idempotencyKey } = opts;

  return await withIdempotency(tx, auth.tenantId, idempotencyKey, async () => {
    const doc = await tx.query.documents.findFirst({
      where: and(eq(documents.id, documentId), eq(documents.tenantId, auth.tenantId)),
      with: { identifier: true },
    });
    if (!doc) throw new Error("Documento não encontrado.");
    if (!doc.identifier) throw new Error("Identificador do documento não encontrado.");
    if (doc.identifier.status === "cancelled") throw new Error("Não é possível versionar um documento de identificador cancelado.");
    if (!(await canWriteIdentifier(tx, auth, doc.identifier as any))) {
      throw new Error("Sem permissão para criar versões deste documento.");
    }

    const identifier = doc.identifier.identifier;
    const { finalPath, safeName, sha256 } = await writeUploadFile(file, identifier);

  // Verificação informativa: não bloqueia a nova versão nem exige o identificador no ficheiro.
  let verification: Awaited<ReturnType<typeof verifyDocumentContainsIdentifier>> | null = null;
  if (doc.kind === "primary") {
    try {
      verification = await verifyDocumentContainsIdentifier(finalPath, file.type || "application/octet-stream", identifier);
    } catch {
      verification = null;
    }
  }

  let version: typeof documentVersions.$inferSelect;
  try {
    version = await tx.transaction(async (tx2) => {
      const latest = await tx2.query.documentVersions.findFirst({
        where: eq(documentVersions.documentId, doc.id),
        orderBy: [desc(documentVersions.version)],
      });
      const nextVersion = (latest?.version ?? 0) + 1;

      await tx2.update(documentVersions)
        .set({ isCurrent: false })
        .where(and(eq(documentVersions.documentId, doc.id), eq(documentVersions.isCurrent, true)));

      const [newVersion] = await tx2.insert(documentVersions).values({
        tenantId: auth.tenantId,
        documentId: doc.id,
        version: nextVersion,
        filename: safeName,
        mimeType: file.type || "application/octet-stream",
        filePath: finalPath,
        fileSize: file.size,
        sha256,
        extractedText: verification?.excerpt ?? null,
          ...textColumns(verification?.text, file.type || "application/octet-stream", safeName),
        uploadedBy: auth.userId,
        uploadSource,
        isCurrent: true,
      }).returning();
      return newVersion;
    });
  } catch (err: any) {
    fs.unlinkSync(finalPath);
    throw new Error(`Erro ao criar versão: ${err.message}`);
  }

  scheduleThumbnail(finalPath, doc.id);

  await tx.insert(auditLogs).values({
    tenantId: auth.tenantId, userId: auth.userId, action: "VERSION",
    resource: "documents", resourceId: doc.id,
    metadata: JSON.stringify({
      identifier,
      filename: safeName,
      version: version.version,
      kind: doc.kind,
      method: verification?.method ?? null,
    }), ip,
  });

  return {
    success: true,
    message: `Versão ${version.version} criada com sucesso.`,
    document: hydrateDocument(doc, version),
    version,
    verification,
  };
  });
}

/** Attachment: creates document kind=attachment + version 1. Identifier must already have a primary. */
export async function attachAttachment(
  tx: DB,
  auth: AuthPayload,
  opts: { identifier: string; file: File; label?: string; uploadSource?: "manual" | "scanner" | "sync" | "integration"; idempotencyKey?: string },
  ip: string = "unknown",
) {
  const { identifier, file, label, uploadSource = "manual", idempotencyKey } = opts;

  return await withIdempotency(tx, auth.tenantId, idempotencyKey, async () => {
    const idRow = await tx.query.identifiers.findFirst({
      where: and(eq(identifiers.identifier, identifier), eq(identifiers.tenantId, auth.tenantId)),
      with: { documents: true },
    });
    if (!idRow) throw new Error(`Identificador '${identifier}' não encontrado.`);
    if (idRow.status === "cancelled") throw new Error("Não é possível associar a um identificador cancelado.");
    if (!(await canWriteIdentifier(tx, auth, idRow as any))) {
      throw new Error("Sem permissão para adicionar anexos a este identificador.");
    }

    const primary = pickPrimaryDocument(idRow.documents);
    if (!primary) throw new Error("O identificador ainda não tem documento principal. Associe o documento principal primeiro.");

    const { finalPath, safeName, sha256 } = await writeUploadFile(file, identifier);
    // Os anexos não são verificados (o identificador vai no principal), mas o texto conta na pesquisa.
    const attachmentText = await extractDocumentText(finalPath, file.type || "application/octet-stream").then((r) => r.text, () => "");

    const [doc] = await tx.insert(documents).values({
      tenantId: auth.tenantId,
      identifierId: idRow.id,
      kind: "attachment",
      label: label?.trim() || null,
      uploadedBy: auth.userId,
    }).returning();

    const [version] = await tx.insert(documentVersions).values({
      tenantId: auth.tenantId,
      documentId: doc.id,
      version: 1,
      filename: safeName,
      mimeType: file.type || "application/octet-stream",
      filePath: finalPath,
      fileSize: file.size,
      sha256,
      extractedText: null,
      ...textColumns(attachmentText, file.type || "application/octet-stream", safeName),
      uploadedBy: auth.userId,
      uploadSource,
      isCurrent: true,
    }).returning();

    scheduleThumbnail(finalPath, doc.id);

    await tx.insert(auditLogs).values({
      tenantId: auth.tenantId, userId: auth.userId, action: "ATTACH_ATTACHMENT",
      resource: "documents", resourceId: doc.id,
      metadata: JSON.stringify({ identifier, filename: safeName, label: label ?? null }), ip,
    });

    const fullDoc = await tx.query.documents.findFirst({
      where: eq(documents.id, doc.id),
      with: { identifier: true },
    });

    return {
      success: true,
      message: "Anexo associado com sucesso.",
      document: hydrateDocument(fullDoc!, version),
    };
  });
}

export async function canAccessDocument(tx: DB, auth: AuthPayload, sectorId: string | null, visibility: string | null, docId: string | null, uploadedBy: string | null = null, roleNames?: string[]): Promise<{ allowed: boolean; restricted: boolean }> {
  const v = visibility ?? "public";

  if (v === "public") return { allowed: true, restricted: false };

  const roles = roleNames ?? await getFreshRoles(auth.userId, auth.tenantId, tx);
  // ORG_ADMIN tem poder total sobre os dados do seu tenant, incluindo documentos
  // sector_only de outros sectores. O tenant já foi imposto pela query do chamador.
  if (isTenantAdmin(roles)) return { allowed: true, restricted: false };

  // sector_only: o autor do upload mantém acesso de cortesia apenas quando o
  // documento pertence ao seu sector (ou não tem sector atribuído).
  if (uploadedBy && auth.userId === uploadedBy && (sectorId == null || sectorId === auth.sectorId)) {
    return { allowed: true, restricted: false };
  }

  if (sectorId != null && sectorId === auth.sectorId) {
    return { allowed: true, restricted: false };
  }

  if (docId) {
    const shareConditions = [
      eq(documentShares.documentId, docId),
      isNull(documentShares.revokedAt),
      eq(documentShares.status, "active"),
    ];

    const userShareConditions = auth.sectorId
      ? or(
          eq(documentShares.sharedWithUserId, auth.userId),
          eq(documentShares.sharedWithSectorId, auth.sectorId),
        )
      : eq(documentShares.sharedWithUserId, auth.userId);

    const share = await tx.query.documentShares.findFirst({
      where: and(...shareConditions, userShareConditions),
    });

    if (share) return { allowed: true, restricted: false };
  }

  return { allowed: false, restricted: true };
}

export async function getDocumentMeta(tx: DB, auth: AuthPayload, docId: string) {
  const doc = await tx.query.documents.findFirst({
    where: and(eq(documents.id, docId), eq(documents.tenantId, auth.tenantId)),
    with: {
      identifier: { with: { category: true } },
      versions: {
        orderBy: [desc(documentVersions.version)],
        with: { uploader: true },
      },
    },
  });
  if (!doc) return null;

  const { allowed, restricted } = await canAccessDocument(
    tx, auth, doc.identifier?.sectorId ?? null, doc.identifier?.visibility ?? null, doc.id, doc.uploadedBy,
  );
  if (!allowed && !restricted) return null;

  const current = doc.versions.find((v) => v.isCurrent) ?? doc.versions[0];
  const versions = doc.versions.map((v) => ({
    id: v.id,
    version: v.version,
    filename: v.filename,
    fileSize: v.fileSize,
    mimeType: v.mimeType,
    isCurrent: v.isCurrent,
    createdAt: v.createdAt,
    uploadedBy: v.uploader?.fullName || null,
    uploadSource: v.uploadSource,
  }));

  const siblings = await tx.query.documents.findMany({
    where: and(eq(documents.identifierId, doc.identifierId), eq(documents.tenantId, auth.tenantId)),
    with: {
      versions: {
        where: eq(documentVersions.isCurrent, true),
        // O texto completo pode ter 100 000 caracteres por documento: aqui não é preciso.
        columns: { contentText: false },
      },
    },
    orderBy: [desc(documents.createdAt)],
  });

  const attachments = siblings
    .filter((s) => s.kind === "attachment" && s.id !== doc.id)
    .map((s) => {
      const cur = s.versions[0];
      return {
        id: s.id,
        kind: s.kind,
        label: s.label,
        filename: cur?.filename ?? null,
        fileSize: cur?.fileSize ?? null,
        mimeType: cur?.mimeType ?? null,
        createdAt: s.createdAt,
      };
    });

  const primarySibling = siblings.find((s) => s.kind === "primary");

  return {
    ...hydrateDocument(doc, current, { versions, attachments, primaryDocumentId: primarySibling?.id ?? null }),
    restricted,
  };
}

export async function downloadDocument(
  tx: DB,
  auth: AuthPayload,
  docId: string,
  versionNumber?: number,
): Promise<{ filePath: string; fileName: string } | { error: "NOT_FOUND" | "ACCESS_REQUIRED" }> {
  const doc = await tx.query.documents.findFirst({
    where: and(eq(documents.id, docId), eq(documents.tenantId, auth.tenantId)),
    with: { identifier: true },
  });
  if (!doc) return { error: "NOT_FOUND" };

  const version = versionNumber != null
    ? await tx.query.documentVersions.findFirst({
        where: and(eq(documentVersions.documentId, docId), eq(documentVersions.version, versionNumber)),
      })
    : await getCurrentVersion(tx, docId);

  if (!version || !fs.existsSync(version.filePath)) return { error: "NOT_FOUND" };

  const { allowed, restricted } = await canAccessDocument(
    tx, auth, doc.identifier?.sectorId ?? null, doc.identifier?.visibility ?? null, doc.id, doc.uploadedBy,
  );
  if (!allowed && restricted) return { error: "ACCESS_REQUIRED" };
  if (!allowed) return { error: "NOT_FOUND" };

  const resolvedPath = path.resolve(version.filePath);
  if (!isPathInsideDir(resolvedPath, RESOLVED_UPLOAD_DIR)) {
    return { error: "NOT_FOUND" };
  }

  return { filePath: resolvedPath, fileName: version.filename };
}

export async function updateDocumentTags(
  tx: DB,
  auth: AuthPayload,
  docId: string,
  tags: string[],
) {
  const doc = await tx.query.documents.findFirst({
    where: and(eq(documents.id, docId), eq(documents.tenantId, auth.tenantId)),
    with: { identifier: true },
  });
  if (!doc) return { error: "NOT_FOUND" as const };

  if (!(await canWriteIdentifier(tx, auth, {
    sectorId: doc.identifier?.sectorId ?? null,
    createdBy: doc.identifier?.createdBy ?? doc.uploadedBy,
  } as any))) {
    return { error: "FORBIDDEN" as const };
  }

  const serialized = serializeDocumentTags(tags);
  await tx.update(documents).set({ tags: serialized }).where(eq(documents.id, docId));

  return { success: true as const, tags: parseDocumentTags(serialized) };
}

export interface DocumentListFilters {
  /** Texto livre: nome do ficheiro, identificador, categoria, etiquetas, descrição, quem carregou. */
  q?: string;
  categoryId?: string;
  status?: string;
  /** "mine" = carregados por mim; "shared" = partilhados comigo. */
  scope?: "all" | "mine" | "shared";
  tag?: string;
  /** Datas AAAA-MM-DD (inclusivas). */
  from?: string;
  to?: string;
  /** Grupo da categoria (ex.: "RH"). */
  group?: string;
  /** Colaborador/destinatário ("Emitido para"), sem distinguir acentos nem maiúsculas. NO_PERSON = sem nome. */
  issuedTo?: string;
  /** Validade (campos do documento): a expirar em 30 dias, expirados, válidos, sem validade. */
  validity?: ValidityFilter;
}

export const NO_PERSON = "__sem_colaborador__";

/** Sem acentos e em minúsculas: "Facturação" encontra "facturacao". */
export function normalizeSearch(s: string): string {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
}

/**
 * Regra dos filtros da lista de documentos, em memória. É a especificação: listDocumentsForApi
 * aplica a mesma regra no SQL, e documents-list-sql.integration.test.ts confirma que dão o mesmo.
 */
export function matchesDocumentFilters(d: {
  filename: string | null; label: string | null; tags: string[]; identifier: string | null;
  categoryId: string | null; categoryName: string | null; status: string; uploadedBy: string | null;
  uploaderName: string | null; createdAt: Date; sharedWithMe: boolean;
  issuedTo?: string | null; categoryGroup?: string | null;
  counterparty?: string | null; counterpartyNif?: string | null; validUntil?: string | null;
}, f: DocumentListFilters, userId: string,
  /** A palavra aparece no texto do documento (OCR ou extraído): ver findTextMatches. */
  inText: (word: string) => boolean = () => false): boolean {
  if (f.group && d.categoryGroup !== f.group) return false;
  if (f.validity && !matchesValidity(d.validUntil, f.validity, todayIn(new Date()))) return false;
  if (f.issuedTo) {
    const person = normalizeSearch(d.issuedTo ?? "");
    if (f.issuedTo === NO_PERSON ? person !== "" : person !== normalizeSearch(f.issuedTo)) return false;
  }
  if (f.categoryId && d.categoryId !== f.categoryId) return false;
  if (f.status && d.status !== f.status) return false;
  if (f.scope === "mine" && d.uploadedBy !== userId) return false;
  if (f.scope === "shared" && !d.sharedWithMe) return false;
  if (f.tag && !d.tags.some((t) => normalizeSearch(t) === normalizeSearch(f.tag!))) return false;
  const day = d.createdAt.toISOString().slice(0, 10);
  if (f.from && day < f.from) return false;
  if (f.to && day > f.to) return false;
  if (f.q) {
    const hay = normalizeSearch([d.filename, d.label, d.identifier, d.categoryName, d.uploaderName, d.issuedTo, d.counterparty, d.counterpartyNif, ...d.tags].filter(Boolean).join(" "));
    // Todas as palavras têm de aparecer (em qualquer ordem), nos dados ou no texto do documento.
    if (!normalizeSearch(f.q).split(/\s+/).filter(Boolean).every((w) => hay.includes(w) || inText(w))) return false;
  }
  return true;
}

/* ── Pesquisa sem acentos nem maiúsculas no SQL (o mesmo que normalizeSearch, para o português) ── */
const ACCENTS_FROM = "ÁÀÂÃÄÅÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇÑáàâãäåéèêëíìîïóòôõöúùûüçñ";
const ACCENTS_TO = "AAAAAAEEEEIIIIOOOOOUUUUCNaaaaaaeeeeiiiiooooouuuucn";
export const norm = (expr: SQL) => sql`lower(translate(coalesce(${expr}, ''), ${ACCENTS_FROM}, ${ACCENTS_TO}))`;
/** Texto procurado à letra num LIKE (escapa %, _ e \). */
export const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
const currentFilename = sql`(select v.filename from document_versions v where v.document_id = ${documents.id} and v.is_current limit 1)`;

export async function listDocumentsForApi(
  tx: DB,
  auth: AuthPayload,
  opts: { tenantId: string; identifierId?: string; page: number; limit: number; roleNames?: string[] } & DocumentListFilters,
) {
  const roles = opts.roleNames ?? await getFreshRoles(auth.userId, auth.tenantId, tx);
  const isAdmin = isTenantAdmin(roles);
  const sharedDocIds = isAdmin ? new Set<string>() : await getSharedDocIds(tx, auth);
  const shared = [...sharedDocIds];

  // Tudo no SQL: visibilidade, filtros, pesquisa, contagem e página. Antes carregavam-se todos
  // os documentos da organização (com identificador, categoria, autor e versão) para filtrar em memória.
  // A regra é a de matchesDocumentFilters (ver o teste de paridade).
  const base: SQL[] = [eq(documents.tenantId, opts.tenantId)];
  // Por omissão uma linha por identificador (o principal); com identifierId, todos os tipos.
  base.push(opts.identifierId ? eq(documents.identifierId, opts.identifierId) : eq(documents.kind, "primary"));
  if (!isAdmin) {
    // creator_only só entra aqui por quem o criado/carregou (createdBy/uploadedBy) ou por partilha:
    // a cláusula de sector fica de fora para não dar acesso a quem só tem o sector em comum.
    const visible: SQL[] = [eq(documents.uploadedBy, auth.userId), eq(identifiers.visibility, "public"), eq(identifiers.createdBy, auth.userId)];
    if (auth.sectorId) visible.push(and(ne(identifiers.visibility, "creator_only"), eq(identifiers.sectorId, auth.sectorId)));
    if (shared.length) visible.push(inArray(documents.id, shared));
    base.push(or(...visible)!);
  }
  const f: SQL[] = [];
  if (opts.group) f.push(eq(categories.group, opts.group));
  if (opts.validity) {
    const today = todayIn(new Date());
    const in30 = new Date(Date.parse(`${today}T00:00:00Z`) + 30 * 86_400_000).toISOString().slice(0, 10);
    const v = identifiers.validUntil;
    f.push(opts.validity === "none" ? isNull(v)
      : opts.validity === "expired" ? sql`${v} < ${today}`
      : opts.validity === "expiring" ? sql`${v} >= ${today} and ${v} <= ${in30}`
      : sql`${v} >= ${today}`);
  }
  if (opts.issuedTo) {
    f.push(opts.issuedTo === NO_PERSON
      ? sql`btrim(${norm(sql`${identifiers.issuedTo}`)}) = ''`
      : sql`btrim(${norm(sql`${identifiers.issuedTo}`)}) = ${normalizeSearch(opts.issuedTo)}`);
  }
  if (opts.categoryId) f.push(eq(identifiers.categoryId, opts.categoryId));
  if (opts.status) f.push(eq(identifiers.status, opts.status as any));
  if (opts.scope === "mine") f.push(eq(documents.uploadedBy, auth.userId));
  if (opts.scope === "shared") f.push(shared.length ? inArray(documents.id, shared) : sql`false`);
  if (opts.tag) {
    // As etiquetas guardam-se como JSON (["urgente","assinado"]): procura a etiqueta inteira entre aspas.
    f.push(sql`${norm(sql`${documents.tags}`)} like ${`%"${likeEscape(normalizeSearch(opts.tag))}"%`}`);
  }
  if (opts.from) f.push(sql`to_char(${documents.createdAt}, 'YYYY-MM-DD') >= ${opts.from}`);
  if (opts.to) f.push(sql`to_char(${documents.createdAt}, 'YYYY-MM-DD') <= ${opts.to}`);

  const words = opts.q ? searchWords(opts.q) : [];
  const textHits = words.length ? await findTextMatches(tx, words) : new Map<string, Set<string>>();
  if (opts.q) {
    // Todas as palavras têm de aparecer (em qualquer ordem), nos dados ou no texto do documento.
    const hay = norm(sql`concat_ws(' ', ${currentFilename}, ${documents.label}, ${identifiers.identifier}, ${categories.name},
      ${users.fullName}, ${identifiers.issuedTo}, ${identifiers.counterparty}, ${identifiers.counterpartyNif}, ${documents.tags})`);
    for (const w of normalizeSearch(opts.q).split(/\s+/).filter(Boolean)) {
      const inText = [...(textHits.get(w.replace(/[^a-z0-9]/g, "")) ?? [])];
      const inData = sql`${hay} like ${`%${likeEscape(w)}%`}`;
      f.push(inText.length ? or(inData, inArray(documents.id, inText))! : inData);
    }
  }

  const fromJoined = <T extends ReturnType<typeof tx.select>>(q: T) => (q as any)
    .from(documents)
    .innerJoin(identifiers, eq(identifiers.id, documents.identifierId))
    .leftJoin(categories, eq(categories.id, identifiers.categoryId))
    .leftJoin(users, eq(users.id, documents.uploadedBy));

  const where = and(...base, ...f);
  const [{ total }] = await fromJoined(tx.select({ total: count() })).where(where);
  const pageIds: { id: string }[] = await fromJoined(tx.select({ id: documents.id })).where(where)
    .orderBy(desc(documents.createdAt), desc(documents.id))
    .limit(opts.limit).offset((opts.page - 1) * opts.limit);
  // Categorias presentes (para o filtro), antes dos filtros de quem pesquisa.
  const catRows: { id: string; name: string; count: number }[] = await fromJoined(tx.select({ id: categories.id, name: categories.name, count: count() }))
    .where(and(...base, sql`${categories.id} is not null`)).groupBy(categories.id, categories.name);

  const ids = pageIds.map((r) => r.id);
  const loaded = ids.length ? await tx.query.documents.findMany({
    where: inArray(documents.id, ids),
    with: {
      identifier: { with: { category: true } },
      uploader: true,
      versions: {
        where: eq(documentVersions.isCurrent, true),
        // O texto completo pode ter 100 000 caracteres por documento: aqui não é preciso.
        columns: { contentText: false },
      },
    },
  }) : [];
  const byId = new Map(loaded.map((d) => [d.id, d]));
  const paginated = ids.map((id) => byId.get(id)!).filter(Boolean);
  const categoryCounts = new Map(catRows.map((c) => [c.id, { id: c.id, name: c.name, count: Number(c.count) }]));

  const baseUrl = process.env.API_BASE_URL || "http://localhost:3000";
  const safe = paginated.map((d) => {
    const current = d.versions[0];
    return {
      id: d.id,
      kind: d.kind,
      label: d.label,
      tags: parseDocumentTags(d.tags),
      filename: current?.filename ?? null,
      fileSize: current?.fileSize ?? null,
      mimeType: current?.mimeType ?? null,
      status: d.identifier?.status || "active",
      createdAt: d.createdAt,
      fileUrl: `${baseUrl}/documents/${d.id}/download`,
      thumbnailUrl: `${baseUrl}/documents/${d.id}/thumbnail`,
      identifier: d.identifier ? {
        id: d.identifier.id,
        identifier: d.identifier.identifier,
        categoryId: d.identifier.category?.id,
        categoryName: d.identifier.category?.name,
        visibility: d.identifier.visibility,
        sectorId: d.identifier.sectorId,
        issuedTo: d.identifier.issuedTo ?? null,
        categoryGroup: d.identifier.category?.group ?? null,
        counterparty: d.identifier.counterparty ?? null,
        counterpartyNif: d.identifier.counterpartyNif ?? null,
        amount: amountText(d.identifier.amount),
        currency: d.identifier.currency ?? null,
        validUntil: d.identifier.validUntil ?? null,
      } : null,
      uploadedBy: d.uploader?.fullName || null,
      uploadedById: d.uploadedBy ?? null,
      sharedWithMe: sharedDocIds.has(d.id),
      /** A pesquisa encontrou pelo menos uma palavra no texto do documento (não só no nome). */
      matchedInText: words.some((w) => textHits.get(w)?.has(d.id)),
      textSource: current?.textSource ?? null,
    };
  });

  return {
    data: safe,
    meta: {
      total: Number(total), page: opts.page, limit: opts.limit,
      categories: [...categoryCounts.values()].sort((a, b) => a.name.localeCompare(b.name, "pt")),
    },
  };
}

/* ───────────── Perfis de RH: documentos agrupados por colaborador ───────────── */

/** Documentos que todo o colaborador deve ter no processo (o perfil assinala os que faltam). */
export const HR_REQUIRED = ["CTR", "ADM"] as const;

export interface HrProfile {
  /** Nome como foi escrito (a variante mais recente); vazio = documentos sem colaborador. */
  name: string;
  key: string;
  total: number;
  byCategory: Record<string, number>;
  missing: string[];
  terminated: boolean;
  tags: string[];
  lastDocumentAt: string;
}

/** Regra pura: agrupa linhas da lista (já filtradas pela visibilidade) por colaborador. */
export function buildHrProfiles(rows: Array<{
  createdAt: Date | string; tags: string[];
  identifier: { categoryId?: string | null; issuedTo?: string | null } | null;
}>): HrProfile[] {
  const groups = new Map<string, HrProfile & { _latest: number }>();
  for (const r of rows) {
    const raw = (r.identifier?.issuedTo ?? "").trim().replace(/\s+/g, " ");
    const key = normalizeSearch(raw) || NO_PERSON;
    const at = new Date(r.createdAt).getTime();
    const g = groups.get(key) ?? { name: raw, key, total: 0, byCategory: {}, missing: [], terminated: false, tags: [], lastDocumentAt: "", _latest: 0 };
    g.total++;
    const cat = r.identifier?.categoryId ?? "?";
    g.byCategory[cat] = (g.byCategory[cat] ?? 0) + 1;
    for (const t of r.tags) if (!g.tags.includes(t)) g.tags.push(t);
    if (at >= g._latest) { g._latest = at; g.lastDocumentAt = new Date(at).toISOString(); if (raw) g.name = raw; }
    groups.set(key, g);
  }
  return [...groups.values()].map(({ _latest, ...g }) => ({
    ...g,
    terminated: (g.byCategory.TER ?? 0) > 0,
    missing: g.key === NO_PERSON ? [] : HR_REQUIRED.filter((c) => !g.byCategory[c]),
  })).sort((a, b) => (a.key === NO_PERSON ? 1 : b.key === NO_PERSON ? -1 : a.name.localeCompare(b.name, "pt")));
}
