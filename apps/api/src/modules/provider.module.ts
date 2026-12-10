import Elysia from "elysia";
import { Type as t } from "@sinclair/typebox";
import { desc, eq, sql } from "drizzle-orm";
// O painel lê cross-tenant: pool com app.auth_lookup ligado (ver db/index.ts).
import { lookupDb as db } from "../db";
import { withTenant } from "../db/withTenant";
import { organizations, orders, plans, providerUsers, users } from "../db/schema";
import { cleanFeatures, PLAN_FEATURE_KEYS, PLAN_FEATURES } from "../lib/plan-features";
import { verifyPassword } from "../lib/password";
import { signProviderToken, requireProvider } from "../middleware/auth";
import { checkRateLimit } from "../middleware/rateLimit";
import { getClientIp } from "../lib/ip";
import { approveOrder, OrderError, rejectOrder, orderDisplayName } from "../services/order.service";
import { getSubscriptionContext } from "../services/subscription.service";
import { findOrgByLicense, getTenantLicense, legacyLicenseState, LicenseUpdateError, updateLicense } from "../services/license.service";

/** Suspender/reactivar a partir da lista de organizações: é a mesma licença do separador Licenças. */
async function changeTenantStatus(
  tenantId: string,
  status: "active" | "suspended",
  action: "tenant.suspend" | "tenant.reactivate",
  providerUserId: string,
  ip?: string | null,
) {
  await withTenant(tenantId, (tx) => updateLicense(tx, tenantId, { status }, { by: { providerUserId, action }, ip }));
  const { status: subscription } = await getSubscriptionContext(tenantId);
  return { id: tenantId, status: subscription };
}

const planFields = {
  name: t.String({ minLength: 1 }),
  price: t.Integer({ minimum: 0 }),
  maxUsers: t.Integer({ minimum: 1 }),
  monthlyOnlineIdentifiers: t.Integer({ minimum: 1 }),
  offlineBudgetPerMachine: t.Integer({ minimum: 1 }),
  /** Funcionalidades incluídas (lib/plan-features.ts); chaves desconhecidas são ignoradas. */
  features: t.Optional(t.Array(t.String({ maxLength: 40 }), { maxItems: 50 })),
  /** Identificadores por utilizador e por mês; null = sem limite por utilizador. */
  monthlyIdentifiersPerUser: t.Optional(t.Union([t.Integer({ minimum: 1 }), t.Null()])),
  /** E-mails por mês da organização; null = sem limite. */
  monthlyEmails: t.Optional(t.Union([t.Integer({ minimum: 1 }), t.Null()])),
};

/** Campos do plano a gravar, a partir do corpo validado por planFields. */
function planValues(body: any) {
  const { name, price, maxUsers, monthlyOnlineIdentifiers, offlineBudgetPerMachine, features, monthlyIdentifiersPerUser, monthlyEmails } = body;
  return {
    name, price, maxUsers, monthlyOnlineIdentifiers, offlineBudgetPerMachine,
    ...(features === undefined ? {} : { features: cleanFeatures(features) }),
    ...(monthlyIdentifiersPerUser === undefined ? {} : { monthlyIdentifiersPerUser }),
    ...(monthlyEmails === undefined ? {} : { monthlyEmails }),
  };
}

