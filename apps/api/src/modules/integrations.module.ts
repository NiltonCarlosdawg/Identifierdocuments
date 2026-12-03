import { requireFeature } from "../middleware/plan";
import Elysia from "elysia";
import { Type as t } from "@sinclair/typebox";
import { eq } from "drizzle-orm";
import { withTenant } from "../db/withTenant";
import { organizations } from "../db/schema";
import { getFreshRoles, requireAuth } from "../middleware/auth";
import { checkRateLimit } from "../middleware/rateLimit";
import { safeError } from "../lib/errors";
import { isTenantAdmin } from "../services/access-decision.service";
import { API_KEY_SCOPES, ApiKeyError, SCOPE_LABELS, createApiKey, listApiKeys, revokeApiKey } from "../services/api-key.service";
import {
  SUAFATURA_TYPES, SuaFaturaError, deleteConnection as deleteSuaFaturaConnection, getConnection as getSuaFaturaConnection,
  handleWebhook as handleSuaFaturaWebhook, saveConnection as saveSuaFaturaConnection, testSavedConnection as testSavedSuaFatura,
} from "../services/suafatura.service";
import { IntegrationError, archiveDocument, availableCategories, findByExternalRef, findByIdentifier, normalizeSystem } from "../services/integration.service";

const err = (set: any, status: number, code: string, message: string) => { set.status = status; return { error: { code, message } }; };

/** Pedido feito com chave e com a permissão pedida (e dentro do limite de 120 pedidos/min). */
async function gate(ctx: any, scope: string) {
  const { auth, set } = ctx;
  if (!auth?.apiKey) return err(set, 401, "UNAUTHORIZED", "Chave de API em falta, inválida ou revogada. Envie-a em Authorization: Bearer did_…");
  if (!auth.apiKey.scopes.includes(scope)) return err(set, 403, "MISSING_SCOPE", `Esta chave não tem a permissão "${scope}".`);
  if (!(await checkRateLimit(`apikey:${auth.apiKey.id}`, 120, 60_000))) {
    set.headers["retry-after"] = "60";
    return err(set, 429, "RATE_LIMITED", "Limite de 120 pedidos por minuto por chave. Tente daqui a 1 minuto.");
  }
  return null;
}

function failure(set: any, e: unknown) {
  if (e instanceof IntegrationError) return err(set, e.status, e.code, e.message);
  return err(set, 400, "INTEGRATION_ERROR", safeError(e as any));
}

const ARCHIVE_BODY = t.Object({
      file: t.Any(),
      categoryId: t.String({ minLength: 1, maxLength: 40 }),
      externalSystem: t.Optional(t.String({ maxLength: 60 })),
      externalRef: t.Optional(t.String({ maxLength: 200 })),
      issuedTo: t.Optional(t.String({ maxLength: 200 })),
      description: t.Optional(t.String({ maxLength: 1000 })),
      counterparty: t.Optional(t.String({ maxLength: 300 })),
      counterpartyNif: t.Optional(t.String({ maxLength: 40 })),
      amount: t.Optional(t.String({ maxLength: 40 })),
      currency: t.Optional(t.String({ maxLength: 3 })),
      validUntil: t.Optional(t.String({ maxLength: 10 })),
      sectorId: t.Optional(t.String({ maxLength: 40 })),
      visibility: t.Optional(t.Union([t.Literal("public"), t.Literal("sector_only")])),
    });

const pgUnique = (e: any) => e?.code === "23505" || e?.cause?.code === "23505";

/**
 * API de integração (v1), para faturadores, ERP, Primavera e automações. Autenticação só por
 * chave de API (`did_…`), criada pelo administrador em Configurações → Integrações.
 * Guia: docs/integracoes.md.
 */
