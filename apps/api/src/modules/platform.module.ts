import { createHash, timingSafeEqual } from "node:crypto";
import Elysia from "elysia";
import { Type as t } from "@sinclair/typebox";
import { eq, sql } from "drizzle-orm";
import { db } from "../db";
import { withTenant } from "../db/withTenant";
import { plans } from "../db/schema";
import { checkRateLimit } from "../middleware/rateLimit";
import { getClientIp } from "../lib/ip";
import { safeError } from "../lib/errors";
import { computeLicenseState, findOrgByLicense, LicenseUpdateError, updateLicense } from "../services/license.service";
import { getServiceStatus, readLogTail, recordAction, requestRestart, setMaintenance } from "../services/monitoring.service";

/**
 * Gestão de licenças pela plataforma (Mil Vendas / Verano Labs), não pelas organizações.
 *
 * Autenticação: cabeçalho `x-platform-admin-token` igual a PLATFORM_ADMIN_TOKEN
 * (mínimo 32 caracteres). Sem esta variável, os endpoints ficam desligados.
 * As leituras entre tenants usam funções SECURITY DEFINER (migração 0025); as
 * alterações correm dentro de withTenant(organização) com app.license_admin = 'on',
 * o único caminho que o trigger da BD aceita.
 */

const MIN_TOKEN = 32;
const digest = (s: string) => createHash("sha256").update(s).digest();

function tokenOk(provided: string | null): boolean {
  const expected = process.env.PLATFORM_ADMIN_TOKEN;
  if (!expected || expected.length < MIN_TOKEN || !provided) return false;
  return timingSafeEqual(digest(provided), digest(expected));
}

// O db.execute do Drizzle devolve as datas como texto (não como Date).
type LicenseRow = {
  id: string; name: string; slug: string; license_number: string; license_issued_at: string; plan: string;
  license_valid_until: string | null; license_max_users: number | null; license_status: string;
  active_users: number; created_at: string;
};

const toDate = (v: string | Date | null) => (v == null ? null : new Date(v));

function present(r: LicenseRow) {
  const s = computeLicenseState({ licenseValidUntil: toDate(r.license_valid_until), licenseStatus: r.license_status });
  return {
    organizationId: r.id,
    name: r.name,
    slug: r.slug,
    licenseNumber: r.license_number,
    licenseIssuedAt: r.license_issued_at,
    plan: r.plan,
    status: r.license_status,
    state: s.state,
    canWrite: s.canWrite,
    validUntil: r.license_valid_until,
    graceUntil: s.graceUntil,
    daysLeft: s.daysLeft,
    maxUsers: r.license_max_users,
    activeUsers: r.active_users,
    createdAt: r.created_at,
  };
}

async function listAll(): Promise<LicenseRow[]> {
  return (await db.execute(sql`SELECT * FROM platform_list_licenses()`)) as unknown as LicenseRow[];
}