export const providerModule = new (Elysia as any)({ prefix: "/provider" })

  // O onError global do index é ignorado em erros de validação de body.
  .onError(({ code, set }: any) => {
    if (code === "VALIDATION") {
      set.status = 422;
      return { error: { code: "VALIDATION_ERROR", message: "Dados inválidos." } };
    }
  })

  .post("/login", async (ctx: any) => {
    const { body, request, set } = ctx;
    if (!(await checkRateLimit(`provider-login:${getClientIp(request)}:${body.email}`))) {
      set.status = 429;
      return { error: { code: "RATE_LIMITED", message: "Muitas tentativas. Tente novamente em 1 minuto." } };
    }
    const [user] = await db.select().from(providerUsers)
      .where(eq(providerUsers.email, body.email)).limit(1);
    if (!user || !user.isActive || !(await verifyPassword(body.password, user.passwordHash))) {
      set.status = 401;
      return { error: { code: "PROVIDER_INVALID_CREDENTIALS", message: "Credenciais inválidas." } };
    }
    return { token: await signProviderToken({ id: user.id, email: user.email }) };
  }, {
    body: t.Object({
      email: t.String({ format: "email" }),
      password: t.String({ minLength: 6 }),
    }),
    detail: { summary: "Login do painel", tags: ["Painel"] },
  })

  // Tabela global: SEM withTenant (plans não é uma tabela de tenant).
  .use(requireProvider())

  .get("/plans", async () => {
    const rows = await db.select().from(plans);
    return { plans: rows };
  }, {
    detail: { summary: "Listar planos", tags: ["Painel"] },
  })

  .get("/plan-features", () => ({
    data: PLAN_FEATURE_KEYS.map(key => ({ key, ...PLAN_FEATURES[key] })),
  }), { detail: { summary: "Funcionalidades que um plano pode incluir", tags: ["Painel"] } })

  .post("/plans", async ({ body }: any) => {
    // Plano novo: começa só com o básico, a não ser que se escolham funcionalidades.
    const [created] = await db.insert(plans).values({
      features: [],
      ...planValues(body),
      isFree: false,
      active: true,
    }).returning();
    return created;
  }, {
    body: t.Object(planFields),
    detail: { summary: "Criar plano", tags: ["Painel"] },
  })

  .put("/plans/:id", async ({ params, body, set }: any) => {
    const [plan] = await db.select().from(plans).where(eq(plans.id, params.id)).limit(1);
    if (!plan) {
      set.status = 404;
      return { error: { code: "NOT_FOUND", message: "Plano não encontrado." } };
    }
    // O plano gratuito (o básico) pode ser ajustado, mas continua gratuito e activo: é para ele
    // que vão as organizações novas e as que deixam de pagar.
    const { active } = body;
    if (plan.isFree && (active === false || body.price !== 0)) {
      set.status = 403;
      return { error: { code: "FREE_PLAN_IMMUTABLE", message: "O plano gratuito tem de continuar activo e com preço 0." } };
    }
    const [updated] = await db.update(plans).set({
      ...planValues(body),
      ...(active === undefined ? {} : { active }),
    }).where(eq(plans.id, params.id)).returning();
    return updated;
  }, {
    params: t.Object({ id: t.String() }),
    body: t.Object({ ...planFields, active: t.Optional(t.Boolean()) }),
    detail: { summary: "Editar plano", tags: ["Painel"] },
  })

  .get("/orders", async () => {
    // Tabelas globais: SEM withTenant.
    // leftJoin: pedidos de clientes novos ainda não têm organização.
    const rows = await db.select({
      order: orders,
      orgName: organizations.name,
      planName: plans.name,
    }).from(orders)
      .leftJoin(organizations, eq(orders.tenantId, organizations.id))
      .innerJoin(plans, eq(orders.planId, plans.id))
      .orderBy(desc(orders.createdAt));
    return rows.map(({ order, orgName, planName }) => ({
      ...order,
      tenantName: orderDisplayName(orgName, order.companyName),
      isNewCustomer: order.tenantId === null,
      planName,
    }));
  }, { detail: { summary: "Listar pedidos", tags: ["Painel"] } })

  .post("/orders/:id/approve", async (ctx: any) => {
    try {
      return await approveOrder(ctx.params.id, ctx.provider.id, getClientIp(ctx.request));
    } catch (err) {
      if (err instanceof OrderError) {
        ctx.set.status = err.status;
        return { error: { code: err.code, message: err.message } };
      }
      throw err;
    }
  }, {
    params: t.Object({ id: t.String() }),
    detail: { summary: "Aprovar pedido", tags: ["Painel"] },
  })

  .post("/orders/:id/reject", async (ctx: any) => {
    try {
      return await rejectOrder(ctx.params.id, ctx.provider.id, ctx.body.reason, getClientIp(ctx.request));
    } catch (err) {
      if (err instanceof OrderError) {
        ctx.set.status = err.status;
        return { error: { code: err.code, message: err.message } };
      }
      throw err;
    }
  }, {
    params: t.Object({ id: t.String() }),
    body: t.Object({ reason: t.String({ minLength: 1 }) }),
    detail: { summary: "Rejeitar pedido", tags: ["Painel"] },
  })

  .get("/tenants", async () => {
    // Leitura cross-tenant pelo pool de lookup (app.auth_lookup), sem depender de BYPASSRLS.
    const rows = await db.select({
      id: organizations.id,
      name: organizations.name,
      slug: organizations.slug,
      planName: plans.name,
      expiresAt: organizations.licenseValidUntil,
      userCount: sql<number>`(select count(*)::int from ${users} where ${users.tenantId} = ${organizations.id})`,
    }).from(organizations)
      .innerJoin(plans, eq(organizations.planId, plans.id))
      .orderBy(desc(organizations.createdAt));

    // getSubscriptionContext devolve o status derivado (paid vencido => expired).
    return Promise.all(rows.map(async (row) => {
      const { status } = await getSubscriptionContext(row.id);
      return { ...row, status };
    }));
  }, { detail: { summary: "Listar tenants", tags: ["Painel"] } })

  .get("/licenses", async () => {
    const orgs = await db.select({ id: organizations.id, name: organizations.name }).from(organizations)
      .orderBy(desc(organizations.createdAt));
    return Promise.all(orgs.map(async (org) => {
      const info = await getTenantLicense(org.id, { fresh: true });
      return {
        tenantId: org.id,
        tenantName: org.name,
        licenseNumber: info?.licenseNumber || null,
        state: info ? legacyLicenseState(info) : "none",
        status: info ? (info.state === "suspended" ? "suspended" : info.isTrial ? "trial" : "active") : null,
        maxUsers: info?.maxUsers ?? null,
        validUntil: info?.validUntil ?? null,
        planName: info?.plan || null,
        activeUsers: info?.activeUsers ?? 0,
      };
    }));
  }, { detail: { summary: "Listar licenças", tags: ["Painel"] } })

  .patch("/licenses/:number", async (ctx: any) => {
    const tenantId = await findOrgByLicense(ctx.params.number);
    if (!tenantId) {
      ctx.set.status = 404;
      return { error: { code: "NOT_FOUND", message: "Licença não encontrada." } };
    }
    const b = ctx.body;
    try {
      await withTenant(tenantId, (tx) => updateLicense(tx, tenantId, {
        ...(b.status !== undefined ? { status: b.status } : {}),
        ...(b.maxUsers !== undefined ? { maxUsers: b.maxUsers } : {}),
        ...(b.validUntil !== undefined ? { validUntil: b.validUntil ? new Date(b.validUntil) : null } : {}),
        ...(b.extendDays !== undefined ? { extendDays: b.extendDays } : {}),
      }, { by: { providerUserId: ctx.provider.id }, ip: getClientIp(ctx.request) }));
    } catch (err: any) {
      ctx.set.status = 400;
      return { error: { code: "LICENSE_UPDATE_ERROR", message: err instanceof LicenseUpdateError ? err.message : "Não foi possível alterar a licença." } };
    }
    return { updated: true };
  }, {
    params: t.Object({ number: t.String({ maxLength: 64 }) }),
    body: t.Object({
      status: t.Optional(t.Union([t.Literal("active"), t.Literal("suspended")])),
      maxUsers: t.Optional(t.Union([t.Integer({ minimum: 1 }), t.Null()])),
      validUntil: t.Optional(t.Union([t.String({ format: "date-time" }), t.Null()])),
      extendDays: t.Optional(t.Integer({ minimum: 1, maximum: 3660 })),
    }),
    detail: { summary: "Gerir licença", tags: ["Painel"] },
  })

  .post("/tenants/:id/suspend", async (ctx: any) => {
    const tenantId = ctx.params.id;
    const [org] = await db.select({ id: organizations.id }).from(organizations)
      .where(eq(organizations.id, tenantId)).limit(1);
    if (!org) {
      ctx.set.status = 404;
      return { error: { code: "NOT_FOUND", message: "Organização não encontrada." } };
    }
    return changeTenantStatus(tenantId, "suspended", "tenant.suspend", ctx.provider.id, getClientIp(ctx.request));
  }, {
    params: t.Object({ id: t.String() }),
    detail: { summary: "Suspender tenant", tags: ["Painel"] },
  })

  .post("/tenants/:id/reactivate", async (ctx: any) => {
    const tenantId = ctx.params.id;
    const [org] = await db.select({ id: organizations.id }).from(organizations)
      .where(eq(organizations.id, tenantId)).limit(1);
    if (!org) {
      ctx.set.status = 404;
      return { error: { code: "NOT_FOUND", message: "Organização não encontrada." } };
    }
    return changeTenantStatus(tenantId, "active", "tenant.reactivate", ctx.provider.id, getClientIp(ctx.request));
  }, {
    params: t.Object({ id: t.String() }),
    detail: { summary: "Reativar tenant", tags: ["Painel"] },
  });
