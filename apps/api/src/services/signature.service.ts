/**
 * Assinatura electrónica simples/avançada dentro da organização (0053).
 *
 * Um pedido aponta para uma versão do documento. O SHA-256 dessa versão fica no pedido, por isso
 * um ficheiro trocado depois não passa a assinatura. Cada assinante assina na sua vez, com o nome
 * escrito, consentimento, IP, navegador e hora; de cada assinatura sai um hash SHA-256 do registo
 * canónico. No fim, o pedido recebe um hash de conclusão e o certificado PDF lista todos.
 *
 * Base legal: Decreto Legislativo Presidencial 14/26 e Lei 23/11, artigo 28. É assinatura
 * simples/avançada (não qualificada: ainda não há prestador ICP-AO comercial).
 */
import { createHash } from "node:crypto";
import { and, asc, eq, inArray, lt } from "drizzle-orm";
import type { DB } from "../db";
import { workerDb } from "../db";
import { withTenant } from "../db/withTenant";
import {
  auditLogs, documents, documentVersions, organizations, sectors, signatureRequests, signatureSigners, users,
} from "../db/schema";
import { emitWebhook } from "./webhook.service";
import type { AuthPayload } from "../middleware/auth";
import { getFreshRoles } from "../middleware/auth";
import { canAccessDocument } from "./attachment.service";
import { isTenantAdmin } from "./access-decision.service";
import { notify } from "./notification.service";
import { onSignatureCompleted, onSignatureDeclined, onSignatureRequested } from "./email/tenant-email.service";
import { textPdf } from "../lib/simple-pdf";

export const MAX_SIGNERS = 10;
export const MAX_DAYS = 90;

export type SignatureError = { httpStatus: number; error: { code: string; message: string } };
type Result<T> = T | SignatureError;
const fail = (httpStatus: number, code: string, message: string): SignatureError => ({ httpStatus, error: { code, message } });

export function consentText(title: string): string {
  return `Declaro que li o documento "${title}" e que a minha assinatura electrónica neste pedido `
    + "tem o valor de assinatura simples/avançada, nos termos do Decreto Legislativo Presidencial 14/26 e da Lei 23/11.";
}

export function signatureExpired(expiresAt: Date, now = new Date()): boolean {
  return expiresAt.getTime() <= now.getTime();
}

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

export interface SignerRecordInput {
  requestId: string;
  documentId: string;
  documentSha256: string | null;
  signerId: string;
  name: string;
  email: string;
  orderIndex: number;
  signedAt: string;
  ip: string;
  agent: string;
  kind: "typed" | "drawn";
  signatureData: string;
  consentText: string;
}

/** Registo canónico de uma assinatura, em JSON com chaves ordenadas e versão fixa. */
export function signerRecordHash(input: SignerRecordInput): string {
  return sha256(JSON.stringify({
    v: 1,
    requestId: input.requestId,
    documentId: input.documentId,
    documentSha256: input.documentSha256,
    signerId: input.signerId,
    name: input.name,
    email: input.email,
    orderIndex: input.orderIndex,
    signedAt: input.signedAt,
    ip: input.ip,
    agent: input.agent,
    kind: input.kind,
    signatureHash: sha256(input.signatureData),
    consentText: input.consentText,
  }));
}

export function completionRecordHash(input: {
  requestId: string;
  documentId: string;
  documentSha256: string | null;
  completedAt: string;
  signers: Array<{ signerId: string; orderIndex: number; recordHash: string }>;
}): string {
  return sha256(JSON.stringify({
    v: 1,
    requestId: input.requestId,
    documentId: input.documentId,
    documentSha256: input.documentSha256,
    completedAt: input.completedAt,
    signers: [...input.signers]
      .sort((a, b) => a.orderIndex - b.orderIndex)
      .map((s) => ({ signerId: s.signerId, orderIndex: s.orderIndex, recordHash: s.recordHash })),
  }));
}

