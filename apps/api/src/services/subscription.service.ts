import type { DB } from "../db";
import { db } from "../db";
import { withTenant } from "../db/withTenant";
import { identifiers, organizations, plans, users } from "../db/schema";
import { and, eq, gte, sql } from "drizzle-orm";
import { PLAN_FEATURE_LOCKED, type PlanFeature } from "../lib/plan-features";
import { computeLicenseState, type LicenseState } from "./license.service";

/**
 * Limites do plano (utilizadores, identificadores por mês, números offline). O estado vem da
 * licença (license.service): em tolerância tudo funciona; expirada ou suspensa, só consulta.
 */
export type LimitError = { code: string; message: string };

export type SubscriptionStatus = "free" | "paid" | "expired" | "suspended";

const SUBSCRIPTION_RESTRICTED: LimitError = {
  code: "SUBSCRIPTION_RESTRICTED",
  message: "A licença expirou ou está suspensa. Contacte o administrador.",
};

export class SubscriptionError extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}

/** Executa no tenant quando não há transacção aberta (RLS exige app.current_tenant). */
async function inTenant<T>(tenantId: string, executor: DB | undefined, query: (t: DB) => Promise<T>): Promise<T> {
  return executor ? query(executor) : withTenant(tenantId, (tx) => query(tx));
}

/** Estado comercial derivado da licença: suspensa/expirada primeiro, depois o tipo de plano. */
export function subscriptionStatusOf(state: LicenseState, plan: { isFree: boolean }): SubscriptionStatus {
  if (state === "suspended") return "suspended";
  if (state === "expired") return "expired";
  return plan.isFree ? "free" : "paid";
}

export async function getSubscriptionContext(
  tenantId: string,
  executor?: DB,
): Promise<{
  org: typeof organizations.$inferSelect;
  plan: typeof plans.$inferSelect;
  status: SubscriptionStatus;
  licenseState: LicenseState;
  /** Limite efectivo: o da licença ou, sem ele, o do plano. */
  maxUsers: number;
}> {
  return inTenant(tenantId, executor, async (t) => {
    const [row] = await t.select({ org: organizations, plan: plans })
      .from(organizations)
      .innerJoin(plans, eq(organizations.planId, plans.id))
      .where(eq(organizations.id, tenantId))
      .limit(1);
    if (!row) throw new Error("Organização não encontrada.");
    const { state } = computeLicenseState(row.org);
    return {
      ...row,
      status: subscriptionStatusOf(state, row.plan),
      licenseState: state,
      maxUsers: row.org.licenseMaxUsers ?? row.plan.maxUsers,
    };
  });
}

export async function getFreePlan(executor?: DB): Promise<typeof plans.$inferSelect> {
  const [plan] = await (executor ?? db).select().from(plans)
    .where(eq(plans.isFree, true))
    .limit(1);
  if (!plan) throw new Error("Não foi possível iniciar a renovação. Contacte o suporte.");
  return plan;
}

export async function checkUserLimit(tenantId: string, executor?: DB): Promise<LimitError | null> {
  return inTenant(tenantId, executor, async (t) => {
    const { status, maxUsers } = await getSubscriptionContext(tenantId, t);
    if (status === "expired" || status === "suspended") return SUBSCRIPTION_RESTRICTED;
    // Mesma contagem do trigger LIC01: só utilizadores activos.
    const [row] = await t.select({ n: sql<number>`count(*)::int` })
      .from(users)
      .where(and(eq(users.tenantId, tenantId), eq(users.isActive, true)));
    return row.n >= maxUsers
      ? {
        code: "SUBSCRIPTION_USER_LIMIT",
        message: "O limite de utilizadores do seu plano foi atingido. Actualize o plano para convidar mais utilizadores.",
      }
      : null;
  });
}

/**
 * Teto mensal de identificadores digitais: o da organização e, quando o plano o define e é
 * indicado `userId`, o de cada utilizador (só na geração manual; as integrações e a fila
 * offline contam apenas para o teto da organização).
 */
export async function checkIdentifierQuota(tenantId: string, executor?: DB, isAdmin = false, userId?: string): Promise<LimitError | null> {
  return inTenant(tenantId, executor, async (t) => {
    const { plan, status } = await getSubscriptionContext(tenantId, t);
    // Admin pode continuar em tenant expirado; só o teto mensal se aplica.
    if (!isAdmin && (status === "expired" || status === "suspended")) return SUBSCRIPTION_RESTRICTED;
    const [row] = await t.select({ n: sql<number>`count(*)::int` })
      .from(identifiers)
      .where(and(
        eq(identifiers.tenantId, tenantId),
        eq(identifiers.origin, "digital"),
        gte(identifiers.createdAt, sql`date_trunc('month', now())`),
      ));
    if (row.n >= plan.monthlyOnlineIdentifiers) {
      return {
        code: "IDENTIFIER_QUOTA_EXCEEDED",
        message: "O limite mensal de identificadores do seu plano foi atingido. Actualize o plano para continuar.",
      };
    }
    const perUser = plan.monthlyIdentifiersPerUser;
    if (userId && perUser != null) {
      const [mine] = await t.select({ n: sql<number>`count(*)::int` })
        .from(identifiers)
        .where(and(
          eq(identifiers.tenantId, tenantId),
          eq(identifiers.createdBy, userId),
          eq(identifiers.origin, "digital"),
          gte(identifiers.createdAt, sql`date_trunc('month', now())`),
        ));
      if (mine.n >= perUser) {
        return {
          code: "IDENTIFIER_USER_QUOTA_EXCEEDED",
          message: `Já gerou os ${perUser} identificadores que o plano permite a cada utilizador este mês. Actualize o plano para continuar.`,
        };
      }
    }
    return null;
  });
}

/** null se o plano da organização inclui a funcionalidade; senão, o erro a devolver (403). */
export async function checkPlanFeature(tenantId: string, feature: PlanFeature, executor?: DB): Promise<LimitError | null> {
  const { plan } = await getSubscriptionContext(tenantId, executor);
  return (plan.features ?? []).includes(feature) ? null : PLAN_FEATURE_LOCKED(feature);
}

export async function getTenantContactEmail(tenantId: string, executor?: DB): Promise<string | null> {
  return inTenant(tenantId, executor, async (t) => {
    const [row] = await t.select({ email: users.email })
      .from(users)
      .where(eq(users.tenantId, tenantId))
      .orderBy(users.createdAt)
      .limit(1);
    return row?.email ?? null;
  });
}
