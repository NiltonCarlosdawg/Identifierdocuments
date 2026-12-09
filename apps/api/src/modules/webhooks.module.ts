import Elysia from "elysia";
import { Type as t } from "@sinclair/typebox";
import { requireAuth } from "../middleware/auth";
import { withTenant } from "../db/withTenant";
import { safeError } from "../lib/errors";
import {
  WEBHOOK_EVENTS, createWebhookEndpoint, deleteWebhookEndpoint, listWebhookDeliveries,
  listWebhookEndpoints, sendTestWebhook,
} from "../services/webhook.service";

/** Webhooks de saída (0058, docs/WEBHOOKS.md). Ver e gerir: administradores. */
export const webhooksModule = new (Elysia as any)({ prefix: "/webhooks" })
  .use(requireAuth())

  .get("/", async ({ tenantId }: any) =>
    withTenant(tenantId, async (tx) => ({ data: await listWebhookEndpoints(tx, tenantId) })),
    { detail: { summary: "Webhooks da organização", tags: ["Webhooks"] } })

  .get("/events", async () => ({ data: WEBHOOK_EVENTS }),
    { detail: { summary: "Eventos que se podem receber", tags: ["Webhooks"] } })

  .post("/", async ({ tenantId, auth, body, set, clientIp }: any) => {
    try {
      const r = await withTenant(tenantId, (tx) => createWebhookEndpoint(tx, auth!, tenantId, body, clientIp));
      if ("error" in r) { set.status = r.httpStatus; return { error: r.error }; }
      // O segredo mostra-se uma vez: quem recebe precisa dele para confirmar a assinatura.
      return { data: { ...r.endpoint, secret: r.secret } };
    } catch (err) {
      set.status = 400;
      return { error: { code: "WEBHOOK_ERROR", message: safeError(err) } };
    }
  }, {
    body: t.Object({
      url: t.String({ minLength: 8, maxLength: 500 }),
      description: t.Optional(t.String({ maxLength: 200 })),
      events: t.Optional(t.Array(t.String({ maxLength: 60 }), { maxItems: 20 })),
    }),
    detail: { summary: "Criar webhook", tags: ["Webhooks"] },
  })

  .delete("/:id", async ({ tenantId, auth, params, set, clientIp }: any) => {
    const r = await withTenant(tenantId, (tx) => deleteWebhookEndpoint(tx, auth!, tenantId, params.id, clientIp));
    if ("error" in r) { set.status = r.httpStatus; return { error: r.error }; }
    return { data: r };
  }, {
    params: t.Object({ id: t.String() }),
    detail: { summary: "Apagar um webhook", tags: ["Webhooks"] },
  })

  .post("/:id/test", async ({ tenantId, auth, params, set }: any) => {
    const r = await withTenant(tenantId, (tx) => sendTestWebhook(tx, auth!, tenantId, params.id));
    if ("error" in r) { set.status = r.httpStatus; return { error: r.error }; }
    return { data: r };
  }, {
    params: t.Object({ id: t.String() }),
    detail: { summary: "Enviar um POST de teste", tags: ["Webhooks"] },
  })

  .get("/deliveries", async ({ tenantId, query }: any) =>
    withTenant(tenantId, async (tx) => ({ data: await listWebhookDeliveries(tx, tenantId, Number(query.limit ?? 20)) })),
    {
      query: t.Object({ limit: t.Optional(t.String()) }),
      detail: { summary: "Últimas entregas", tags: ["Webhooks"] },
    });
