import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { and, desc, eq, sql } from "drizzle-orm";
import { lookupDb, type DB } from "../db";
import { auditLogs, identifiers, integrationConnections, integrationEvents, users } from "../db/schema";
import { withTenant } from "../db/withTenant";
import { decryptSecret, encryptSecret, isSecretBoxConfigured } from "../lib/secret-box";
import { isPrivateAddress } from "../lib/smtp-guard";
import type { AuthPayload } from "../middleware/auth";
import { getFreshRoles } from "../middleware/auth";
import { archiveDocument, IntegrationError } from "./integration.service";
import { normalizeNif } from "./identifier-fields.service";
import { getTenantLicense } from "./license.service";
import { revokeIdentifier } from "./qr-issue.service";

/**
 * Ligação pronta ao SuaFatura (faturação AGT). A organização indica o endereço da API do SuaFatura
 * e uma chave dele (`sf_…`, só leitura de documentos) e regista no SuaFatura o webhook que o
 * DocID lhe mostra. A partir daí:
 *  - document.issued   → o DocID pede o PDF oficial (MCP `documents_get_pdf`) e arquiva-o com um
 *                        identificador na categoria escolhida para esse tipo (FT, FR, NC...);
 *  - document.cancelled → o QR de autenticidade do documento passa a dizer que foi anulado.
 * Cada aviso é verificado pela assinatura HMAC e processado uma só vez (integration_events). Se
 * falhar, o DocID responde 503 e o SuaFatura volta a tentar (até 7 vezes, durante 24 horas).
 */

const SYSTEM = "suafatura";
const SECRET_CONTEXT_KEY = "integration:suafatura:api-key";
const SECRET_CONTEXT_WEBHOOK = "integration:suafatura:webhook-secret";
const MAX_PDF_BYTES = Number(process.env.MAX_FILE_SIZE) || 52_428_800;

export class SuaFaturaError extends Error {
  constructor(public code: string, message: string, public status = 400) { super(message); }
}

/** Tipos de documento do SuaFatura e a categoria do DocID sugerida para cada um. */
export const SUAFATURA_TYPES: Array<{ code: string; label: string; category: string | null }> = [
  { code: "FT", label: "Factura", category: "FAT" },
  { code: "FR", label: "Factura-recibo", category: "FAT" },
  { code: "NC", label: "Nota de crédito", category: "NOT" },
  { code: "ND", label: "Nota de débito", category: "NDB" },
  { code: "RC", label: "Recibo", category: "REC" },
  { code: "PF", label: "Factura proforma", category: "COT" },
  { code: "OR", label: "Orçamento", category: "COT" },
  { code: "GR", label: "Guia de remessa", category: "GUE" },
  { code: "GT", label: "Guia de transporte", category: "GUE" },
];
export const DEFAULT_CATEGORY_MAP: Record<string, string> = Object.fromEntries(
  SUAFATURA_TYPES.filter((t) => t.category).map((t) => [t.code, t.category!]),
);

/* ───────── Endereço do SuaFatura (protecção contra SSRF) ───────── */

const allowPrivate = () => process.env.INTEGRATIONS_ALLOW_PRIVATE_URLS === "true" || process.env.NODE_ENV === "test";

/** "https://api.suafatura.ao/" → "https://api.suafatura.ao". Só https (http só em desenvolvimento). */
export function normalizeBaseUrl(raw: string): string {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { throw new SuaFaturaError("INVALID_URL", "Endereço inválido. Exemplo: https://api.suafatura.ao", 422); }
  if (u.protocol !== "https:" && !(u.protocol === "http:" && allowPrivate())) {
    throw new SuaFaturaError("INVALID_URL", "O endereço do SuaFatura tem de começar por https://.", 422);
  }
  if (u.username || u.password) throw new SuaFaturaError("INVALID_URL", "O endereço não pode ter utilizador nem palavra-passe.", 422);
  u.hash = ""; u.search = "";
  return u.toString().replace(/\/+$/, "").replace(/\/mcp$/, "");
}