export const integrationsApiModule = new (Elysia as any)({ prefix: "/integrations/v1" })
  .use(requireFeature("integrations"))
  .get("/", async (ctx: any) => {
    const { auth, set, tenantId } = ctx;
    if (!auth?.apiKey) return err(set, 401, "UNAUTHORIZED", "Chave de API em falta, inválida ou revogada. Envie-a em Authorization: Bearer did_…");
    const org = await withTenant(tenantId, (tx) => tx.query.organizations.findFirst({ where: eq(organizations.id, tenantId), columns: { name: true } }));
    return { data: { organization: org?.name ?? null, scopes: auth.apiKey.scopes } };
  }, { detail: { summary: "Testar a chave", tags: ["Integração"] } })

  .get("/categories", async (ctx: any) => {
    const blocked = await gate(ctx, "documents:read"); if (blocked) return blocked;
    return { data: await withTenant(ctx.tenantId, (tx) => availableCategories(tx, ctx.tenantId)) };
  }, { detail: { summary: "Categorias de documentos disponíveis", tags: ["Integração"] } })

  .post("/documents", async (ctx: any) => {
    const blocked = await gate(ctx, "documents:write"); if (blocked) return blocked;
    const { auth, body, set, clientIp, tenantId } = ctx;
    const input = { ...body, file: body.file };
    try {
      const result = await withTenant(tenantId, (tx) => archiveDocument(tx, auth, input, clientIp));
      set.status = result.duplicate ? 200 : 201;
      return { data: result.document, duplicate: result.duplicate };
    } catch (e: any) {
      // Dois pedidos com a mesma referência ao mesmo tempo: o segundo devolve o do primeiro.
      if (pgUnique(e) && body.externalRef) {
        const existing = await withTenant(tenantId, (tx) => findByExternalRef(tx, auth, normalizeSystem(body.externalSystem), String(body.externalRef).trim().replace(/\s+/g, " "), clientIp));
        if (existing) { set.status = 200; return { data: existing, duplicate: true }; }
      }
      return failure(set, e);
    }
  }, {
    body: ARCHIVE_BODY,
    detail: { summary: "Arquivar um documento (gera o identificador)", tags: ["Integração"] },
  })

  .get("/documents", async (ctx: any) => {
    const blocked = await gate(ctx, "documents:read"); if (blocked) return blocked;
    const { auth, query, set, clientIp, tenantId } = ctx;
    const ref = String(query.externalRef ?? "").trim().replace(/\s+/g, " ");
    if (!ref) return err(set, 422, "VALIDATION_ERROR", "Indique externalRef (e, se não for \"api\", externalSystem).");
    const doc = await withTenant(tenantId, (tx) => findByExternalRef(tx, auth, normalizeSystem(query.externalSystem), ref, clientIp));
    return doc ? { data: doc } : err(set, 404, "NOT_FOUND", "Nenhum documento com essa referência externa.");
  }, {
    query: t.Object({ externalRef: t.Optional(t.String({ maxLength: 200 })), externalSystem: t.Optional(t.String({ maxLength: 60 })) }),
    detail: { summary: "Procurar pela referência externa", tags: ["Integração"] },
  })

  .get("/documents/:identifier", async (ctx: any) => {
    const blocked = await gate(ctx, "documents:read"); if (blocked) return blocked;
    const { auth, params, set, clientIp, tenantId } = ctx;
    const doc = await withTenant(tenantId, (tx) => findByIdentifier(tx, auth, params.identifier, clientIp));
    return doc ? { data: doc } : err(set, 404, "NOT_FOUND", "Identificador não encontrado.");
  }, { detail: { summary: "Consultar pelo identificador", tags: ["Integração"] } });

/** Gestão das chaves (sessão normal da app; só o administrador da organização). */
export const integrationKeysModule = new (Elysia as any)({ prefix: "/integrations/keys" })
  .use(requireAuth())
  .use(requireFeature("integrations"))
  .onBeforeHandle(async (ctx: any) => {
    if (!isTenantAdmin(await getFreshRoles(ctx.auth.userId, ctx.auth.tenantId))) {
      return err(ctx.set, 403, "FORBIDDEN", "Só o administrador da organização gere as chaves de API.");
    }
  })
  .get("/", async ({ tenantId }: any) => ({
    data: await withTenant(tenantId, (tx) => listApiKeys(tx, tenantId)),
    scopes: API_KEY_SCOPES.map((id) => ({ id, label: SCOPE_LABELS[id] })),
  }))
  .post("/", async ({ auth, body, set, clientIp, tenantId }: any) => {
    try {
      set.status = 201;
      return { data: await withTenant(tenantId, (tx) => createApiKey(tx, tenantId, auth.userId, body, clientIp)) };
    } catch (e) {
      if (e instanceof ApiKeyError) return err(set, e.status, e.code, e.message);
      return err(set, 400, "API_KEY_ERROR", safeError(e as any));
    }
  }, { body: t.Object({ name: t.String({ maxLength: 120 }), scopes: t.Array(t.String({ maxLength: 40 }), { maxItems: 10 }) }) })
  .delete("/:id", async ({ auth, params, set, clientIp, tenantId }: any) => {
    if (!/^[0-9a-f-]{36}$/i.test(params.id)) return err(set, 404, "NOT_FOUND", "Chave não encontrada.");
    try {
      return { data: await withTenant(tenantId, (tx) => revokeApiKey(tx, tenantId, auth.userId, params.id, clientIp)) };
    } catch (e) {
      if (e instanceof ApiKeyError) return err(set, e.status, e.code, e.message);
      return err(set, 400, "API_KEY_ERROR", safeError(e as any));
    }
  });

/* ───────── SuaFatura (ligação pronta) ───────── */

