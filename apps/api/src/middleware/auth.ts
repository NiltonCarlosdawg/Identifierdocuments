import { apiKeyFromHeaders, resolveApiKey, touchApiKey } from "../services/api-key.service";
import Elysia from "elysia";
import { jwtVerify } from "jose";
import { SignJWT } from "jose";
import { db, type DB } from "../db";
import { getClientIp } from "../lib/ip";
import { userRoles, roles, users, devices } from "../db/schema";
import { eq, and, or, isNull } from "drizzle-orm";
import { withTenant } from "../db/withTenant";

const rawSecret = process.env.JWT_SECRET;
if (!rawSecret) throw new Error("JWT_SECRET environment variable is required");
if (process.env.NODE_ENV === "production" && (rawSecret.length < 32 || rawSecret === "change-me-in-production")) {
  throw new Error("JWT_SECRET demasiado fraco para produção: use pelo menos 32 caracteres aleatórios.");
}
const JWT_SECRET = new TextEncoder().encode(rawSecret);
/**
 * Sessão offline: o token de uma sessão só se renova até 48 horas depois de ter sido emitido.
 * Quem trabalha online renova-o sempre (cada token dura minutos), e quem fica sem ligação ao
 * servidor mais de 48 horas tem de entrar de novo. A app desktop aplica a mesma regra sem rede
 * (shared/session/offlineGuard.ts); aqui garante-se mesmo que a app seja alterada.
 */
export const OFFLINE_SESSION_SECONDS = 48 * 3600;

/** "15m", "8h", "2d", "900" (segundos) → segundos; null se não se perceber. */
export function durationSeconds(v: string): number | null {
  const m = /^\s*(\d+)\s*(s|m|h|d)?\s*$/i.exec(v);
  if (!m) return null;
  const n = Number(m[1]);
  return n * ({ s: 1, m: 60, h: 3600, d: 86400 } as Record<string, number>)[(m[2] ?? "s").toLowerCase()];
}

/** Duração de cada token: JWT_EXPIRES_IN (15 min por omissão), nunca mais de 48 horas. */
export const ACCESS_TOKEN_SECONDS = Math.min(durationSeconds(process.env.JWT_EXPIRES_IN || "15m") ?? 15 * 60, OFFLINE_SESSION_SECONDS);

/** Duração máxima de uma sessão desde o último login com password. Depois disto a renovação falha. */
const SESSION_MAX_AGE_SECONDS = Math.max(1, Number(process.env.SESSION_MAX_AGE_HOURS) || 168) * 3600;

export interface AuthPayload {
  userId: string;
  tenantId: string;
  sectorId: string | null;
  roles: string[];
  /** Instante (segundos Unix) do último login com password; mantém-se igual nas renovações. */
  authTime?: number;
  /** `iat` do token verificado. Só é preenchido na leitura, nunca enviado em `signToken`. */
  issuedAt?: number;
  /** Sessão da versão web: o dispositivo (navegador + utilizador) a que o token pertence (claim `did`). */
  deviceId?: string;
  /** Pedido feito com uma chave da API de integração (nunca vem de um JWT). */
  apiKey?: { id: string; scopes: string[] };
}

export function sessionExpired(authTime: number | undefined, nowSeconds = Math.floor(Date.now() / 1000)): boolean {
  return typeof authTime !== "number" || nowSeconds - authTime > SESSION_MAX_AGE_SECONDS;
}

export function signToken(payload: AuthPayload): Promise<string> {
  const claims = {
    userId: payload.userId,
    tenantId: payload.tenantId,
    sectorId: payload.sectorId,
    roles: payload.roles,
    authTime: payload.authTime ?? Math.floor(Date.now() / 1000),
    ...(payload.deviceId ? { did: payload.deviceId } : {}),
  };
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setIssuer("docid-api")
    .setAudience("docid-desktop")
    .setExpirationTime(`${ACCESS_TOKEN_SECONDS}s`)
    .sign(JWT_SECRET);
}

