import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, isNull } from "drizzle-orm";
import { lookupDb, type DB } from "../db";
import { apiKeys, auditLogs, users } from "../db/schema";
import { withTenant } from "../db/withTenant";

/**
 * Chaves da API de integração: um programa (faturador, ERP, Primavera, n8n...) usa a sua chave
 * `did_…` no cabeçalho `Authorization: Bearer did_…` ou `X-API-Key: did_…`.
 *
 * - só o hash SHA-256 fica guardado; a chave mostra-se uma vez, ao criar;
 * - a chave actua em nome de quem a criou: as permissões, o sector e o estado desse utilizador
 *   contam em cada pedido (utilizador desactivado = chave sem efeito);
 * - só abre a API de integração (/integrations/v1), e só o que as permissões da chave deixam;
 * - revogar tem efeito imediato neste processo e, nos outros, ao fim da cache (10 s).
 */

export const API_KEY_SCOPES = ["documents:write", "documents:read"] as const;
export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

export const SCOPE_LABELS: Record<ApiKeyScope, string> = {
  "documents:write": "Arquivar documentos",
  "documents:read": "Consultar documentos e categorias",
};

const KEY_RE = /^did_[A-Za-z0-9_-]{40,64}$/;

export class ApiKeyError extends Error {
  constructor(public code: string, message: string, public status = 400) { super(message); }
}

export function hashApiKey(key: string): string {
  return createHash("sha256").update(key, "utf8").digest("hex");
}

export function looksLikeApiKey(value: string | undefined | null): value is string {
  return typeof value === "string" && KEY_RE.test(value);
}

/** Chave do pedido: `Authorization: Bearer did_…` ou `X-API-Key: did_…`. */
export function apiKeyFromHeaders(headers: Record<string, string | undefined>): string | null {
  const bearer = headers.authorization?.startsWith("Bearer ") ? headers.authorization.slice(7).trim() : null;
  if (looksLikeApiKey(bearer)) return bearer;
  const x = headers["x-api-key"]?.trim();
  return looksLikeApiKey(x) ? x : null;
}

export function generateApiKey(): { key: string; prefix: string; hash: string } {
  const key = `did_${randomBytes(32).toString("base64url")}`; // 43 caracteres aleatórios
  return { key, prefix: key.slice(0, 12), hash: hashApiKey(key) };
}

export interface ResolvedApiKey {
  id: string;
  tenantId: string;
  userId: string;
  sectorId: string | null;
  scopes: ApiKeyScope[];
}

type CacheEntry = { at: number; value: ResolvedApiKey | null };
const cache = new Map<string, CacheEntry>();
const lastTouched = new Map<string, number>();
const CACHE_MS = 10_000;

export function invalidateApiKeyCache() { cache.clear(); }

/** Chave → organização, utilizador e permissões; null se não existir, estiver revogada ou o utilizador inactivo. */
export async function resolveApiKey(key: string): Promise<ResolvedApiKey | null> {
  const hash = hashApiKey(key);
  const hit = cache.get(hash);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  const [row] = await lookupDb
    .select({ id: apiKeys.id, tenantId: apiKeys.tenantId, userId: apiKeys.createdBy, scopes: apiKeys.scopes, revokedAt: apiKeys.revokedAt })
    .from(apiKeys).where(eq(apiKeys.keyHash, hash)).limit(1);
  let value: ResolvedApiKey | null = null;
  if (row && !row.revokedAt) {
    const [u] = await lookupDb.select({ isActive: users.isActive, sectorId: users.sectorId })
      .from(users).where(and(eq(users.id, row.userId), eq(users.tenantId, row.tenantId))).limit(1);
    if (u?.isActive) {
      value = {
        id: row.id, tenantId: row.tenantId, userId: row.userId, sectorId: u.sectorId,
        scopes: row.scopes.filter((s): s is ApiKeyScope => (API_KEY_SCOPES as readonly string[]).includes(s)),
      };
    }
  }
  cache.set(hash, { at: Date.now(), value });
  return value;
}

/** Regista o último uso (no máximo uma escrita por minuto e por chave). */
export async function touchApiKey(k: ResolvedApiKey): Promise<void> {
  const last = lastTouched.get(k.id) ?? 0;
  if (Date.now() - last < 60_000) return;
  lastTouched.set(k.id, Date.now());
  await withTenant(k.tenantId, (tx) => tx.update(apiKeys).set({ lastUsedAt: new Date() }).where(eq(apiKeys.id, k.id)));
}

/* ───────── Gestão (administrador da organização) ───────── */

export function listApiKeys(tx: DB, tenantId: string) {
  return tx.select({
    id: apiKeys.id, name: apiKeys.name, keyPrefix: apiKeys.keyPrefix, scopes: apiKeys.scopes,
    createdAt: apiKeys.createdAt, lastUsedAt: apiKeys.lastUsedAt, revokedAt: apiKeys.revokedAt,
    createdByName: users.fullName,
  }).from(apiKeys).leftJoin(users, eq(users.id, apiKeys.createdBy))
    .where(eq(apiKeys.tenantId, tenantId)).orderBy(isNull(apiKeys.revokedAt), desc(apiKeys.createdAt));
}

export async function createApiKey(tx: DB, tenantId: string, userId: string, input: { name: string; scopes: string[] }, ip?: string) {
  const name = input.name.trim();
  if (name.length < 2 || name.length > 80) throw new ApiKeyError("VALIDATION_ERROR", "Dê um nome à chave (2 a 80 caracteres), por exemplo \"SuaFatura\" ou \"Primavera\".", 422);
  const scopes = [...new Set(input.scopes)];
  if (scopes.length === 0 || scopes.some((s) => !(API_KEY_SCOPES as readonly string[]).includes(s))) {
    throw new ApiKeyError("VALIDATION_ERROR", "Escolha pelo menos uma permissão válida.", 422);
  }
  const active = await tx.select({ id: apiKeys.id }).from(apiKeys).where(and(eq(apiKeys.tenantId, tenantId), isNull(apiKeys.revokedAt)));
  if (active.length >= 20) throw new ApiKeyError("LIMIT", "Já tem 20 chaves ativas. Revogue as que já não usa.", 422);
  const { key, prefix, hash } = generateApiKey();
  const [row] = await tx.insert(apiKeys).values({ tenantId, name, keyPrefix: prefix, keyHash: hash, scopes, createdBy: userId }).returning();
  await tx.insert(auditLogs).values({ tenantId, userId, action: "API_KEY_CREATED", resource: "api_keys", resourceId: row.id, metadata: JSON.stringify({ name, scopes }), ip });
  return { id: row.id, name, keyPrefix: prefix, scopes, createdAt: row.createdAt, key };
}

export async function revokeApiKey(tx: DB, tenantId: string, userId: string, id: string, ip?: string) {
  const [row] = await tx.update(apiKeys).set({ revokedAt: new Date(), revokedBy: userId })
    .where(and(eq(apiKeys.id, id), eq(apiKeys.tenantId, tenantId), isNull(apiKeys.revokedAt))).returning({ id: apiKeys.id, name: apiKeys.name });
  if (!row) throw new ApiKeyError("NOT_FOUND", "Chave não encontrada ou já revogada.", 404);
  invalidateApiKeyCache();
  await tx.insert(auditLogs).values({ tenantId, userId, action: "API_KEY_REVOKED", resource: "api_keys", resourceId: id, metadata: JSON.stringify({ name: row.name }), ip });
  return { id, revoked: true };
}
