import Elysia from "elysia";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { plans } from "../db/schema";
import { PLAN_FEATURE_KEYS, PLAN_FEATURES } from "../lib/plan-features";

// Tabela global: SEM withTenant (plans não é uma tabela de tenant).
export const plansModule = new (Elysia as any)({ prefix: "/plans" })
  .get("/", async () => {
    const rows = await db.select({
      id: plans.id,
      name: plans.name,
      price: plans.price,
      maxUsers: plans.maxUsers,
      monthlyOnlineIdentifiers: plans.monthlyOnlineIdentifiers,
      offlineBudgetPerMachine: plans.offlineBudgetPerMachine,
      monthlyIdentifiersPerUser: plans.monthlyIdentifiersPerUser,
      monthlyEmails: plans.monthlyEmails,
      features: plans.features,
    }).from(plans).where(eq(plans.active, true));
    return { plans: rows, features: PLAN_FEATURE_KEYS.map(key => ({ key, name: PLAN_FEATURES[key].name })) };
  }, {
    detail: { summary: "Planos activos (público)", tags: ["Planos"] },
  });
