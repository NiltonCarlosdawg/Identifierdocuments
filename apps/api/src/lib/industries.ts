/**
 * Modelos por setor de atividade (plano 2027, Fase 2). Cada modelo ativa categorias próprias
 * (migração 0047, categories.industry) e sugere departamentos para a organização criar.
 * A lista é um ponto de partida a validar com quem conhece cada setor.
 */
export const INDUSTRY_IDS = ["construcao", "saude", "ensino", "advocacia"] as const;
export type IndustryId = (typeof INDUSTRY_IDS)[number];

export interface IndustryTemplate {
  id: IndustryId;
  name: string;
  /** Departamentos sugeridos (nome e código único na organização). */
  sectors: { name: string; code: string }[];
}

export const INDUSTRIES: Record<IndustryId, IndustryTemplate> = {
  construcao: {
    id: "construcao", name: "Construção",
    sectors: [
      { name: "Direção de Obra", code: "OBR" }, { name: "Compras e Logística", code: "CMP" },
      { name: "Segurança no Trabalho", code: "SEG" }, { name: "Financeiro", code: "FIN" },
      { name: "Recursos Humanos", code: "RH" }, { name: "Jurídico", code: "JUR" },
    ],
  },
  saude: {
    id: "saude", name: "Saúde",
    sectors: [
      { name: "Direção Clínica", code: "DCL" }, { name: "Receção e Atendimento", code: "REC" },
      { name: "Enfermagem", code: "ENF" }, { name: "Laboratório", code: "LAB" },
      { name: "Farmácia", code: "FAR" }, { name: "Financeiro", code: "FIN" },
      { name: "Recursos Humanos", code: "RH" },
    ],
  },
  ensino: {
    id: "ensino", name: "Ensino",
    sectors: [
      { name: "Direção", code: "DIR" }, { name: "Secretaria Escolar", code: "SEC" },
      { name: "Pedagógico", code: "PED" }, { name: "Financeiro", code: "FIN" },
      { name: "Recursos Humanos", code: "RH" },
    ],
  },
  advocacia: {
    id: "advocacia", name: "Advocacia",
    sectors: [
      { name: "Contencioso", code: "CON" }, { name: "Consultoria", code: "CNS" },
      { name: "Secretariado", code: "SCR" }, { name: "Financeiro", code: "FIN" },
    ],
  },
};

export function isIndustryId(v: unknown): v is IndustryId {
  return typeof v === "string" && (INDUSTRY_IDS as readonly string[]).includes(v);
}

/** Departamentos sugeridos que ainda faltam (por código ou nome, sem distinguir maiúsculas). */
export function missingSectors(industries: readonly IndustryId[], existing: { name: string; code: string }[]) {
  const codes = new Set(existing.map(s => s.code.toUpperCase()));
  const names = new Set(existing.map(s => s.name.trim().toLowerCase()));
  const out: { name: string; code: string }[] = [];
  for (const id of industries) {
    for (const s of INDUSTRIES[id].sectors) {
      if (codes.has(s.code) || names.has(s.name.toLowerCase())) continue;
      codes.add(s.code); names.add(s.name.toLowerCase());
      out.push(s);
    }
  }
  return out;
}
