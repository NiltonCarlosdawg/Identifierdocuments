import { create } from "zustand";
import { api } from "../../infrastructure/di/container";

/** Funcionalidades que dependem do plano (igual a apps/api/src/lib/plan-features.ts). */
export type PlanFeature = "assistant" | "integrations" | "whatsapp" | "audit";

export const PLAN_FEATURE_NAMES: Record<PlanFeature, string> = {
  assistant: "Assistente de IA",
  integrations: "Integrações",
  whatsapp: "WhatsApp",
  audit: "Registo de auditoria",
};

interface PlanLimits { maxUsers: number; monthlyIdentifiers: number; monthlyIdentifiersPerUser: number | null }

interface PlanState {
  /** null = ainda não se sabe (sem ligação, ou uma API antiga): nada fica trancado. */
  features: PlanFeature[] | null;
  planName: string | null;
  limits: PlanLimits | null;
  load: () => Promise<void>;
  reset: () => void;
}

export const usePlanStore = create<PlanState>((set) => ({
  features: null,
  planName: null,
  limits: null,
  load: async () => {
    try {
      const r = await api.get<{ data: { subscription?: { planName?: string; features?: PlanFeature[]; limits?: PlanLimits } } }>("/tenants/me");
      const sub = r.data.subscription;
      set({ features: Array.isArray(sub?.features) ? sub!.features : null, planName: sub?.planName ?? null, limits: sub?.limits ?? null });
    } catch {
      /* mantém o que se sabia: sem ligação não se tranca nada de novo */
    }
  },
  reset: () => set({ features: null, planName: null, limits: null }),
}));

/** O plano inclui a funcionalidade? Enquanto não se sabe, sim (a API decide no fim). */
export function planHas(features: PlanFeature[] | null, feature: PlanFeature): boolean {
  return features === null || features.includes(feature);
}

export function usePlanFeature(feature: PlanFeature): boolean {
  return usePlanStore(s => planHas(s.features, feature));
}
