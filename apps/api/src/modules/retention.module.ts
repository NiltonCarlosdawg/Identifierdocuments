import Elysia from "elysia";
import { Type as t } from "@sinclair/typebox";
import { requireAuth } from "../middleware/auth";
import { withTenant } from "../db/withTenant";
import { safeError } from "../lib/errors";
import {
  createRetentionPolicy, decideRetentionReview, documentRetention, listLegalHolds, listRetentionPolicies,
  listRetentionReviews, placeLegalHold, releaseLegalHold, updateRetentionPolicy,
} from "../services/retention.service";

/** Retenção e legal hold (0054, docs/RETENCAO.md). Só administradores alteram. */
export const retentionModule = new (Elysia as any)()
  .use(requireAuth())

  .get("/retention/policies", async ({ tenantId }: any) =>
    withTenant(tenantId, async (tx) => ({ data: await listRetentionPolicies(tx, tenantId) })),
    { detail: { summary: "Políticas de retenção", tags: ["Retenção"] } })

  .post("/retention/policies", async ({ tenantId, auth, body, set, clientIp }: any) => {
    const r = await withTenant(tenantId, (tx) => createRetentionPolicy(tx, auth!, tenantId, body, clientIp));
    if ("error" in r) { set.status = r.httpStatus; return { error: r.error }; }
    return { data: r };
  }, {
    body: t.Object({
      name: t.String({ minLength: 1, maxLength: 120 }),
      categoryId: t.Optional(t.Union([t.String(), t.Null()])),
      retentionMonths: t.Integer({ minimum: 1, maximum: 600 }),
    }),
    detail: { summary: "Criar política de retenção", tags: ["Retenção"] },
  })

  .patch("/retention/policies/:id", async ({ tenantId, auth, params, body, set, clientIp }: any) => {
    const r = await withTenant(tenantId, (tx) => updateRetentionPolicy(tx, auth!, tenantId, params.id, body, clientIp));
    if ("error" in r) { set.status = r.httpStatus; return { error: r.error }; }
    return { data: r };
  }, {
    params: t.Object({ id: t.String() }),
    body: t.Object({
      name: t.Optional(t.String({ minLength: 1, maxLength: 120 })),
      retentionMonths: t.Optional(t.Integer({ minimum: 1, maximum: 600 })),
      active: t.Optional(t.Boolean()),
    }),
    detail: { summary: "Alterar política de retenção", tags: ["Retenção"] },
  })

  .get("/retention/holds", async ({ tenantId, query }: any) =>
    withTenant(tenantId, async (tx) => ({ data: await listLegalHolds(tx, tenantId, query.all !== "true") })),
    {
      query: t.Object({ all: t.Optional(t.String()) }),
      detail: { summary: "Bloqueios legais", tags: ["Retenção"] },
    })

  .post("/retention/holds", async ({ tenantId, auth, body, set, clientIp }: any) => {
    try {
      const r = await withTenant(tenantId, (tx) => placeLegalHold(tx, auth!, tenantId, body, clientIp));
      if ("error" in r) { set.status = r.httpStatus; return { error: r.error }; }
      return { data: r };
    } catch (err) {
      set.status = 400;
      return { error: { code: "HOLD_ERROR", message: safeError(err) } };
    }
  }, {
    body: t.Object({
      documentId: t.Optional(t.String()),
      identifierId: t.Optional(t.String()),
      // Código do documento ("VL-CTR-2026-0101-001"); a API encontra o identificador.
      identifier: t.Optional(t.String({ maxLength: 60 })),
      reason: t.String({ minLength: 1, maxLength: 500 }),
      caseReference: t.Optional(t.String({ maxLength: 200 })),
    }),
    detail: { summary: "Bloquear um documento ou identificador", tags: ["Retenção"] },
  })

  .post("/retention/holds/:id/release", async ({ tenantId, auth, params, set, clientIp }: any) => {
    const r = await withTenant(tenantId, (tx) => releaseLegalHold(tx, auth!, tenantId, params.id, clientIp));
    if ("error" in r) { set.status = r.httpStatus; return { error: r.error }; }
    return { data: r };
  }, {
    params: t.Object({ id: t.String() }),
    detail: { summary: "Levantar um bloqueio", tags: ["Retenção"] },
  })

  .get("/retention/reviews", async ({ tenantId, query }: any) =>
    withTenant(tenantId, async (tx) => ({ data: await listRetentionReviews(tx, tenantId, query.status === "all" ? "all" : "pending") })),
    {
      query: t.Object({ status: t.Optional(t.String()) }),
      detail: { summary: "Revisões de eliminação", tags: ["Retenção"] },
    })

  .post("/retention/reviews/:id/decide", async ({ tenantId, auth, params, body, set, clientIp }: any) => {
    try {
      const r = await withTenant(tenantId, (tx) => decideRetentionReview(tx, auth!, tenantId, params.id, body, clientIp));
      if ("error" in r) { set.status = r.httpStatus; return { error: r.error }; }
      return { data: r };
    } catch (err) {
      console.error("[RETENTION_ERROR]", err);
      set.status = 400;
      return { error: { code: "RETENTION_ERROR", message: safeError(err) } };
    }
  }, {
    params: t.Object({ id: t.String() }),
    body: t.Object({
      decision: t.Union([t.Literal("keep"), t.Literal("delete")]),
      extendMonths: t.Optional(t.Integer({ minimum: 1, maximum: 600 })),
      notes: t.Optional(t.String({ maxLength: 1000 })),
    }),
    detail: { summary: "Manter ou eliminar um documento", tags: ["Retenção"] },
  })

  .get("/documents/:param/retention", async ({ tenantId, params, set }: any) => {
    const r = await withTenant(tenantId, (tx) => documentRetention(tx, tenantId, params.param));
    if ("error" in r) { set.status = r.httpStatus; return { error: r.error }; }
    return { data: r };
  }, {
    params: t.Object({ param: t.String() }),
    detail: { summary: "Bloqueios e revisões de um documento", tags: ["Retenção"] },
  });