/** Quem pode pedir a assinatura: quem carregou, o supervisor do sector ou um administrador. */
async function canManageSignature(tx: DB, auth: AuthPayload, doc: { uploadedBy: string | null; identifier: { sectorId: string | null } | null }): Promise<boolean> {
  if (doc.uploadedBy === auth.userId) return true;
  const roles = await getFreshRoles(auth.userId, auth.tenantId, tx);
  if (isTenantAdmin(roles)) return true;
  const sectorId = doc.identifier?.sectorId ?? null;
  if (!sectorId) return false;
  const sector = await tx.query.sectors.findFirst({ where: eq(sectors.id, sectorId) });
  return sector?.supervisorId === auth.userId;
}

async function loadDocument(tx: DB, tenantId: string, documentId: string) {
  return tx.query.documents.findFirst({
    where: and(eq(documents.id, documentId), eq(documents.tenantId, tenantId)),
    with: {
      identifier: true,
      versions: { where: eq(documentVersions.isCurrent, true) },
    },
  });
}

export async function createSignatureRequest(
  tx: DB, auth: AuthPayload, tenantId: string, documentId: string,
  body: { title: string; message?: string; signerUserIds: string[]; expiresInDays?: number },
  clientIp: string | null,
): Promise<Result<typeof signatureRequests.$inferSelect & { signers: Array<typeof signatureSigners.$inferSelect> }>> {
  const doc = await loadDocument(tx, tenantId, documentId);
  if (!doc) return fail(404, "NOT_FOUND", "Documento não encontrado.");
  const access = await canAccessDocument(
    tx, auth, doc.identifier?.sectorId ?? null, doc.identifier?.visibility ?? null, doc.id, doc.uploadedBy,
  );
  if (!access.allowed) return fail(403, "FORBIDDEN", "Sem acesso a este documento.");
  if (!(await canManageSignature(tx, auth, doc as any))) {
    return fail(403, "FORBIDDEN", "Só quem carregou o documento, o supervisor do sector ou um administrador podem pedir assinaturas.");
  }

  const signerIds = [...new Set(body.signerUserIds)].filter(Boolean);
  if (signerIds.length === 0) return fail(400, "NO_SIGNERS", "Escolha pelo menos um assinante.");
  if (signerIds.length > MAX_SIGNERS) return fail(400, "TOO_MANY_SIGNERS", `No máximo ${MAX_SIGNERS} assinantes por pedido.`);

  const rows = await tx.select({ id: users.id, fullName: users.fullName, email: users.email, sectorId: users.sectorId })
    .from(users).where(and(eq(users.tenantId, tenantId), inArray(users.id, signerIds)));
  if (rows.length !== signerIds.length) return fail(400, "UNKNOWN_SIGNER", "Um dos assinantes não pertence à organização.");

  const current = doc.versions?.find((v) => v.isCurrent);
  const days = Math.min(Math.max(body.expiresInDays ?? 14, 1), MAX_DAYS);
  const title = body.title.trim().slice(0, 200);
  if (!title) return fail(400, "TITLE_REQUIRED", "Dê um nome ao pedido de assinatura.");

  const [request] = await tx.insert(signatureRequests).values({
    tenantId, documentId: doc.id, versionId: current?.id ?? null, createdBy: auth.userId,
    title, message: body.message?.trim().slice(0, 1000) || null,
    expiresAt: new Date(Date.now() + days * 86_400_000),
    documentSha256: current?.sha256 ?? null,
  }).returning();

  const consent = consentText(title);
  const signers = await tx.insert(signatureSigners).values(signerIds.map((id, index) => {
    const user = rows.find((r) => r.id === id)!;
    return {
      tenantId, requestId: request.id, userId: id, name: user.fullName, email: user.email,
      orderIndex: index, consentText: consent,
    };
  })).returning();

  await tx.insert(auditLogs).values({
    tenantId, userId: auth.userId, action: "SIGNATURE_REQUESTED", resource: "signature_requests", resourceId: request.id,
    metadata: JSON.stringify({ documentId: doc.id, signers: signers.map((s) => s.userId), title }), ip: clientIp ?? "",
  });

  for (const signer of signers) {
    await notify(tx, {
      tenantId, userId: signer.userId, type: "signature_requested",
      payload: { requestId: request.id, documentId: doc.id, identifier: doc.identifier?.identifier ?? null, title },
    });
  }

  // A assinatura é em sequência: só o primeiro assinante recebe o e-mail agora.
  const first = signers.find((s) => s.orderIndex === 0);
  if (first) await onSignatureRequested(tx, { tenantId, requestId: request.id, signerUserId: first.userId });

  return { ...request, signers };
}

