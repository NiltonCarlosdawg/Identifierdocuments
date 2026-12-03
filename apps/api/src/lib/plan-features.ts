/**
 * Funcionalidades que cada plano pode incluir ou não (construtor de planos do painel admin).
 * O que não está aqui é básico e está em todos os planos: identificadores, documentos, QR,
 * pesquisa, categorias, sectores, painel, aprovações (a partilha entre sectores e os pedidos de
 * acesso dependem delas), pastas vigiadas sem importação automática.
 *
 * Acrescentar uma chave aqui não a tira a ninguém: os planos só a têm quando a provedora a
 * liga no painel (a migração 0052 ligou as que existiam a todos os planos).
 */
export const PLAN_FEATURES = {
  assistant: { name: "Assistente de IA", description: "Conversa com o assistente e resumos dos documentos." },
  integrations: { name: "Integrações", description: "API e chaves de integração, ligação ao SuaFatura e importação automática das pastas (Primavera)." },
  whatsapp: { name: "WhatsApp", description: "Avisos e consultas pelo WhatsApp." },
  audit: { name: "Registo de auditoria", description: "Histórico de quem fez o quê, para consulta e exportação." },
} as const;

export type PlanFeature = keyof typeof PLAN_FEATURES;

export const PLAN_FEATURE_KEYS = Object.keys(PLAN_FEATURES) as PlanFeature[];

export function isPlanFeature(key: string): key is PlanFeature {
  return Object.prototype.hasOwnProperty.call(PLAN_FEATURES, key);
}

/** Só as chaves conhecidas, sem repetidos e pela ordem do catálogo. */
export function cleanFeatures(keys: readonly string[]): PlanFeature[] {
  const set = new Set(keys);
  return PLAN_FEATURE_KEYS.filter(k => set.has(k));
}

export const PLAN_FEATURE_LOCKED = (feature: PlanFeature) => ({
  code: "PLAN_FEATURE_LOCKED",
  message: `${PLAN_FEATURES[feature].name} não está incluído no plano da sua organização. Mude de plano para usar esta funcionalidade.`,
});