function validateAuthPayload(raw: unknown): AuthPayload {
  const p = raw as Record<string, unknown>;
  if (typeof p.userId !== "string" || !p.userId) throw new Error("Invalid token: missing userId");
  if (typeof p.tenantId !== "string" || !p.tenantId) throw new Error("Invalid token: missing tenantId");
  if (!Array.isArray(p.roles)) throw new Error("Invalid token: missing roles");
  return {
    userId: p.userId,
    tenantId: p.tenantId,
    sectorId: typeof p.sectorId === "string" ? p.sectorId : null,
    roles: p.roles as string[],
    authTime: typeof p.authTime === "number" ? p.authTime : undefined,
    issuedAt: typeof p.iat === "number" ? p.iat : undefined,
    deviceId: typeof p.did === "string" && p.did ? p.did : undefined,
  };
}

const JWT_VERIFY_OPTS = { issuer: "docid-api", audience: "docid-desktop" };

/* ───────── 2.º passo do login (verificação em dois passos) ─────────
 * Depois da palavra-passe certa, quem tem TOTP recebe só este token (5 minutos, audiência própria):
 * não serve para a API, só para /auth/login/mfa. Leva o navegador (versão web) para registar o
 * dispositivo depois do código. */
export interface MfaPending { userId: string; tenantId: string; device?: { clientId: string; name: string } }

export function signMfaToken(p: MfaPending): Promise<string> {
  return new SignJWT({ uid: p.userId, tid: p.tenantId, ...(p.device ? { dev: p.device } : {}) })
    .setProtectedHeader({ alg: "HS256" }).setIssuedAt().setIssuer("docid-api").setAudience("docid-mfa").setExpirationTime("5m")
    .sign(JWT_SECRET);
}

export async function verifyMfaToken(token: string): Promise<MfaPending> {
  const { payload } = await jwtVerify(token, JWT_SECRET, { issuer: "docid-api", audience: "docid-mfa" });
  if (typeof payload.uid !== "string" || typeof payload.tid !== "string") throw new Error("Token inválido.");
  const dev = payload.dev as { clientId?: unknown; name?: unknown } | undefined;
  return { userId: payload.uid, tenantId: payload.tid,
    ...(dev && typeof dev.clientId === "string" && typeof dev.name === "string" ? { device: { clientId: dev.clientId, name: dev.name } } : {}) };
}

export function verifyToken(token: string): Promise<AuthPayload> {
  return jwtVerify(token, JWT_SECRET, JWT_VERIFY_OPTS).then(({ payload }) => validateAuthPayload(payload));
}

/**
 * Para renovar a sessão: aceita um token já expirado desde que tenha sido emitido há menos de
 * 48 horas (OFFLINE_SESSION_SECONDS). O resto (assinatura, revogação, limite absoluto) continua.
 */
export async function verifyRefreshableToken(token: string, nowSeconds = Math.floor(Date.now() / 1000)): Promise<AuthPayload> {
  const payload = await verifyTokenWithGrace(token, OFFLINE_SESSION_SECONDS);
  if (typeof payload.issuedAt !== "number" || nowSeconds - payload.issuedAt > OFFLINE_SESSION_SECONDS) {
    throw new Error("Sessão expirada: mais de 48 horas sem ligação ao servidor.");
  }
  return payload;
}

export function verifyTokenWithGrace(token: string, graceSeconds = 60): Promise<AuthPayload> {
  return jwtVerify(token, JWT_SECRET, { ...JWT_VERIFY_OPTS, clockTolerance: `${graceSeconds}s` })
    .then(({ payload }) => validateAuthPayload(payload));
}

/* ───────── Sessões revogadas (token roubado, password mudada, utilizador desactivado) ─────────
 * O JWT vale até expirar (ACCESS_TOKEN_SECONDS). Para o cortar antes disso, cada pedido confirma que o
 * utilizador está activo e que o token foi emitido depois de users.tokens_valid_after. A leitura
 * fica em cache AUTH_SESSION_CACHE_MS (10 s) por utilizador; quem muda o estado chama
 * invalidateUserSession() e o efeito é imediato neste processo. */