/** Webhook público: o SuaFatura chama-o; a assinatura HMAC prova que veio dele. */
export const integrationHooksModule = new (Elysia as any)({ prefix: "/integrations/hooks" })
  .post("/suafatura/:token", async ({ params, request, set, clientIp }: any) => {
    if (!(await checkRateLimit(`hook:suafatura:${clientIp}`, 300, 60_000))) { set.status = 429; return { error: "rate limited" }; }
    const raw = await request.text();
    if (raw.length > 1_000_000) { set.status = 413; return { error: "payload too large" }; }
    const out = await handleSuaFaturaWebhook(params.token, raw, {
      signature: request.headers.get("suafatura-signature"),
      eventId: request.headers.get("suafatura-event-id"),
      event: request.headers.get("suafatura-event"),
    });
    set.status = out.status;
    return out.body;
  }, { parse: "none", detail: { hide: true } });

/** Configuração da ligação (administrador da organização). */
export const integrationSuaFaturaModule = new (Elysia as any)({ prefix: "/integrations/suafatura" })
  .use(requireAuth())
  .use(requireFeature("integrations"))
  .onBeforeHandle(async (ctx: any) => {
    if (!isTenantAdmin(await getFreshRoles(ctx.auth.userId, ctx.auth.tenantId))) {
      return err(ctx.set, 403, "FORBIDDEN", "Só o administrador da organização gere as integrações.");
    }
  })
  .get("/", async ({ tenantId }: any) => ({
    data: await withTenant(tenantId, (tx) => getSuaFaturaConnection(tx, tenantId)),
    types: SUAFATURA_TYPES,
  }))
  .put("/", async ({ auth, body, set, clientIp, tenantId }: any) => {
    try {
      return { data: await withTenant(tenantId, (tx) => saveSuaFaturaConnection(tx, tenantId, auth.userId, body, clientIp)) };
    } catch (e) {
      if (e instanceof SuaFaturaError) return err(set, e.status, e.code, e.message);
      return err(set, 400, "INTEGRATION_ERROR", safeError(e as any));
    }
  }, {
    body: t.Object({
      baseUrl: t.String({ maxLength: 300 }),
      apiKey: t.Optional(t.String({ maxLength: 300 })),
      webhookSecret: t.Optional(t.String({ maxLength: 300 })),
      categoryMap: t.Optional(t.Record(t.String({ maxLength: 4 }), t.String({ maxLength: 40 }))),
      enabled: t.Optional(t.Boolean()),
    }),
  })
  .post("/test", async ({ set, tenantId }: any) => {
    try {
      return { data: await withTenant(tenantId, (tx) => testSavedSuaFatura(tx, tenantId)) };
    } catch (e) {
      if (e instanceof SuaFaturaError) return err(set, e.status, e.code, e.message);
      return err(set, 400, "INTEGRATION_ERROR", safeError(e as any));
    }
  })
  .delete("/", async ({ auth, set, clientIp, tenantId }: any) => {
    try {
      return { data: await withTenant(tenantId, (tx) => deleteSuaFaturaConnection(tx, tenantId, auth.userId, clientIp)) };
    } catch (e) {
      if (e instanceof SuaFaturaError) return err(set, e.status, e.code, e.message);
      return err(set, 400, "INTEGRATION_ERROR", safeError(e as any));
    }
  });

/**
 * Importação a partir do computador (pastas vigiadas com importação automática: Primavera e
 * outros programas que só gravam PDFs numa pasta). Sessão normal da app; o documento fica no
 * sector de quem está a usar o computador. Mesmas regras e sem duplicados, como a API v1.
 */
export const integrationImportModule = new (Elysia as any)({ prefix: "/integrations/import" })
  .use(requireAuth())
  .use(requireFeature("integrations"))
  .post("/", async ({ auth, body, set, clientIp, tenantId }: any) => {
    if (!(await checkRateLimit(`import:${auth.userId}`, 120, 60_000))) return err(set, 429, "RATE_LIMITED", "Demasiados ficheiros num minuto. Os restantes seguem a seguir.");
    try {
      const result = await withTenant(tenantId, (tx) => archiveDocument(tx, auth, { ...body, file: body.file }, clientIp));
      set.status = result.duplicate ? 200 : 201;
      return { data: result.document, duplicate: result.duplicate };
    } catch (e: any) {
      if (pgUnique(e) && body.externalRef) {
        const existing = await withTenant(tenantId, (tx) => findByExternalRef(tx, auth, normalizeSystem(body.externalSystem), String(body.externalRef).trim().replace(/\s+/g, " "), clientIp));
        if (existing) { set.status = 200; return { data: existing, duplicate: true }; }
      }
      return failure(set, e);
    }
  }, { body: ARCHIVE_BODY, detail: { summary: "Importar um ficheiro de uma pasta vigiada", tags: ["Integração"] } });
