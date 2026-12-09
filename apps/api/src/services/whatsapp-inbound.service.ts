/**
 * Documentos recebidos por WhatsApp (0056).
 *
 * A Meta entrega no webhook a mensagem do tipo "document" (media_id). Aqui resolve-se o remetente
 * pelo número verificado, descarrega-se o ficheiro da Graph API, arquiva-se como documento novo na
 * categoria configurada pela organização e registra-se o resultado.
 */
import { and, desc, eq, isNotNull, isNull } from "drizzle-orm";
import type { DB } from "../db";
import { lookupDb } from "../db";
import { withTenant } from "../db/withTenant";
import { auditLogs, identifiers, organizations, users, whatsappInboundDocuments } from "../db/schema";
import type { AuthPayload } from "../middleware/auth";
import { getFreshRoles } from "../middleware/auth";
import { isTenantAdmin } from "./access-decision.service";
import { attachDocument } from "./attachment.service";
import { generateIdentifier } from "./identifier.service";
import { normalizePhone, whatsappConfig } from "./whatsapp.service";

export interface InboundDocument {
  waMessageId: string;
  fromPhone: string;
  mediaId: string;
  mimeType: string | null;
  filename: string | null;
  caption: string | null;
}

/** Tira do payload da Meta as mensagens do tipo documento. */
export function extractInboundDocuments(payload: any): InboundDocument[] {
  const out: InboundDocument[] = [];
  for (const entry of payload?.entry ?? []) {
    for (const change of entry?.changes ?? []) {
      for (const m of change?.value?.messages ?? []) {
        if (m?.type !== "document" || typeof m?.document?.id !== "string" || typeof m?.id !== "string") continue;
        const phone = typeof m?.from === "string" ? normalizePhone(`+${m.from}`) : null;
        if (!phone) continue;
        out.push({
          waMessageId: m.id,
          fromPhone: phone,
          mediaId: m.document.id,
          mimeType: m.document.mime_type ?? null,
          filename: typeof m.document.filename === "string" ? m.document.filename.slice(0, 200) : null,
          caption: typeof m.document.caption === "string" ? m.document.caption.slice(0, 500) : null,
        });
      }
    }
  }
  return out;
}

/** Remetente: só números verificados, sem opt-out. */
export async function findSenderByPhone(phone: string) {
  const [row] = await lookupDb.select({
    userId: users.id, tenantId: users.tenantId, sectorId: users.sectorId,
  }).from(users).where(and(
    eq(users.whatsappPhone, phone), isNotNull(users.whatsappVerifiedAt), isNull(users.whatsappOptOutAt),
  )).limit(1);
  return row ?? null;
}

const GRAPH = "https://graph.facebook.com/v20.0";

/** Descarrega o ficheiro: primeiro o URL temporário, depois os bytes. */
async function downloadMedia(mediaId: string): Promise<{ bytes: Buffer; mimeType: string | null }> {
  const c = whatsappConfig();
  if (!c.token) throw new Error("WhatsApp sem token configurado.");
  const metaRes = await fetch(`${GRAPH}/${mediaId}`, { headers: { authorization: `Bearer ${c.token}` } });
  if (!metaRes.ok) throw new Error(`Graph API recusou o ficheiro (${metaRes.status}).`);
  const meta = await metaRes.json() as { url?: string; mime_type?: string };
  if (!meta.url) throw new Error("Graph API sem URL do ficheiro.");
  const fileRes = await fetch(meta.url, { headers: { authorization: `Bearer ${c.token}` } });
  if (!fileRes.ok) throw new Error(`Ficheiro indisponível (${fileRes.status}).`);
  return { bytes: Buffer.from(await fileRes.arrayBuffer()), mimeType: meta.mime_type ?? null };
}

export async function setInboundCategory(
  tx: DB, auth: AuthPayload, tenantId: string, categoryId: string | null, clientIp: string | null,
) {
  const roles = await getFreshRoles(auth.userId, auth.tenantId, tx);
  if (!isTenantAdmin(roles)) return { error: { code: "FORBIDDEN", message: "Só um administrador muda a categoria." }, httpStatus: 403 } as const;
  await tx.update(organizations).set({ whatsappInboundCategoryId: categoryId }).where(eq(organizations.id, tenantId));
  await tx.insert(auditLogs).values({
    tenantId, userId: auth.userId, action: "WHATSAPP_INBOUND_SETTINGS", resource: "organizations", resourceId: tenantId,
    metadata: JSON.stringify({ categoryId }), ip: clientIp ?? "",
  });
  return { categoryId };
}