type SessionState = { isActive: boolean; validAfterSeconds: number };
const sessionCache = new Map<string, { at: number; state: SessionState | null }>();
const sessionCacheMs = () => {
  const v = Number(process.env.AUTH_SESSION_CACHE_MS);
  return Number.isFinite(v) && v >= 0 ? v : 10_000;
};

export function invalidateUserSession(userId?: string) {
  if (userId) sessionCache.delete(userId); else sessionCache.clear();
}

/** Regra pura: o token deixou de valer? */
export function isTokenRevoked(payload: Pick<AuthPayload, "issuedAt">, state: SessionState | null): boolean {
  if (!state || !state.isActive) return true;
  return typeof payload.issuedAt !== "number" || payload.issuedAt < state.validAfterSeconds;
}

async function sessionState(userId: string, tenantId: string): Promise<SessionState | null> {
  const hit = sessionCache.get(userId);
  if (hit && Date.now() - hit.at < sessionCacheMs()) return hit.state;
  const [row] = await withTenant(tenantId, (tx: DB) => tx
    .select({ isActive: users.isActive, tokensValidAfter: users.tokensValidAfter })
    .from(users).where(eq(users.id, userId)).limit(1));
  const state = row ? { isActive: row.isActive, validAfterSeconds: Math.floor(row.tokensValidAfter.getTime() / 1000) } : null;
  sessionCache.set(userId, { at: Date.now(), state });
  return state;
}

/* ───────── Sessões da versão web, por dispositivo ─────────
 * Um token com `did` só vale enquanto o dispositivo estiver ativo e tiver sido emitido depois de
 * devices.tokens_valid_after (desativar o dispositivo = terminar essa sessão). Mesma cache de 10 s. */
type DeviceSessionState = { isActive: boolean; validAfterSeconds: number };
const deviceCache = new Map<string, { at: number; state: DeviceSessionState | null }>();

export function invalidateDeviceSession(deviceId?: string) {
  if (deviceId) deviceCache.delete(deviceId); else deviceCache.clear();
}

/** Regra pura: o token da sessão web deixou de valer por causa do dispositivo? */
export function isDeviceSessionRevoked(payload: Pick<AuthPayload, "issuedAt" | "deviceId">, state: DeviceSessionState | null): boolean {
  if (!payload.deviceId) return false;
  if (!state || !state.isActive) return true;
  return typeof payload.issuedAt !== "number" || payload.issuedAt < state.validAfterSeconds;
}

export async function deviceSessionState(deviceId: string, tenantId: string): Promise<DeviceSessionState | null> {
  const hit = deviceCache.get(deviceId);
  if (hit && Date.now() - hit.at < sessionCacheMs()) return hit.state;
  const [row] = await withTenant(tenantId, (tx: DB) => tx
    .select({ status: devices.status, tokensValidAfter: devices.tokensValidAfter })
    .from(devices).where(eq(devices.id, deviceId)).limit(1));
  const state = row ? { isActive: row.status === "active", validAfterSeconds: Math.floor(row.tokensValidAfter.getTime() / 1000) } : null;
  deviceCache.set(deviceId, { at: Date.now(), state });
  return state;
}

/** Termina todas as sessões do utilizador (os tokens já emitidos deixam de valer). */
export async function revokeUserSessions(tx: DB, userId: string) {
  // +1 s: também corta tokens emitidos neste mesmo segundo (o iat do JWT é em segundos).
  await tx.update(users).set({ tokensValidAfter: new Date(Date.now() + 1000) }).where(eq(users.id, userId));
  invalidateUserSession(userId);
}