/** O servidor do DocID não pode ser levado a pedir endereços internos (rede local, Redis...). */
async function assertPublicHost(url: string) {
  if (allowPrivate()) return;
  const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => []);
  if (addresses.length === 0) throw new SuaFaturaError("UNREACHABLE", "O endereço do SuaFatura não resolve.", 502);
  if (addresses.some((a) => isPrivateAddress(a.address))) {
    throw new SuaFaturaError("INVALID_URL", "O endereço aponta para uma rede interna.", 422);
  }
}

async function fetchWithTimeout(url: string, init: RequestInit, ms: number) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal, redirect: "error" });
  } catch (e: any) {
    throw new SuaFaturaError("UNREACHABLE", e?.name === "AbortError" ? "O SuaFatura demorou demasiado a responder." : "Não foi possível contactar o SuaFatura.", 502);
  } finally {
    clearTimeout(timer);
  }
}

/* ───────── MCP (JSON-RPC sobre HTTP) ───────── */

let rpcId = 0;
async function mcp(baseUrl: string, apiKey: string, method: string, params: Record<string, unknown> = {}): Promise<any> {
  await assertPublicHost(baseUrl);
  const res = await fetchWithTimeout(`${baseUrl}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
  }, 10_000);
  if (res.status === 401 || res.status === 403) throw new SuaFaturaError("SUAFATURA_AUTH", "O SuaFatura recusou a chave. Confirme a chave e a permissão \"documents:read\".", 422);
  if (!res.ok) throw new SuaFaturaError("SUAFATURA_ERROR", `O SuaFatura respondeu ${res.status}.`, 502);
  const text = await res.text();
  // Streamable HTTP: JSON, ou um evento SSE com o JSON na linha "data:".
  const json = (res.headers.get("content-type") ?? "").includes("text/event-stream")
    ? JSON.parse(text.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).pop() || "{}")
    : JSON.parse(text);
  if (json.error) throw new SuaFaturaError("SUAFATURA_ERROR", `SuaFatura: ${json.error.message ?? "erro"}`, 502);
  return json.result;
}

async function callTool(baseUrl: string, apiKey: string, name: string, args: Record<string, unknown>) {
  const result = await mcp(baseUrl, apiKey, "tools/call", { name, arguments: args });
  if (result?.isError) throw new SuaFaturaError("SUAFATURA_ERROR", `SuaFatura: ${result.content?.[0]?.text ?? "erro"}`, 502);
  return result?.structuredContent ?? {};
}

/** Confirma que a chave funciona e pode ir buscar PDFs. */
export async function testConnection(baseUrl: string, apiKey: string) {
  const result = await mcp(baseUrl, apiKey, "tools/list");
  const tools: string[] = (result?.tools ?? []).map((t: any) => t.name);
  if (!tools.includes("documents_get_pdf")) {
    throw new SuaFaturaError("SUAFATURA_SCOPE", "A chave do SuaFatura não tem a permissão \"documents:read\" (consultar documentos e PDF).", 422);
  }
  return { ok: true };
}

/** Descarrega o PDF oficial do documento pelo link temporário que o SuaFatura devolve. */
async function fetchPdf(baseUrl: string, apiKey: string, documentId: string, code: string): Promise<File> {
  const r = await callTool(baseUrl, apiKey, "documents_get_pdf", { id: documentId, format: "a4" });
  const url = typeof r.url === "string" ? r.url : "";
  if (!/^https?:\/\//i.test(url)) throw new SuaFaturaError("SUAFATURA_ERROR", "O SuaFatura não devolveu o link do PDF.", 502);
  await assertPublicHost(url);
  const res = await fetchWithTimeout(url, {}, 20_000);
  if (!res.ok) throw new SuaFaturaError("SUAFATURA_ERROR", `Não foi possível descarregar o PDF (${res.status}).`, 502);
  const declared = Number(res.headers.get("content-length") ?? 0);
  if (declared > MAX_PDF_BYTES) throw new SuaFaturaError("TOO_LARGE", "O PDF é demasiado grande.", 422);
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.byteLength === 0 || buf.byteLength > MAX_PDF_BYTES) throw new SuaFaturaError("SUAFATURA_ERROR", "O PDF veio vazio ou é demasiado grande.", 502);
  const name = `${code.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_|_$/g, "") || "documento"}.pdf`;
  return new File([buf], name, { type: "application/pdf" });
}

/* ───────── Assinatura do webhook ───────── */

/** `SuaFatura-Signature: t=…,v1=…` = HMAC-SHA256(segredo, "<t>.<corpo bruto>"), com no máximo 5 minutos. */
export function verifySignature(secret: string, rawBody: string, header: string | null | undefined, nowSeconds = Math.floor(Date.now() / 1000)): boolean {
  if (!header) return false;
  const parts = Object.fromEntries(header.split(",").map((p) => { const i = p.indexOf("="); return [p.slice(0, i).trim(), p.slice(i + 1).trim()]; }));
  const t = Number(parts.t);
  const v1 = parts.v1;
  if (!Number.isFinite(t) || Math.abs(nowSeconds - t) > 300 || typeof v1 !== "string") return false;
  const expected = createHmac("sha256", secret).update(`${parts.t}.${rawBody}`).digest("hex");
  return v1.length === expected.length && timingSafeEqual(Buffer.from(expected), Buffer.from(v1));
}

export function signForTest(secret: string, rawBody: string, t = Math.floor(Date.now() / 1000)): string {
  return `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${rawBody}`).digest("hex")}`;
}