export async function listDocumentSignatures(tx: DB, auth: AuthPayload, tenantId: string, documentId: string) {
  const doc = await loadDocument(tx, tenantId, documentId);
  if (!doc) return { httpStatus: 404, error: { code: "NOT_FOUND", message: "Documento não encontrado." } } as SignatureError;
  const access = await canAccessDocument(
    tx, auth, doc.identifier?.sectorId ?? null, doc.identifier?.visibility ?? null, doc.id, doc.uploadedBy,
  );
  if (!access.allowed) return fail(403, "FORBIDDEN", "Sem acesso a este documento.");

  const requests = await tx.query.signatureRequests.findMany({
    where: and(eq(signatureRequests.documentId, documentId), eq(signatureRequests.tenantId, tenantId)),
    with: { signers: { orderBy: (s: any) => [asc(s.orderIndex)] }, creator: true },
    orderBy: (r: any) => [r.createdAt],
  });
  return requests.map((r: any) => ({
    ...r,
    creator: r.creator ? { id: r.creator.id, fullName: r.creator.fullName } : null,
    mine: r.signers.find((s: any) => s.userId === auth.userId) ?? null,
    canCancel: r.status === "pending" && (r.createdBy === auth.userId || isTenantAdmin(auth.roles)),
  }));
}

export async function getSignature(tx: DB, auth: AuthPayload, tenantId: string, id: string) {
  const request = await tx.query.signatureRequests.findFirst({
    where: and(eq(signatureRequests.id, id), eq(signatureRequests.tenantId, tenantId)),
    with: {
      signers: { orderBy: (s: any) => [asc(s.orderIndex)] },
      document: { with: { identifier: true } },
      creator: true,
    },
  });
  if (!request) return fail(404, "NOT_FOUND", "Pedido de assinatura não encontrado.");
  const access = await canAccessDocument(
    tx, auth, request.document?.identifier?.sectorId ?? null, request.document?.identifier?.visibility ?? null,
    request.documentId, request.document?.uploadedBy ?? null,
  );
  if (!access.allowed) return fail(403, "FORBIDDEN", "Sem acesso a este documento.");
  return request;
}