export const authMiddleware = new (Elysia as any)()
  .derive({ as: "global" }, async (ctx: any): Promise<{ auth: AuthPayload | null; clientIp: string }> => {
    const { request, headers } = ctx;
    const clientIp = getClientIp(request);

    // Chave da API de integração (did_…): actua em nome de quem a criou.
    const key = apiKeyFromHeaders(headers ?? {});
    if (key) {
      try {
        const k = await resolveApiKey(key);
        if (!k) return { auth: null, clientIp };
        void touchApiKey(k).catch(() => {});
        const roles = await getFreshRoles(k.userId, k.tenantId);
        return { auth: { userId: k.userId, tenantId: k.tenantId, sectorId: k.sectorId, roles, apiKey: { id: k.id, scopes: k.scopes } }, clientIp };
      } catch (err) {
        console.warn("[AUTH] Falha a validar a chave de API:", err instanceof Error ? err.message : err);
        return { auth: null, clientIp };
      }
    }

    const authHeader = headers?.authorization;
    if (!authHeader?.startsWith("Bearer ")) {
      return { auth: null, clientIp };
    }
    let payload: AuthPayload;
    try {
      payload = await verifyTokenWithGrace(authHeader.slice(7));
    } catch (err) {
      console.warn("[AUTH] Token verification failed:", err instanceof Error ? err.message : err);
      return { auth: null, clientIp };
    }
    try {
      if (isTokenRevoked(payload, await sessionState(payload.userId, payload.tenantId))) {
        console.warn("[AUTH] Token revogado (sessão terminada ou utilizador inactivo):", payload.userId);
        return { auth: null, clientIp };
      }
      if (payload.deviceId && isDeviceSessionRevoked(payload, await deviceSessionState(payload.deviceId, payload.tenantId))) {
        console.warn("[AUTH] Sessão web terminada (dispositivo desativado):", payload.deviceId);
        return { auth: null, clientIp };
      }
    } catch (err) {
      // Falha a ler a BD: não terminar a sessão de toda a gente por um erro nosso; o refresh
      // continua a verificar o estado e falha fechado.
      console.warn("[AUTH] Não foi possível confirmar a sessão; pedido permitido:", err instanceof Error ? err.message : err);
    }
    return { auth: payload, clientIp };
  })
  // Uma chave de API só abre a API de integração, nunca o resto da API da app.
  .onBeforeHandle({ as: "global" }, (ctx: any) => {
    if (!ctx.auth?.apiKey) return;
    const path = new URL(ctx.request.url).pathname;
    if (path === "/integrations/v1" || path.startsWith("/integrations/v1/")) return;
    ctx.set.status = 403;
    return { error: { code: "API_KEY_SCOPE", message: "As chaves de API só servem para a API de integração (/integrations/v1)." } };
  });

export function requireAuth() {
  return (app: any) => app
    .guard({
      beforeHandle: (ctx: any) => {
        if (!ctx.auth) {
          ctx.set.status = 401;
          return { error: { code: "UNAUTHORIZED", message: "Autenticação necessária." } };
        }
      },
    });
}

export interface ProviderPayload {
  id: string;
  email: string;
}

const PROVIDER_JWT_VERIFY_OPTS = { issuer: "docid-api", audience: "docid-provider" };

