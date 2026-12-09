import Elysia from "elysia";
import { Type as t } from "@sinclair/typebox";
import { requireAuth, getFreshRoles } from "../middleware/auth";
import { checkRateLimit } from "../middleware/rateLimit";
import { withTenant } from "../db/withTenant";
import { safeError } from "../lib/errors";
import { getClientIp } from "../lib/ip";
import { monthlyReport, reportToCsv } from "../services/reports.service";

/** Relatórios mensais (P1 nº 13, docs/RELATORIOS.md). Só administradores. */
export const reportsModule = new (Elysia as any)({ prefix: "/reports" })
  .use(requireAuth())

  .get("/monthly", async ({ tenantId, auth, query, set }: any) => {
    const roles = await getFreshRoles(auth!.userId, tenantId);
    if (!roles.includes("ORG_ADMIN")) {
      set.status = 403;
      return { error: { code: "FORBIDDEN", message: "Só um administrador vê os relatórios da organização." } };
    }
    try {
      return { data: await withTenant(tenantId, (tx) => monthlyReport(tx, tenantId, query.month)) };
    } catch (err) {
      set.status = 500;
      return { error: { code: "REPORT_ERROR", message: safeError(err) } };
    }
  }, {
    query: t.Object({ month: t.Optional(t.String({ maxLength: 7 })) }),
    detail: { summary: "Relatório do mês", tags: ["Relatórios"] },
  })

  .get("/monthly.csv", async ({ tenantId, auth, query, set, request }: any) => {
    const roles = await getFreshRoles(auth!.userId, tenantId);
    if (!roles.includes("ORG_ADMIN")) {
      set.status = 403;
      return { error: { code: "FORBIDDEN", message: "Só um administrador exporta os relatórios." } };
    }
    if (!(await checkRateLimit(`reports:csv:${getClientIp(request)}:${tenantId}`, 10, 3_600_000))) {
      set.status = 429;
      return { error: { code: "RATE_LIMITED", message: "Demasiadas exportações. Tente daqui a uma hora." } };
    }
    try {
      const report = await withTenant(tenantId, (tx) => monthlyReport(tx, tenantId, query.month));
      set.headers["Content-Type"] = "text/csv; charset=utf-8";
      set.headers["Content-Disposition"] = `attachment; filename="relatorio-${report.month}.csv"`;
      // BOM: o Excel em Windows abre os acentos certos.
      return new Response(`\uFEFF${reportToCsv(report)}`);
    } catch (err) {
      set.status = 500;
      return { error: { code: "REPORT_ERROR", message: safeError(err) } };
    }
  }, {
    query: t.Object({ month: t.Optional(t.String({ maxLength: 7 })) }),
    detail: { summary: "Relatório do mês em CSV", tags: ["Relatórios"] },
  });