/* ───────── Configuração (administrador) ───────── */

function assertSecretsAvailable() {
  if (!isSecretBoxConfigured()) {
    throw new SuaFaturaError("NOT_AVAILABLE", "As integrações ainda não estão ativas neste servidor (falta EMAIL_SECRETS_KEY).", 503);
  }
}

export async function getConnection(tx: DB, tenantId: string) {
  const [c] = await tx.select().from(integrationConnections)
    .where(and(eq(integrationConnections.tenantId, tenantId), eq(integrationConnections.provider, "suafatura"))).limit(1);
  if (!c) return null;
  const events = await tx.select({
    id: integrationEvents.id, eventType: integrationEvents.eventType, documentCode: integrationEvents.documentCode,
    status: integrationEvents.status, identifier: integrationEvents.identifier, error: integrationEvents.error,
    attempts: integrationEvents.attempts, createdAt: integrationEvents.createdAt, updatedAt: integrationEvents.updatedAt,
  }).from(integrationEvents).where(eq(integrationEvents.connectionId, c.id)).orderBy(desc(integrationEvents.updatedAt)).limit(20);
  const [actor] = await tx.select({ fullName: users.fullName }).from(users).where(eq(users.id, c.actingUserId)).limit(1);
  return {
    baseUrl: c.baseUrl, hasApiKey: true, hasWebhookSecret: Boolean(c.webhookSecretEnc),
    webhookPath: `/integrations/hooks/suafatura/${c.webhookToken}`,
    categoryMap: { ...c.categoryMap }, enabled: c.enabled, actingUserName: actor?.fullName ?? null,
    lastEventAt: c.lastEventAt, lastError: c.lastError, events,
  };
}

export interface SaveInput { baseUrl: string; apiKey?: string; webhookSecret?: string; categoryMap?: Record<string, string>; enabled?: boolean }