export async function signSignature(
  tx: DB, auth: AuthPayload, tenantId: string, requestId: string,
  body: { kind: "typed" | "drawn"; signatureData: string; consent: boolean },
  clientIp: string | null, userAgent: string | null, now = new Date(),
): Promise<Result<{ requestId: string; recordHash: string; completed: boolean }>> {
  const request = await tx.query.signatureRequests.findFirst({
    where: and(eq(signatureRequests.id, requestId), eq(signatureRequests.tenantId, tenantId)),
    with: { signers: { orderBy: (s: any) => [asc(s.orderIndex)] }, document: { with: { identifier: true } } },
  });
  if (!request) return fail(404, "NOT_FOUND", "Pedido de assinatura não encontrado.");
  if (request.status !== "pending") return fail(400, "NOT_PENDING", "Este pedido já não está aberto.");
  if (signatureExpired(request.expiresAt, now)) return fail(400, "EXPIRED", "O prazo deste pedido já passou.");

  const access = await canAccessDocument(
    tx, auth, request.document?.identifier?.sectorId ?? null, request.document?.identifier?.visibility ?? null,
    request.documentId, request.document?.uploadedBy ?? null,
  );
  if (!access.allowed) return fail(403, "FORBIDDEN", "Sem acesso a este documento.");

  const mine = request.signers.find((s) => s.userId === auth.userId);
  if (!mine) return fail(403, "NOT_SIGNER", "Não faz parte dos assinantes deste pedido.");
  if (mine.status !== "pending") return fail(400, "ALREADY_DECIDED", "Já respondeu a este pedido.");

  // Assinatura em sequência: quem vem antes tem de assinar primeiro.
  const previous = request.signers.filter((s) => s.orderIndex < mine.orderIndex);
  if (previous.some((s) => s.status !== "signed")) {
    return fail(409, "OUT_OF_ORDER", "Falta a assinatura de quem vem antes neste pedido.");
  }

  const data = body.signatureData?.trim() ?? "";
  if (body.kind === "typed") {
    const typed = data.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ");
    const expected = mine.name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ");
    if (!typed || typed !== expected) return fail(400, "NAME_MISMATCH", "Escreva o seu nome completo, igual ao do perfil.");
  } else {
    if (!/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(data) || data.length > 200_000) {
      return fail(400, "BAD_SIGNATURE_IMAGE", "O desenho da assinatura não é válido.");
    }
  }
  if (body.consent !== true) return fail(400, "CONSENT_REQUIRED", "Confirme que leu o documento e o texto de consentimento.");

  const signedAt = now.toISOString();
  const recordHash = signerRecordHash({
    requestId: request.id, documentId: request.documentId, documentSha256: request.documentSha256,
    signerId: mine.userId, name: mine.name, email: mine.email, orderIndex: mine.orderIndex,
    signedAt, ip: clientIp ?? "", agent: (userAgent ?? "").slice(0, 500),
    kind: body.kind, signatureData: data, consentText: mine.consentText,
  });

  await tx.update(signatureSigners).set({
    status: "signed", signedAt: now, signerIp: clientIp, signerAgent: (userAgent ?? "").slice(0, 500),
    signatureKind: body.kind, signatureData: data, recordHash,
  }).where(and(eq(signatureSigners.id, mine.id), eq(signatureSigners.tenantId, tenantId)));

  await tx.insert(auditLogs).values({
    tenantId, userId: auth.userId, action: "SIGNATURE_SIGNED", resource: "signature_requests", resourceId: request.id,
    metadata: JSON.stringify({ signerId: mine.userId, kind: body.kind, recordHash }), ip: clientIp ?? "",
  });

  const allSigned = request.signers.every((s) => (s.id === mine.id ? true : s.status === "signed"));
  if (!allSigned) {
    await tx.update(signatureRequests).set({ updatedAt: now }).where(eq(signatureRequests.id, request.id));
    // A vez passa ao assinante seguinte: é ele que recebe o e-mail agora.
    const next = request.signers
      .filter((s) => s.id !== mine.id && s.status === "pending")
      .sort((a, b) => a.orderIndex - b.orderIndex)[0];
    if (next) await onSignatureRequested(tx, { tenantId, requestId: request.id, signerUserId: next.userId });
    return { requestId: request.id, recordHash, completed: false };
  }

  const completedAt = now.toISOString();
  const completionHash = completionRecordHash({
    requestId: request.id, documentId: request.documentId, documentSha256: request.documentSha256, completedAt,
    signers: request.signers.map((s) => ({
      signerId: s.userId, orderIndex: s.orderIndex, recordHash: s.id === mine.id ? recordHash : (s.recordHash ?? ""),
    })),
  });
  await tx.update(signatureRequests).set({
    status: "completed", completedAt: now, completionHash, updatedAt: now,
  }).where(eq(signatureRequests.id, request.id));

  await tx.insert(auditLogs).values({
    tenantId, userId: auth.userId, action: "SIGNATURE_COMPLETED", resource: "signature_requests", resourceId: request.id,
    metadata: JSON.stringify({ completionHash, documentSha256: request.documentSha256 }), ip: clientIp ?? "",
  });
  await emitWebhook(tx, tenantId, "signature.completed", {
    requestId: request.id, documentId: request.documentId, title: request.title, completionHash,
  });
  await notify(tx, {
    tenantId, userId: request.createdBy, type: "signature_completed",
    payload: { requestId: request.id, documentId: request.documentId, title: request.title },
  });
  await onSignatureCompleted(tx, { tenantId, requestId: request.id });
  return { requestId: request.id, recordHash, completed: true };
}