export function signProviderToken(payload: ProviderPayload): Promise<string> {
  return new SignJWT({ ...payload, scope: "provider" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setIssuer("docid-api")
    .setAudience("docid-provider")
    .setExpirationTime("8h")
    .sign(JWT_SECRET);
}

function validateProviderPayload(raw: unknown): ProviderPayload {
  const p = raw as Record<string, unknown>;
  if (p.scope !== "provider" || typeof p.id !== "string" || !p.id || typeof p.email !== "string" || !p.email) {
    throw new Error("Invalid provider token");
  }
  return { id: p.id, email: p.email };
}

const providerMiddleware = new (Elysia as any)()
  .derive({ as: "scoped" }, async (ctx: any): Promise<{ provider: ProviderPayload | null }> => {
    const authHeader = ctx.headers?.authorization;
    if (!authHeader?.startsWith("Bearer ")) return { provider: null };
    try {
      const { payload } = await jwtVerify(authHeader.slice(7), JWT_SECRET, PROVIDER_JWT_VERIFY_OPTS);
      return { provider: validateProviderPayload(payload) };
    } catch (err) {
      console.warn("[AUTH] Provider token verification failed:", err instanceof Error ? err.message : err);
      return { provider: null };
    }
  });

export function requireProvider() {
  return (app: any) => app
    .use(providerMiddleware)
    .guard({
      beforeHandle: (ctx: any) => {
        if (!ctx.provider) {
          ctx.set.status = 401;
          return { error: { code: "UNAUTHORIZED", message: "Autenticação necessária." } };
        }
      },
    });
}

/** Papéis frescos do utilizador.
 *
 * `executor` permite correr dentro de uma transacção aberta passando o `tx`:
 * usar o `db` de raiz aqui roubaria uma segunda conexão ao pool e, com
 * transacções concorrentes iguais ao `max` do pool, bloqueava em deadlock. */
export async function getFreshRoles(userId: string, tenantId: string, executor?: DB): Promise<string[]> {
  const query = (t: DB) => t
    .select({ roleName: roles.name })
    .from(userRoles)
    .innerJoin(roles, eq(userRoles.roleId, roles.id))
    .where(and(
      eq(userRoles.userId, userId),
      or(
        eq(roles.tenantId, tenantId),
        isNull(roles.tenantId), // roles de sistema (tenantId null) aplicam-se a todas as organizações
      ),
    ));
  if (executor) return (await query(executor)).map((r) => r.roleName);
  const rows = await withTenant(tenantId, (tx: DB) => query(tx));
  return rows.map((r) => r.roleName);
}

export function requireRole(...requiredRoles: string[]) {
  return (app: any) => app
    .guard({
      beforeHandle: async (ctx: any) => {
        if (!ctx.auth) {
          ctx.set.status = 401;
          return { error: { code: "UNAUTHORIZED", message: "Autenticação necessária." } };
        }
        const roleNames = await getFreshRoles(ctx.auth.userId, ctx.auth.tenantId);
        if (!requiredRoles.some((r) => roleNames.includes(r))) {
          ctx.set.status = 403;
          return { error: { code: "FORBIDDEN", message: "Permissão insuficiente." } };
        }
      },
    });
}

/** Garante que o utilizador autenticado tem um sector atribuído.
 *
 * - `derive`: busca o sector do utilizador (PK lookup, sem risco cross-tenant)
 *   e expõe `sectorScopeId` no contexto para os handlers consumirem.
 *   Usa `db` directamente (não `withTenant`) porque os hooks Elysia correm
 *   antes do handler e não têm acesso à transacção — seguro porque a query
 *   é `WHERE users.id = ?` (PK única, sem leak entre tenants).
 * - `guard`: nega 401 sem auth, 403 sem sector.
 *
 * Opcionalmente aceita `bypassRoles` — array de nomes de role que passam
 * o guard mesmo sem `sectorId` (ex.: `requireSectorScope({ bypassRoles: ["ORG_ADMIN"] })`). */
export function requireSectorScope(opts?: { bypassRoles?: string[] }) {
  return (app: any) => app
    .derive({ as: "scoped" }, async (ctx: any) => {
      if (!ctx.auth) return {};
      const rows = await withTenant(ctx.auth.tenantId, (tx: DB) => tx
        .select({ sectorId: users.sectorId })
        .from(users)
        .where(eq(users.id, ctx.auth!.userId)));
      return { sectorScopeId: rows[0]?.sectorId ?? null };
    })
    .guard({
      beforeHandle: async (ctx: any) => {
        if (!ctx.auth) {
          ctx.set.status = 401;
          return { error: { code: "UNAUTHORIZED", message: "Autenticação necessária." } };
        }
        if (opts?.bypassRoles?.length) {
          const roleNames = await getFreshRoles(ctx.auth.userId, ctx.auth.tenantId);
          if (opts.bypassRoles.some((r) => roleNames.includes(r))) return;
        }
        if (!ctx.sectorScopeId) {
          ctx.set.status = 403;
          return { error: { code: "FORBIDDEN", message: "Utilizador sem sector atribuído." } };
        }
      },
    });
}