export async function saveConnection(tx: DB, tenantId: string, userId: string, input: SaveInput, ip?: string) {
  assertSecretsAvailable();
  const baseUrl = normalizeBaseUrl(input.baseUrl);
  const [existing] = await tx.select().from(integrationConnections)
    .where(and(eq(integrationConnections.tenantId, tenantId), eq(integrationConnections.provider, "suafatura"))).limit(1);
  const apiKey = input.apiKey?.trim() || (existing ? decryptSecret(existing.apiKeyEnc, SECRET_CONTEXT_KEY) : "");
  if (!apiKey) throw new SuaFaturaError("VALIDATION_ERROR", "Cole a chave de API do SuaFatura (sf_…).", 422);
  if (!/^sf_[A-Za-z0-9_-]{10,200}$/.test(apiKey)) throw new SuaFaturaError("VALIDATION_ERROR", "A chave do SuaFatura começa por sf_.", 422);
  const secret = input.webhookSecret?.trim();
  if (secret && !/^whsec_[A-Za-z0-9_-]{10,200}$/.test(secret)) throw new SuaFaturaError("VALIDATION_ERROR", "O segredo do webhook começa por whsec_.", 422);
  const map: Record<string, string> = {};
  for (const [type, cat] of Object.entries(input.categoryMap ?? existing?.categoryMap ?? DEFAULT_CATEGORY_MAP)) {
    if (SUAFATURA_TYPES.some((t) => t.code === type) && typeof cat === "string" && /^[A-Z0-9_]{1,40}$/.test(cat)) map[type] = cat;
  }
  // Ligar só depois de confirmar que a chave funciona (falha aqui = nada fica guardado).
  if (!existing || input.apiKey || baseUrl !== existing.baseUrl) await testConnection(baseUrl, apiKey);

  const values = {
    baseUrl, apiKeyEnc: encryptSecret(apiKey, SECRET_CONTEXT_KEY),
    ...(secret ? { webhookSecretEnc: encryptSecret(secret, SECRET_CONTEXT_WEBHOOK) } : {}),
    categoryMap: map, enabled: input.enabled ?? existing?.enabled ?? true, updatedAt: new Date(),
  };
  if (existing) {
    // Quem guarda passa a ser quem arquiva (útil quando o administrador anterior sai).
    await tx.update(integrationConnections).set({ ...values, actingUserId: userId }).where(eq(integrationConnections.id, existing.id));
  } else {
    await tx.insert(integrationConnections).values({
      tenantId, provider: "suafatura", webhookToken: randomBytes(24).toString("base64url"), actingUserId: userId, ...values,
    });
  }
  await tx.insert(auditLogs).values({
    tenantId, userId, action: existing ? "INTEGRATION_UPDATED" : "INTEGRATION_CONNECTED", resource: "integrations", resourceId: "suafatura",
    metadata: JSON.stringify({ baseUrl, enabled: values.enabled, keyChanged: Boolean(input.apiKey), secretChanged: Boolean(secret) }), ip,
  });
  return getConnection(tx, tenantId);
}

export async function testSavedConnection(tx: DB, tenantId: string) {
  assertSecretsAvailable();
  const [c] = await tx.select().from(integrationConnections)
    .where(and(eq(integrationConnections.tenantId, tenantId), eq(integrationConnections.provider, "suafatura"))).limit(1);
  if (!c) throw new SuaFaturaError("NOT_FOUND", "O SuaFatura ainda não está ligado.", 404);
  return testConnection(c.baseUrl, decryptSecret(c.apiKeyEnc, SECRET_CONTEXT_KEY));
}

export async function deleteConnection(tx: DB, tenantId: string, userId: string, ip?: string) {
  const rows = await tx.delete(integrationConnections)
    .where(and(eq(integrationConnections.tenantId, tenantId), eq(integrationConnections.provider, "suafatura"))).returning({ id: integrationConnections.id });
  if (rows.length === 0) throw new SuaFaturaError("NOT_FOUND", "O SuaFatura não estava ligado.", 404);
  await tx.insert(auditLogs).values({ tenantId, userId, action: "INTEGRATION_DISCONNECTED", resource: "integrations", resourceId: "suafatura", ip });
  return { deleted: true };
}

/* ───────── Webhook ───────── */

interface WebhookDoc {
  id?: string; typeCode?: string; code?: string; currency?: string; issueDate?: string;
  client?: { name?: string | null; nif?: string | null } | null;
  totals?: { total?: string | number | null } | null;
}

export type WebhookOutcome = { status: number; body: Record<string, unknown> };