export async function listInboundDocuments(tx: DB, tenantId: string) {
  return tx.select().from(whatsappInboundDocuments).where(eq(whatsappInboundDocuments.tenantId, tenantId))
    .orderBy(desc(whatsappInboundDocuments.createdAt)).limit(100);
}

/**
 * Arquiva um documento recebido. Corre fora de qualquer tenant: resolve o remetente primeiro e só
 * depois abre a transacção da organização dele.
 */
export async function captureInboundDocument(
  item: InboundDocument, download: (mediaId: string) => Promise<{ bytes: Buffer; mimeType: string | null }> = downloadMedia,
): Promise<{ status: "archived" | "ignored" | "error"; identifier?: string; error?: string }> {
  const sender = await findSenderByPhone(item.fromPhone);
  if (!sender) return { status: "ignored", error: "número não verificado" };

  const prepared = await withTenant(sender.tenantId, async (tx) => {
    const [org] = await tx.select({ categoryId: organizations.whatsappInboundCategoryId }).from(organizations)
      .where(eq(organizations.id, sender.tenantId));
    const inserted = await tx.insert(whatsappInboundDocuments).values({
      tenantId: sender.tenantId, userId: sender.userId, waMessageId: item.waMessageId, fromPhone: item.fromPhone,
      mediaId: item.mediaId, mimeType: item.mimeType, filename: item.filename, caption: item.caption,
      status: "archived",
    }).onConflictDoNothing().returning({ id: whatsappInboundDocuments.id });
    if (inserted.length === 0) return { duplicate: true as const };
    return { duplicate: false as const, rowId: inserted[0].id, categoryId: org?.categoryId ?? null };
  });
  if (prepared.duplicate) return { status: "ignored", error: "mensagem repetida" };

  const finish = (patch: Partial<typeof whatsappInboundDocuments.$inferInsert>) =>
    withTenant(sender.tenantId, (tx) => tx.update(whatsappInboundDocuments).set(patch)
      .where(eq(whatsappInboundDocuments.id, prepared.rowId!)));

  if (!prepared.categoryId) {
    await finish({ status: "ignored", error: "categoria por configurar" });
    return { status: "ignored", error: "categoria por configurar" };
  }

  try {
    const { bytes, mimeType } = await download(item.mediaId);
    const result = await withTenant(sender.tenantId, async (tx) => {
      const auth: AuthPayload = {
        userId: sender.userId, tenantId: sender.tenantId, sectorId: sender.sectorId,
        roles: await getFreshRoles(sender.userId, sender.tenantId, tx),
      };
      const generated: any = await generateIdentifier(tx, auth, {
        categoryId: prepared.categoryId!, origin: "digital", visibility: "sector_only",
        description: item.caption ?? item.filename ?? "Documento recebido por WhatsApp",
      });
      await tx.update(identifiers).set({
        externalSystem: "whatsapp", externalRef: item.waMessageId,
      }).where(eq(identifiers.id, generated.id));
      const file = new File([new Uint8Array(bytes)], item.filename || `${item.mediaId}.bin`, { type: mimeType || item.mimeType || "application/octet-stream" });
      const attached = await attachDocument(tx, auth, { identifier: generated.identifier, file, uploadSource: "integration" });
      await tx.update(whatsappInboundDocuments).set({
        status: (attached as any).success ? "archived" : "error",
        identifierId: generated.id, identifier: generated.identifier,
        error: (attached as any).success ? null : String((attached as any).message ?? "falha ao anexar").slice(0, 1000),
      }).where(eq(whatsappInboundDocuments.id, prepared.rowId!));
      await tx.insert(auditLogs).values({
        tenantId: sender.tenantId, userId: sender.userId, action: "WHATSAPP_INBOUND_ARCHIVED",
        resource: "identifiers", resourceId: generated.id,
        metadata: JSON.stringify({ mediaId: item.mediaId, filename: item.filename }), ip: "",
      });
      return { identifier: generated.identifier as string, ok: Boolean((attached as any).success) };
    });
    if (!result.ok) return { status: "error", error: "falha ao anexar" };
    return { status: "archived", identifier: result.identifier };
  } catch (err) {
    const message = err instanceof Error ? err.message : "erro ao descarregar";
    await finish({ status: "error", error: message.slice(0, 1000) }).catch(() => {});
    return { status: "error", error: message };
  }
}

/** Chamado pelo webhook: trata todos os documentos do payload (nunca lança). */
export async function handleInboundDocuments(payload: any): Promise<number> {
  let n = 0;
  for (const item of extractInboundDocuments(payload)) {
    try {
      const r = await captureInboundDocument(item);
      if (r.status === "archived") n++;
    } catch {
      // Um documento com erro não impede os outros.
    }
  }
  return n;
}

