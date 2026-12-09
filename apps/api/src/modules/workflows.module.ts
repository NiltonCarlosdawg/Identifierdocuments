import Elysia from "elysia";
import { Type as t } from "@sinclair/typebox";
import { requireAuth } from "../middleware/auth";
import { withTenant } from "../db/withTenant";
import { safeError } from "../lib/errors";
import {
  createWorkflowTemplate, decideWorkflow, deleteWorkflowTemplate, listDocumentWorkflows, listWorkflowTemplates,
  pendingWorkflows, runWorkflowEscalation, startWorkflow, updateWorkflowTemplate,
} from "../services/workflow.service";

/** Fluxos de aprovação configuráveis (0057, docs/FLUXOS.md). */
export const workflowsModule = new (Elysia as any)({ prefix: "/workflows" })
  .use(requireAuth())

  .get("/templates", async ({ tenantId }: any) =>
    withTenant(tenantId, async (tx) => ({ data: await listWorkflowTemplates(tx, tenantId) })),
    { detail: { summary: "Modelos de fluxo", tags: ["Fluxos"] } })

  .post("/templates", async ({ tenantId, auth, body, set, clientIp }: any) => {
    const r = await withTenant(tenantId, (tx) => createWorkflowTemplate(tx, auth!, tenantId, body, clientIp));
    if ("error" in r) { set.status = r.httpStatus; return { error: r.error }; }
    return { data: r };
  }, {
    body: t.Object({
      name: t.String({ minLength: 1, maxLength: 120 }),
      categoryId: t.Optional(t.Union([t.String(), t.Null()])),
      steps: t.Array(t.Object({
        name: t.String({ minLength: 1, maxLength: 120 }),
        approverRole: t.Optional(t.Union([t.Literal("ORG_ADMIN"), t.Literal("SECTOR_SUPERVISOR")])),
        approverUserId: t.Optional(t.String()),
        dueDays: t.Optional(t.Integer({ minimum: 1, maximum: 365 })),
      }), { minItems: 1, maxItems: 10 }),
    }),
    detail: { summary: "Criar modelo de fluxo", tags: ["Fluxos"] },
  })

  .patch("/templates/:id", async ({ tenantId, auth, params, body, set, clientIp }: any) => {
    const r = await withTenant(tenantId, (tx) => updateWorkflowTemplate(tx, auth!, tenantId, params.id, body, clientIp));
    if ("error" in r) { set.status = r.httpStatus; return { error: r.error }; }
    return { data: r };
  }, {
    params: t.Object({ id: t.String() }),
    body: t.Object({
      name: t.Optional(t.String({ minLength: 1, maxLength: 120 })),
      active: t.Optional(t.Boolean()),
    }),
    detail: { summary: "Alterar modelo de fluxo", tags: ["Fluxos"] },
  })

  .delete("/templates/:id", async ({ tenantId, auth, params, set, clientIp }: any) => {
    const r = await withTenant(tenantId, (tx) => deleteWorkflowTemplate(tx, auth!, tenantId, params.id, clientIp));
    if ("error" in r) { set.status = r.httpStatus; return { error: r.error }; }
    return { data: r };
  }, {
    params: t.Object({ id: t.String() }),
    detail: { summary: "Apagar modelo de fluxo", tags: ["Fluxos"] },
  })

  .post("/escalate", async ({ tenantId, set }: any) => {
    try {
      const n = await runWorkflowEscalation(new Date(), tenantId);
      return { data: { notified: n } };
    } catch (err) {
      set.status = 400;
      return { error: { code: "WORKFLOW_ERROR", message: safeError(err) } };
    }
  }, { detail: { summary: "Escalonar fluxos em atraso", tags: ["Fluxos"] } })

  .get("/pending", async ({ tenantId, auth }: any) =>
    withTenant(tenantId, async (tx) => ({ data: await pendingWorkflows(tx, auth!, tenantId) })),
    { detail: { summary: "Fluxos à minha espera", tags: ["Fluxos"] } })

  .post("/:id/decide", async ({ tenantId, auth, params, body, set, clientIp }: any) => {
    try {
      const r = await withTenant(tenantId, (tx) => decideWorkflow(tx, auth!, tenantId, params.id, body, clientIp));
      if ("error" in r) { set.status = r.httpStatus; return { error: r.error }; }
      return { data: r };
    } catch (err) {
      set.status = 400;
      return { error: { code: "WORKFLOW_ERROR", message: safeError(err) } };
    }
  }, {
    params: t.Object({ id: t.String() }),
    body: t.Object({
      decision: t.Union([t.Literal("approved"), t.Literal("rejected")]),
      notes: t.Optional(t.String({ maxLength: 1000 })),
    }),
    detail: { summary: "Aprovar ou recusar a etapa actual", tags: ["Fluxos"] },
  })

  .get("/documents/:id", async ({ tenantId, params }: any) =>
    withTenant(tenantId, async (tx) => ({ data: await listDocumentWorkflows(tx, tenantId, params.id) })),
    { params: t.Object({ id: t.String() }), detail: { summary: "Fluxos de um documento", tags: ["Fluxos"] } })

  .post("/documents/:id", async ({ tenantId, auth, params, body, set, clientIp }: any) => {
    const r = await withTenant(tenantId, (tx) => startWorkflow(tx, auth!, tenantId, params.id, body, clientIp));
    if ("error" in r) { set.status = r.httpStatus; return { error: r.error }; }
    return { data: r };
  }, {
    params: t.Object({ id: t.String() }),
    body: t.Object({ templateId: t.String(), title: t.Optional(t.String({ maxLength: 200 })) }),
    detail: { summary: "Iniciar um fluxo num documento", tags: ["Fluxos"] },
  });