/** Recebe um aviso do SuaFatura. Devolve o estado HTTP: 2xx = feito, 503 = voltar a tentar. */
export async function handleWebhook(token: string, rawBody: string, headers: { signature?: string | null; eventId?: string | null; event?: string | null }): Promise<WebhookOutcome> {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return { status: 404, body: { error: "not found" } };
  const [conn] = await lookupDb.select().from(integrationConnections).where(eq(integrationConnections.webhookToken, token)).limit(1);
  if (!conn) return { status: 404, body: { error: "not found" } };
  if (!conn.webhookSecretEnc || !isSecretBoxConfigured()) return { status: 503, body: { error: "webhook secret not configured" } };
  const secret = decryptSecret(conn.webhookSecretEnc, SECRET_CONTEXT_WEBHOOK);
  if (!verifySignature(secret, rawBody, headers.signature)) return { status: 401, body: { error: "invalid signature" } };

  let payload: any;
  try { payload = JSON.parse(rawBody); } catch { return { status: 400, body: { error: "invalid json" } }; }
  const type = String(payload?.type ?? headers.event ?? "");
  const eventId = String(headers.eventId || payload?.id || "").slice(0, 120);
  if (!eventId) return { status: 400, body: { error: "missing event id" } };
  const doc: WebhookDoc = payload?.data?.document ?? {};
  const code = typeof doc.code === "string" ? doc.code.trim().slice(0, 120) : null;

  const finish = (tx: DB, evId: string, status: "archived" | "duplicate" | "revoked" | "ignored" | "failed", extra: { identifier?: string | null; error?: string | null } = {}) =>
    Promise.all([
      tx.update(integrationEvents).set({ status, identifier: extra.identifier ?? null, error: extra.error ?? null, updatedAt: new Date() })
        .where(eq(integrationEvents.id, evId)),
      tx.update(integrationConnections).set({ lastEventAt: new Date(), lastError: status === "failed" ? extra.error ?? null : null })
        .where(eq(integrationConnections.id, conn.id)),
    ]);
  const fail = async (e: unknown): Promise<WebhookOutcome> => {
    const known = e instanceof SuaFaturaError || e instanceof IntegrationError;
    if (!known) console.error("[SUAFATURA_WEBHOOK]", e);
    const message = known ? (e as Error).message : "Erro interno ao arquivar.";
    // Upsert: se a falha desfez a transacção onde o aviso foi registado, regista-o de novo.
    await withTenant(conn.tenantId, async (tx) => {
      await tx.insert(integrationEvents).values({
        tenantId: conn.tenantId, connectionId: conn.id, eventId, eventType: type || "unknown", documentCode: code, status: "failed", error: message,
      }).onConflictDoUpdate({
        target: [integrationEvents.connectionId, integrationEvents.eventId],
        set: { status: "failed", error: message, updatedAt: new Date() },
      });
      await tx.update(integrationConnections).set({ lastEventAt: new Date(), lastError: message }).where(eq(integrationConnections.id, conn.id));
    });
    // 503: o SuaFatura volta a tentar mais tarde (1 min, 5 min, 30 min, 2 h, 6 h, 24 h).
    return { status: 503, body: { error: message } };
  };

  // 1) Registar o aviso e decidir o que fazer (transacção curta).
  type Plan = { done: WebhookOutcome } | { evId: string; archive: { categoryId: string; typeCode: string } };
  let plan: Plan;
  try {
    plan = await withTenant(conn.tenantId, async (tx): Promise<Plan> => {
      // Uma linha por aviso: o mesmo aviso repetido não volta a ser processado.
      const [ev] = await tx.insert(integrationEvents).values({
        tenantId: conn.tenantId, connectionId: conn.id, eventId, eventType: type || "unknown", documentCode: code, status: "processing",
      }).onConflictDoUpdate({
        target: [integrationEvents.connectionId, integrationEvents.eventId],
        set: { attempts: sql`${integrationEvents.attempts} + 1`, updatedAt: new Date() },
      }).returning();
      if (ev.status !== "processing" && ev.status !== "failed") return { done: { status: 200, body: { ok: true, status: ev.status, identifier: ev.identifier } } };
      const ignore = async (body: Record<string, unknown>, error?: string): Promise<Plan> => { await finish(tx, ev.id, "ignored", { error }); return { done: { status: 200, body: { ok: true, ...body } } }; };

      if (type === "ping") return ignore({ pong: true });
      if (!conn.enabled) return ignore({ ignored: "disabled" }, "Ligação desativada.");
      if (type !== "document.issued" && type !== "document.cancelled") return ignore({ ignored: type });
      if (!code || !doc.id) return ignore({ ignored: "no document" }, "Aviso sem documento.");

      const [row] = await tx.select({ identifier: identifiers.identifier, revokedAt: identifiers.revokedAt }).from(identifiers)
        .where(and(eq(identifiers.tenantId, conn.tenantId), eq(identifiers.externalSystem, SYSTEM), eq(identifiers.externalRef, code))).limit(1);

      if (type === "document.cancelled") {
        if (!row) return ignore({ ignored: "unknown document" }, "Documento não arquivado no DocID.");
        if (!row.revokedAt) {
          const auth = await actingAuth(tx, conn.tenantId, conn.actingUserId);
          await revokeIdentifier(tx, auth, row.identifier, { reason: `Documento ${code} anulado no SuaFatura.`, reasonPublic: true });
        }
        await finish(tx, ev.id, "revoked", { identifier: row.identifier });
        return { done: { status: 200, body: { ok: true, identifier: row.identifier, revoked: true } } };
      }

      const typeCode = String(doc.typeCode ?? "").toUpperCase();
      const categoryId = conn.categoryMap[typeCode];
      if (!categoryId) return ignore({ ignored: typeCode }, `Os documentos ${typeCode || "deste tipo"} não estão configurados para arquivar.`);
      // Já arquivado (por outro aviso ou pela API): não voltar a pedir o PDF.
      if (row) {
        await finish(tx, ev.id, "duplicate", { identifier: row.identifier });
        return { done: { status: 200, body: { ok: true, identifier: row.identifier, duplicate: true } } };
      }
      const license = await getTenantLicense(conn.tenantId, { executor: tx });
      if (license && !license.canWrite) throw new SuaFaturaError("LICENSE_READ_ONLY", "A licença do DocID está em modo só consulta.", 503);
      return { evId: ev.id, archive: { categoryId, typeCode } };
    });
  } catch (e) {
    return fail(e);
  }
  if ("done" in plan) return plan.done;
  const { evId, archive } = plan;

  try {
    // 2) O PDF oficial, fora de qualquer transacção (pode demorar alguns segundos).
    const file = await fetchPdf(conn.baseUrl, decryptSecret(conn.apiKeyEnc, SECRET_CONTEXT_KEY), doc.id!, code!);

    // 3) Arquivar (gera o identificador, guarda os dados e o ficheiro).
    return await withTenant(conn.tenantId, async (tx) => {
      const auth = await actingAuth(tx, conn.tenantId, conn.actingUserId);
      const nif = doc.client?.nif ? normalizeNif(String(doc.client.nif)) : null;
      const currency = ["AOA", "USD", "EUR"].includes(String(doc.currency)) ? String(doc.currency) : undefined;
      const total = doc.totals?.total;
      const label = SUAFATURA_TYPES.find((t) => t.code === archive.typeCode)?.label ?? "Documento";
      const result = await archiveDocument(tx, auth, {
        file, categoryId: archive.categoryId, externalSystem: SYSTEM, externalRef: code!,
        counterparty: doc.client?.name?.trim() || undefined, counterpartyNif: nif ?? undefined,
        amount: total !== undefined && total !== null && String(total) !== "" ? String(total) : undefined, currency,
        description: `${label} ${code} emitida no SuaFatura${doc.issueDate ? ` a ${doc.issueDate}` : ""}.`,
      });
      await finish(tx, evId, result.duplicate ? "duplicate" : "archived", { identifier: result.document.identifier });
      return { status: 200, body: { ok: true, identifier: result.document.identifier, duplicate: result.duplicate } };
    });
  } catch (e) {
    return fail(e);
  }
}

/** Sessão do administrador que fez a ligação (com as funções e o sector de agora). */
async function actingAuth(tx: DB, tenantId: string, userId: string): Promise<AuthPayload> {
  const [u] = await tx.select({ isActive: users.isActive, sectorId: users.sectorId }).from(users).where(eq(users.id, userId)).limit(1);
  if (!u?.isActive) throw new SuaFaturaError("ACTOR_INACTIVE", "O utilizador que fez a ligação ao SuaFatura foi desativado. Volte a guardar a ligação com outro administrador.", 503);
  return { userId, tenantId, sectorId: u.sectorId, roles: await getFreshRoles(userId, tenantId, tx) };
}
