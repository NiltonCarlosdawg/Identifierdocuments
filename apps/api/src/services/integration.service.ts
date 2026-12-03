import { and, eq } from "drizzle-orm";
import type { DB } from "../db";
import { auditLogs, categories, identifiers } from "../db/schema";
import type { AuthPayload } from "../middleware/auth";
import { getFreshRoles } from "../middleware/auth";
import { isTenantAdmin } from "./access-decision.service";
import { attachDocument } from "./attachment.service";
import { amountText, normalizeFields, type FieldsError } from "./identifier-fields.service";
import { generateIdentifier } from "./identifier.service";
import { categoryAvailable, orgIndustries } from "./industry.service";
import { getOrIssueQr } from "./qr-issue.service";
import { checkIdentifierQuota, checkPlanFeature } from "./subscription.service";

/**
 * API de integração: um faturador ou ERP envia o PDF de um documento com alguns dados e o DocID
 * gera o identificador, arquiva o ficheiro e devolve o identificador e o link do QR.
 * A referência externa (sistema + número no sistema de origem) faz com que o mesmo documento
 * enviado duas vezes fique arquivado uma só vez: a segunda resposta devolve o primeiro.
 */

export class IntegrationError extends Error {
  constructor(public code: string, message: string, public status = 400) { super(message); }
}

const FIELD_MESSAGES: Record<FieldsError, string> = {
  INVALID_NIF: "NIF inválido.",
  INVALID_AMOUNT: "Valor inválido (use, por exemplo, 125000.50).",
  INVALID_CURRENCY: "Moeda inválida (AOA, USD ou EUR).",
  INVALID_DATE: "Data inválida (use AAAA-MM-DD).",
  INVALID_COUNTERPARTY: "Nome do cliente ou fornecedor demasiado longo (máx. 200 caracteres).",
};

/** "SuaFatura", "Primavera v10" → "suafatura", "primavera-v10". Vazio → "api". */
export function normalizeSystem(raw: string | undefined | null): string {
  const s = (raw ?? "").trim().toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return s || "api";
}

export function normalizeRef(raw: string | undefined | null): string | null {
  const s = (raw ?? "").trim().replace(/\s+/g, " ");
  if (!s) return null;
  if (s.length > 120) throw new IntegrationError("VALIDATION_ERROR", "A referência externa tem no máximo 120 caracteres.", 422);
  return s;
}

export interface ArchiveInput {
  file: File;
  categoryId: string;
  externalSystem?: string;
  externalRef?: string;
  issuedTo?: string;
  description?: string;
  counterparty?: string;
  counterpartyNif?: string;
  amount?: string;
  currency?: string;
  validUntil?: string;
  sectorId?: string;
  visibility?: "public" | "sector_only";
}

export interface IntegrationDocument {
  identifier: string;
  status: string;
  category: { id: string; name: string } | null;
  externalSystem: string | null;
  externalRef: string | null;
  documentId: string | null;
  filename: string | null;
  issuedTo: string | null;
  counterparty: string | null;
  counterpartyNif: string | null;
  amount: string | null;
  currency: string | null;
  validUntil: string | null;
  qrUrl: string | null;
  createdAt: string;
}

async function qrUrlFor(tx: DB, auth: AuthPayload, identifier: string, ip?: string): Promise<string | null> {
  try {
    return (await getOrIssueQr(tx, auth, identifier, { ip })).url;
  } catch {
    return null; // QR desligado neste servidor ou identificador cancelado: o resto da resposta vale
  }
}

async function view(tx: DB, auth: AuthPayload, identifierId: string, ip?: string, withQr = true): Promise<IntegrationDocument | null> {
  const row = await tx.query.identifiers.findFirst({
    where: and(eq(identifiers.id, identifierId), eq(identifiers.tenantId, auth.tenantId)),
    with: { documents: { with: { versions: true } } } as any,
  }) as any;
  if (!row) return null;
  const cat = await tx.query.categories.findFirst({ where: eq(categories.id, row.categoryId), columns: { id: true, name: true } });
  const primary = (row.documents ?? []).find((d: any) => d.kind === "primary") ?? null;
  const current = primary?.versions?.find((v: any) => v.isCurrent) ?? null;
  return {
    identifier: row.identifier,
    status: row.status,
    category: cat ?? null,
    externalSystem: row.externalSystem ?? null,
    externalRef: row.externalRef ?? null,
    documentId: primary?.id ?? null,
    filename: current?.filename ?? null,
    issuedTo: row.issuedTo ?? null,
    counterparty: row.counterparty ?? null,
    counterpartyNif: row.counterpartyNif ?? null,
    amount: amountText(row.amount),
    currency: row.currency ?? null,
    validUntil: row.validUntil ?? null,
    qrUrl: withQr && row.status !== "cancelled" ? await qrUrlFor(tx, auth, row.identifier, ip) : null,
    createdAt: new Date(row.createdAt).toISOString(),
  };
}

