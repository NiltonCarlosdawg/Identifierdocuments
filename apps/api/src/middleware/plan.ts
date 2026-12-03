import type { PlanFeature } from "../lib/plan-features";
import { checkPlanFeature } from "../services/subscription.service";

/**
 * Recusa (403 PLAN_FEATURE_LOCKED) quando o plano da organização não inclui a funcionalidade.
 * Vai depois de requireAuth (ou da autenticação por chave): sem sessão deixa passar, para o
 * guard de autenticação responder 401.
 */
export function requireFeature(feature: PlanFeature) {
  return (app: any) => app
    .guard({
      beforeHandle: async (ctx: any) => {
        const tenantId = ctx.auth?.tenantId;
        if (!tenantId) return;
        const locked = await checkPlanFeature(tenantId, feature);
        if (locked) {
          ctx.set.status = 403;
          return { error: locked };
        }
      },
    });
}