export async function declineSignature(
  tx: DB, auth: AuthPayload, tenantId: string, requestId: string, reason: string | undefined,
  clientIp: string | null, now = new Date(),
): Promise<Result<{ requestId: string; status: "declined" }>> {
  const request = await tx.query.signatureRequests.findFirst({
    where: and(eq(signatureRequests.id, requestId), eq(signatureRequests.tenantId, tenantId)),
    with: { signers: true },
  });
  if (!request) return fail(404, "NOT_FOUND", "Pedido de assinatura não encontrado.");
  if (request.status !== "pending") return fail(400, "NOT_PENDING", "Este pedido já não está aberto.");
  const mine = request.signers.find((s) => s.userId === auth.userId);
  if (!mine) return fail(403, "NOT_SIGNER", "Não faz parte dos assinantes deste pedido.");
  if (mine.status !== "pending") return fail(400, "ALREADY_DECIDED", "Já respondeu a este pedido.");

  await tx.update(signatureSigners).set({
    status: "declined", declinedAt: now, declineReason: reason?.trim().slice(0, 500) || null, signerIp: clientIp,
  }).where(and(eq(signatureSigners.id, mine.id), eq(signatureSigners.tenantId, tenantId)));
  await tx.update(signatureRequests).set({ status: "declined", updatedAt: now }).where(eq(signatureRequests.id, request.id));
  await tx.insert(auditLogs).values({
    tenantId, userId: auth.userId, action: "SIGNATURE_DECLINED", resource: "signature_requests", resourceId: request.id,
    metadata: JSON.stringify({ signerId: mine.userId, reason: reason ?? null }), ip: clientIp ?? "",
  });
  await notify(tx, {
    tenantId, userId: request.createdBy, type: "signature_declined",
    payload: { requestId: request.id, documentId: request.documentId, title: request.title, by: mine.name },
  });
  await onSignatureDeclined(tx, { tenantId, requestId: request.id, signerUserId: mine.userId, reason });
  return { requestId: request.id, status: "declined" };
}

export async function cancelSignatureRequest(
  tx: DB, auth: AuthPayload, tenantId: string, requestId: string, clientIp: string | null, now = new Date(),
): Promise<Result<typeof signatureRequests.$inferSelect>> {
  const request = await tx.query.signatureRequests.findFirst({
    where: and(eq(signatureRequests.id, requestId), eq(signatureRequests.tenantId, tenantId)),
    with: { signers: true },
  });
  if (!request) return fail(404, "NOT_FOUND", "Pedido de assinatura não encontrado.");
  if (request.status !== "pending") return fail(400, "NOT_PENDING", "Este pedido já não está aberto.");
  const roles = await getFreshRoles(auth.userId, auth.tenantId, tx);
  if (request.createdBy !== auth.userId && !isTenantAdmin(roles)) {
    return fail(403, "FORBIDDEN", "Só quem criou o pedido ou um administrador o podem cancelar.");
  }
  const [updated] = await tx.update(signatureRequests)
    .set({ status: "cancelled", updatedAt: now })
    .where(and(eq(signatureRequests.id, requestId), eq(signatureRequests.tenantId, tenantId))).returning();
  await tx.insert(auditLogs).values({
    tenantId, userId: auth.userId, action: "SIGNATURE_CANCELLED", resource: "signature_requests", resourceId: requestId,
    metadata: JSON.stringify({ signed: request.signers.filter((s) => s.status === "signed").length }), ip: clientIp ?? "",
  });
  return updated;
}

/** Pedidos por assinar deste utilizador (para o desktop mostrar o que falta). */
export async function pendingSignatureRequests(tx: DB, auth: AuthPayload, tenantId: string) {
  const rows = await tx.query.signatureSigners.findMany({
    where: and(eq(signatureSigners.tenantId, tenantId), eq(signatureSigners.userId, auth.userId), eq(signatureSigners.status, "pending")),
    with: {
      request: {
        with: { document: { with: { identifier: true } }, signers: { orderBy: (s: any) => [asc(s.orderIndex)] } },
      },
    },
    orderBy: (s: any) => [asc(s.orderIndex)],
  });
  return rows
    .filter((r: any) => r.request?.status === "pending" && !signatureExpired(r.request.expiresAt))
    .map((r: any) => ({
      requestId: r.requestId,
      signerId: r.id,
      title: r.request.title,
      documentId: r.request.documentId,
      identifier: r.request.document?.identifier?.identifier ?? null,
      expiresAt: r.request.expiresAt,
      signerName: r.name,
      signers: r.request.signers.map((s: any) => ({ name: s.name, status: s.status, orderIndex: s.orderIndex })),
      readyToSign: r.request.signers.filter((s: any) => s.orderIndex < r.orderIndex).every((s: any) => s.status === "signed"),
    }));
}