export async function findByExternalRef(tx: DB, auth: AuthPayload, system: string, ref: string, ip?: string) {
  const [row] = await tx.select({ id: identifiers.id }).from(identifiers)
    .where(and(eq(identifiers.tenantId, auth.tenantId), eq(identifiers.externalSystem, system), eq(identifiers.externalRef, ref))).limit(1);
  return row ? view(tx, auth, row.id, ip) : null;
}

export async function findByIdentifier(tx: DB, auth: AuthPayload, identifier: string, ip?: string) {
  const [row] = await tx.select({ id: identifiers.id }).from(identifiers)
    .where(and(eq(identifiers.tenantId, auth.tenantId), eq(identifiers.identifier, identifier))).limit(1);
  return row ? view(tx, auth, row.id, ip) : null;
}

/** Categorias que esta organização pode usar (as gerais e as do seu setor de atividade). */
export async function availableCategories(tx: DB, tenantId: string) {
  const inds = await orgIndustries(tx, tenantId);
  const rows = await tx.select({ id: categories.id, name: categories.name, group: categories.group, industry: categories.industry }).from(categories);
  return rows.filter((c) => categoryAvailable(c, inds)).map(({ id, name, group }) => ({ id, name, group }))
    .sort((a, b) => a.group.localeCompare(b.group, "pt") || a.name.localeCompare(b.name, "pt"));
}

/** Gera o identificador, guarda os dados e arquiva o ficheiro, tudo na mesma transacção. */
export async function archiveDocument(tx: DB, auth: AuthPayload, input: ArchiveInput, ip?: string)
  : Promise<{ document: IntegrationDocument; duplicate: boolean }> {
  if (!input.file || typeof (input.file as any).arrayBuffer !== "function" || input.file.size === 0) {
    throw new IntegrationError("VALIDATION_ERROR", "Envie o ficheiro do documento no campo \"file\".", 422);
  }
  // Também cobre o webhook do SuaFatura, que não passa pelos guards das rotas.
  const locked = await checkPlanFeature(auth.tenantId, "integrations", tx);
  if (locked) throw new IntegrationError(locked.code, locked.message, 403);
  const system = normalizeSystem(input.externalSystem);
  const ref = normalizeRef(input.externalRef);

  if (ref) {
    const existing = await findByExternalRef(tx, auth, system, ref, ip);
    if (existing) return { document: existing, duplicate: true };
  }

  const fields = normalizeFields({
    counterparty: input.counterparty, counterpartyNif: input.counterpartyNif,
    amount: input.amount, currency: input.currency as any, validUntil: input.validUntil,
  });
  if ("error" in fields) throw new IntegrationError(fields.error, FIELD_MESSAGES[fields.error], 422);

  const isAdmin = isTenantAdmin(await getFreshRoles(auth.userId, auth.tenantId, tx));
  const sectorId = input.sectorId || auth.sectorId;
  if (!sectorId) throw new IntegrationError("VALIDATION_ERROR", "O utilizador da chave não tem sector: indique sectorId.", 422);
  if (sectorId !== auth.sectorId && !isAdmin) {
    throw new IntegrationError("FORBIDDEN", "Esta chave não pode arquivar documentos noutro sector.", 403);
  }
  const limit = await checkIdentifierQuota(auth.tenantId, tx, isAdmin);
  if (limit) throw new IntegrationError(limit.code, limit.message, 403);

  const generated: any = await generateIdentifier(tx, auth, {
    categoryId: input.categoryId, issuedTo: input.issuedTo?.trim() || input.counterparty?.trim() || undefined,
    description: input.description?.trim() || undefined, visibility: input.visibility, sectorId, origin: "digital",
  }, ip);
  const identifierStr: string = generated.identifier;
  const identifierId: string = generated.id;

  await tx.update(identifiers).set({ externalSystem: ref ? system : null, externalRef: ref, ...fields.values })
    .where(eq(identifiers.id, identifierId));

  const attached = await attachDocument(tx, auth, { identifier: identifierStr, file: input.file, uploadSource: "integration" }, ip);
  if (!(attached as any).success) throw new IntegrationError("ATTACH_ERROR", (attached as any).message || "Não foi possível arquivar o ficheiro.", 422);

  await tx.insert(auditLogs).values({
    tenantId: auth.tenantId, userId: auth.userId, action: "INTEGRATION_ARCHIVE", resource: "identifiers", resourceId: identifierId,
    metadata: JSON.stringify({ identifier: identifierStr, externalSystem: ref ? system : null, externalRef: ref, apiKeyId: auth.apiKey?.id ?? null }), ip,
  });

  const document = await view(tx, auth, identifierId, ip);
  return { document: document!, duplicate: false };
}