export const platformModule = new (Elysia as any)({ prefix: "/platform" })
  .onBeforeHandle(async ({ request, set }: any) => {
    if (!process.env.PLATFORM_ADMIN_TOKEN || process.env.PLATFORM_ADMIN_TOKEN.length < MIN_TOKEN) {
      set.status = 404;
      return { error: { code: "NOT_FOUND", message: "Rota não encontrada." } };
    }
    const ip = getClientIp(request);
    if (!tokenOk(request.headers.get("x-platform-admin-token"))) {
      // Só as tentativas falhadas contam para o limite.
      if (!(await checkRateLimit(`platform-auth-fail:${ip}`, 10, 15 * 60_000))) {
        set.status = 429;
        return { error: { code: "RATE_LIMITED", message: "Demasiadas tentativas." } };
      }
      set.status = 401;
      return { error: { code: "UNAUTHORIZED", message: "Token da plataforma inválido." } };
    }
  })

  .get("/status", async ({ set }: any) => {
    try {
      return { data: await getServiceStatus() };
    } catch (err: any) {
      set.status = 500;
      return { error: { code: "STATUS_ERROR", message: safeError(err) } };
    }
  }, { detail: { summary: "Estado do serviço: disponibilidade, incidentes, reinícios e métricas", tags: ["Plataforma"] } })

  // Acções (BACKLOG 15.3): só com o token da plataforma, e cada uma fica registada.
  .post("/service/restart", async ({ request }: any) => {
    await requestRestart(`IP ${getClientIp(request)}`);
    return { data: { requested: true, message: "O watchdog reinicia a API no próximo minuto." } };
  }, { detail: { summary: "Pedir ao watchdog que reinicie a API", tags: ["Plataforma"] } })

  .post("/service/maintenance", async ({ body, request }: any) => {
    const until = await setMaintenance(body.minutes, `IP ${getClientIp(request)}`);
    return { data: { maintenanceUntil: until } };
  }, {
    body: t.Object({ minutes: t.Integer({ minimum: 0, maximum: 24 * 60 }) }),
    detail: { summary: "Ligar (minutos > 0) ou desligar (0) a manutenção: silencia os alertas", tags: ["Plataforma"] },
  })

  .get("/service/log", async ({ query, request, set }: any) => {
    try {
      const tail = await readLogTail(Number(query.lines) || 200);
      await recordAction(`log consultado (IP ${getClientIp(request)})`);
      return { data: tail };
    } catch (err: any) {
      set.status = 404;
      return { error: { code: "LOG_NOT_FOUND", message: "Log da API não encontrado." } };
    }
  }, {
    query: t.Object({ lines: t.Optional(t.String()) }),
    detail: { summary: "Últimas linhas do log da API", tags: ["Plataforma"] },
  })

  .get("/licenses", async ({ query }: any) => {
    let rows = (await listAll()).map(present);
    if (query.state) rows = rows.filter((r) => r.state === query.state);
    if (query.q) {
      const q = String(query.q).toLowerCase();
      rows = rows.filter((r) => r.name.toLowerCase().includes(q) || r.slug.includes(q) || r.licenseNumber.toLowerCase().includes(q));
    }
    return { data: rows, meta: { total: rows.length } };
  }, {
    query: t.Object({
      q: t.Optional(t.String()),
      state: t.Optional(t.Union([t.Literal("active"), t.Literal("grace"), t.Literal("expired"), t.Literal("suspended")])),
    }),
    detail: { summary: "Listar licenças de todas as organizações", tags: ["Plataforma"] },
  })

  .get("/licenses/:licenseNumber", async ({ params, set }: any) => {
    const orgId = await findOrgByLicense(params.licenseNumber);
    const row = orgId ? (await listAll()).find((r) => r.id === orgId) : undefined;
    if (!row) { set.status = 404; return { error: { code: "NOT_FOUND", message: "Licença não encontrada." } }; }
    return { data: present(row) };
  }, {
    params: t.Object({ licenseNumber: t.String({ maxLength: 64 }) }),
    detail: { summary: "Consultar uma licença", tags: ["Plataforma"] },
  })

  .patch("/licenses/:licenseNumber", async ({ params, body, set, request }: any) => {
    const orgId = await findOrgByLicense(params.licenseNumber);
    if (body.validUntil !== undefined && body.extendDays !== undefined) {
      set.status = 422; return { error: { code: "VALIDATION_ERROR", message: "Use validUntil OU extendDays, não os dois." } };
    }
    let validUntil: Date | null | undefined;
    if (body.validUntil === null) validUntil = null;
    else if (typeof body.validUntil === "string") {
      validUntil = new Date(body.validUntil);
      if (Number.isNaN(validUntil.getTime())) { set.status = 422; return { error: { code: "VALIDATION_ERROR", message: "validUntil inválido (use AAAA-MM-DD)." } }; }
    }

    if (!orgId) { set.status = 404; return { error: { code: "NOT_FOUND", message: "Licença não encontrada." } }; }

    try {
      await withTenant(orgId, async (tx) => {
        let planId: string | undefined;
        if (body.plan !== undefined) {
          const plan = await tx.query.plans.findFirst({ where: eq(plans.name, body.plan) });
          if (!plan) throw new LicenseUpdateError(`Plano "${body.plan}" não existe.`);
          planId = plan.id;
        }
        await updateLicense(tx, orgId, {
          ...(planId !== undefined ? { planId } : {}),
          ...(body.maxUsers !== undefined ? { maxUsers: body.maxUsers } : {}),
          ...(body.status !== undefined ? { status: body.status } : {}),
          ...(validUntil !== undefined ? { validUntil } : {}),
          ...(body.extendDays !== undefined ? { extendDays: body.extendDays } : {}),
        }, { by: { source: "platform" }, ip: getClientIp(request) });
      });
    } catch (err: any) {
      set.status = 400;
      const msg = err instanceof LicenseUpdateError ? err.message : safeError(err);
      return { error: { code: "LICENSE_UPDATE_ERROR", message: msg } };
    }
    const row = (await listAll()).find((r) => r.id === orgId)!;
    return { data: present(row) };
  }, {
    params: t.Object({ licenseNumber: t.String({ maxLength: 64 }) }),
    body: t.Object({
      plan: t.Optional(t.String({ minLength: 2, maxLength: 40 })),
      validUntil: t.Optional(t.Union([t.String(), t.Null()])),
      extendDays: t.Optional(t.Integer({ minimum: 1, maximum: 3660 })),
      maxUsers: t.Optional(t.Union([t.Integer({ minimum: 1, maximum: 100000 }), t.Null()])),
      status: t.Optional(t.Union([t.Literal("active"), t.Literal("suspended")])),
    }),
    detail: { summary: "Renovar, mudar plano/limite ou suspender uma licença", tags: ["Plataforma"] },
  });