/** Certificado de conclusão em PDF (só depois de todas as assinaturas). */
export async function signatureCertificate(tx: DB, auth: AuthPayload, tenantId: string, id: string): Promise<Result<{ pdf: Uint8Array; filename: string }>> {
  const request = await tx.query.signatureRequests.findFirst({
    where: and(eq(signatureRequests.id, id), eq(signatureRequests.tenantId, tenantId)),
    with: {
      signers: { orderBy: (s: any) => [asc(s.orderIndex)] },
      document: { with: { identifier: true } },
      creator: true,
    },
  });
  if (!request) return fail(404, "NOT_FOUND", "Pedido de assinatura não encontrado.");
  const access = await canAccessDocument(
    tx, auth, request.document?.identifier?.sectorId ?? null, request.document?.identifier?.visibility ?? null,
    request.documentId, request.document?.uploadedBy ?? null,
  );
  if (!access.allowed) return fail(403, "FORBIDDEN", "Sem acesso a este documento.");
  if (request.status !== "completed") return fail(400, "NOT_COMPLETED", "O certificado só existe depois de todas as assinaturas.");

  const [org] = await tx.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, tenantId));
  const lines: string[] = [
    `Organização: ${org?.name ?? "-"}`,
    `Pedido: ${request.title}`,
    `Documento: ${request.document?.identifier?.identifier ?? request.documentId}`,
    `SHA-256 do documento: ${request.documentSha256 ?? "não disponível"}`,
    `Criado por: ${request.creator?.fullName ?? "-"} em ${request.createdAt.toISOString()}`,
    `Concluído em: ${request.completedAt?.toISOString() ?? "-"}`,
    `Hash de conclusão: ${request.completionHash ?? "-"}`,
    "",
    "Assinaturas (por ordem):",
  ];
  for (const s of request.signers) {
    lines.push(
      `${s.orderIndex + 1}. ${s.name} <${s.email}>`,
      `   Assinou em: ${s.signedAt?.toISOString() ?? "-"}`,
      `   Meio: ${s.signatureKind === "drawn" ? "desenho" : "nome escrito"}`,
      `   IP: ${s.signerIp ?? "-"}`,
      `   Navegador: ${s.signerAgent ?? "-"}`,
      `   Hash do registo: ${s.recordHash ?? "-"}`,
      "",
    );
  }
  lines.push(
    "Este certificado prova que as pessoas acima assinaram esta versão do documento.",
    "O documento não é alterado: para confirmar, compare o SHA-256 com o ficheiro que tem.",
    "Assinatura simples/avançada nos termos do Decreto Legislativo Presidencial 14/26 e da Lei 23/11.",
  );

  const pdf = textPdf({ title: "Certificado de assinatura electrónica", subtitle: `DocID · ${new Date().toISOString()}`, lines });
  return { pdf, filename: `certificado-assinatura-${request.id.slice(0, 8)}.pdf` };
}

/** Marca como expirados os pedidos cujo prazo passou (job diário). */
export async function expireSignatureRequests(now: Date, onlyOrg?: string): Promise<number> {
  const orgRows = onlyOrg
    ? [{ id: onlyOrg }]
    : await workerDb.selectDistinct({ id: signatureRequests.tenantId }).from(signatureRequests)
        .where(and(eq(signatureRequests.status, "pending"), lt(signatureRequests.expiresAt, now)));
  let total = 0;
  for (const org of orgRows) {
    try {
      total += await withTenant(org.id, async (tx) => {
        const rows = await tx.update(signatureRequests)
          .set({ status: "expired", updatedAt: now })
          .where(and(
            eq(signatureRequests.tenantId, org.id),
            eq(signatureRequests.status, "pending"),
            lt(signatureRequests.expiresAt, now),
          ))
          .returning({ id: signatureRequests.id });
        return rows.length;
      });
    } catch {
      // Uma organização com erro não impede as outras.
    }
  }
  return total;
}
