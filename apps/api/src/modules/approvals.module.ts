import Elysia from "elysia";
import { Type as t } from "@sinclair/typebox";
import { approvals } from "../db/schema";
import { eq, and } from "drizzle-orm";
import { withTenant } from "../db/withTenant";
import { requireAuth, getFreshRoles } from "../middleware/auth";
import { safeError } from "../lib/errors";
import { withIdempotency } from "../lib/idempotency";
import { canSeeApproval } from "../services/access-decision.service";
import { forwardApproval, listApprovers, resolveApproval } from "../services/approval.service";

export const approvalsModule = new (Elysia as any)({ prefix: "/approvals" })
  .use(requireAuth())

  .get("/", async (ctx: any) => {
    const { tenantId, auth, query } = ctx;
    return withTenant(tenantId, async (tx) => {
      const roleNames = await getFreshRoles(auth!.userId, auth!.tenantId, tx);
      const conditions = [eq(approvals.tenantId, tenantId)];
      if (query.status) conditions.push(eq(approvals.status, query.status as any));
      if (query.sectorId) conditions.push(eq(approvals.sectorId, query.sectorId));

      const rows = await tx.query.approvals.findMany({
        where: and(...conditions),
        with: { document: { with: { identifier: true } }, sector: true, supervisor: true },
        orderBy: (a) => [a.requestedAt],
      });
      return { data: rows.filter((row: any) => canSeeApproval(roleNames, auth!.userId, row)) };
    });
  }, {
    query: t.Object({
      status: t.Optional(t.String()),
      sectorId: t.Optional(t.String()),
    }),
    detail: { summary: "Listar aprovações", tags: ["Aprovações"] },
  })

  .get("/:id", async (ctx: any) => {
    const { tenantId, auth, params, set } = ctx;
    return withTenant(tenantId, async (tx) => {
      const approval = await tx.query.approvals.findFirst({
        where: and(eq(approvals.id, params.id), eq(approvals.tenantId, tenantId)),
        with: { document: { with: { identifier: true } }, sector: true, supervisor: true },
      });
      if (!approval) { set.status = 404; return { error: { code: "NOT_FOUND", message: "Aprovação não encontrada." } }; }

      const roleNames = await getFreshRoles(auth!.userId, auth!.tenantId, tx);
      if (!canSeeApproval(roleNames, auth!.userId, approval)) {
        set.status = 403;
        return { error: { code: "FORBIDDEN", message: "Sem permissão para ver esta aprovação." } };
      }

      return { data: approval };
    });
  }, {
    params: t.Object({ id: t.String() }),
    detail: { summary: "Detalhe da aprovação", tags: ["Aprovações"] },
  })

  .patch("/:id", async ({ tenantId, auth, params, body, set, headers, clientIp }) => {
    try {
      return await withTenant(tenantId, async (tx) => {
        return await withIdempotency(tx, tenantId, headers["idempotency-key"], async () => {
          const r = await resolveApproval(tx, auth!, tenantId, params.id, body.status, body.notes, clientIp);
          if ("error" in r) { set.status = r.httpStatus; return { error: r.error }; }
          return { data: r.data };
        });
      });
    } catch (err: any) {
      set.status = 400;
      return { error: { code: "APPROVAL_ERROR", message: safeError(err) } };
    }
  }, {
    params: t.Object({ id: t.String() }),
    body: t.Object({
      status: t.Union([t.Literal("approved"), t.Literal("rejected")]),
      notes: t.Optional(t.String()),
    }),
    detail: { summary: "Aprovar ou rejeitar", tags: ["Aprovações"] },
  })

  // Quem pode receber um pedido encaminhado (supervisores e administradores).
  .get("/approvers", async ({ tenantId }: any) => withTenant(tenantId, async (tx) => ({ data: await listApprovers(tx, tenantId) })),
    { detail: { summary: "Quem pode decidir aprovações", tags: ["Aprovações"] } })

  // Decidir vários pedidos de uma vez: cada um na sua transação (um que falhe não desfaz os outros).
  .post("/batch", async ({ tenantId, auth, body, clientIp }: any) => {
    const results: { id: string; ok: boolean; error?: string }[] = [];
    for (const id of [...new Set(body.ids as string[])]) {
      try {
        const r = await withTenant(tenantId, (tx) => resolveApproval(tx, auth!, tenantId, id, body.status, body.notes, clientIp));
        results.push("error" in r ? { id, ok: false, error: r.error.message } : { id, ok: true });
      } catch (err) {
        results.push({ id, ok: false, error: safeError(err) });
      }
    }
    return { data: { results, done: results.filter(r => r.ok).length, failed: results.filter(r => !r.ok).length } };
  }, {
    body: t.Object({
      ids: t.Array(t.String(), { minItems: 1, maxItems: 50 }),
      status: t.Union([t.Literal("approved"), t.Literal("rejected")]),
      notes: t.Optional(t.String({ maxLength: 1000 })),
    }),
    detail: { summary: "Aprovar ou rejeitar vários", tags: ["Aprovações"] },
  })

  // Encaminhar um pedido pendente (ausência, férias).
  .post("/:id/forward", async ({ tenantId, auth, params, body, set, clientIp }: any) => {
    try {
      const r = await withTenant(tenantId, (tx) => forwardApproval(tx, auth!, tenantId, params.id, body.userId, clientIp));
      if ("error" in r) { set.status = r.httpStatus; return { error: r.error }; }
      return { data: r.data };
    } catch (err) {
      set.status = 400;
      return { error: { code: "APPROVAL_ERROR", message: safeError(err) } };
    }
  }, {
    params: t.Object({ id: t.String() }),
    body: t.Object({ userId: t.String() }),
    detail: { summary: "Encaminhar um pedido para outra pessoa decidir", tags: ["Aprovações"] },
  });
