import type { ReactNode } from "react";
import { Lock } from "lucide-react";
import { PLAN_FEATURE_NAMES, usePlanFeature, usePlanStore, type PlanFeature } from "../stores/planStore";

/** Aviso de funcionalidade fora do plano, com o que fazer a seguir. */
export function PlanLockedNotice({ feature, compact = false }: { feature: PlanFeature; compact?: boolean }) {
  const planName = usePlanStore(s => s.planName);
  const name = PLAN_FEATURE_NAMES[feature];
  if (compact) {
    return (
      <p className="flex items-center gap-1.5 text-xs text-docid-muted" data-testid={`plan-locked-${feature}`}>
        <Lock className="h-3 w-3" /> {name} não está incluído no plano{planName ? ` ${planName}` : ""}.
      </p>
    );
  }
  return (
    <div className="docid-panel mx-auto my-8 max-w-lg space-y-2 p-6 text-center" data-testid={`plan-locked-${feature}`}>
      <Lock className="mx-auto h-6 w-6 text-docid-muted" />
      <h2 className="text-base font-semibold text-docid-text">{name} não está no seu plano</h2>
      <p className="text-sm text-docid-muted">
        O plano{planName ? ` ${planName}` : ""} da sua organização não inclui esta funcionalidade. Um administrador pode mudar de
        plano em Configurações → Organização.
      </p>
    </div>
  );
}

/** Mostra o conteúdo só se o plano incluir a funcionalidade; senão, o aviso. */
export default function PlanGate({ feature, children, compact = false }: { feature: PlanFeature; children: ReactNode; compact?: boolean }) {
  return usePlanFeature(feature) ? <>{children}</> : <PlanLockedNotice feature={feature} compact={compact} />;
}
