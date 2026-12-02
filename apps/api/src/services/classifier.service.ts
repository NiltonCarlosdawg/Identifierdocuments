import { createHash } from "node:crypto";

/**
 * Fornecedor de IA (API compatível com OpenAI). KAMBA_AI_* tem prioridade; GROQ_API_KEY
 * continua a funcionar como antes (mesmo URL e modelo por defeito).
 */
export function aiConfig() {
  const baseUrl = (process.env.KAMBA_AI_BASE_URL || "https://api.groq.com/openai/v1").replace(/\/+$/, "");
  const model = process.env.KAMBA_AI_MODEL || "llama-3.3-70b-versatile";
  return {
    apiKey: process.env.KAMBA_AI_API_KEY || process.env.GROQ_API_KEY || "",
    url: `${baseUrl}/chat/completions`,
    model,
    // Modelos de raciocínio (gpt-oss): pensam antes de responder; com pouco orçamento de
    // tokens a resposta vinha vazia. Raciocínio "low" chega para escolher uma categoria.
    reasoning: /gpt-oss/i.test(model),
  };
}

const SYSTEM_PROMPT = `Classifique o documento empresarial abaixo numa das 45 categorias do sistema DocID.
Responda APENAS com um JSON: { "categoryId": "XXX", "confidence": 0.0-1.0, "reasoning": "curta justificação" }

Categorias disponíveis (formato: ID — Nome [Grupo]):
PROP — Proposta Comercial [Comercial]
FAT — Factura [Comercial]
REC — Recibo [Comercial]
NOT — Nota de Crédito [Comercial]
NDB — Nota de Débito [Comercial]
ORD — Ordem de Compra [Comercial]
GUE — Guia de Entrega / Remessa [Comercial]
COT — Cotação [Comercial]
REL — Relatório Financeiro [Financeiro]
EXT — Extracto de Conta [Financeiro]
ORC — Orçamento Interno [Financeiro]
AUT — Autorização de Pagamento [Financeiro]
TRF — Comprovativo de Transferência [Financeiro]
CTR — Contrato de Trabalho [RH]
TER — Termo de Rescisão [RH]
FLC — Folha de Salário [RH]
DEC — Declaração de Vínculo [RH]
MAP — Mapa de Férias [RH]
ADM — Admissão de Colaborador [RH]
CPS — Contrato de Prestação de Serviços [Jurídico]
CPF — Contrato de Parceria / Fornecimento [Jurídico]
NDA — Acordo de Confidencialidade [Jurídico]
SLA — Acordo de Nível de Serviço [Jurídico]
MOU — Memorando de Entendimento [Jurídico]
POW — Procuração [Jurídico]
ACO — Acordo de Colaboração [Jurídico]
LIC — Contrato de Licenciamento [Jurídico]
CLA — Contrato de Locação / Arrendamento [Jurídico]
GAR — Carta de Garantia [Jurídico]
TIT — Título Executivo / Livrança [Jurídico]
ATA — Acta de Reunião [Administrativo]
MEM — Memorando Interno [Administrativo]
CIR — Circular [Administrativo]
REQ — Requisição Interna [Administrativo]
POL — Política / Regulamento Interno [Administrativo]
PRO — Procedimento Operacional [Administrativo]
DEL — Despacho / Deliberação [Administrativo]
ESP — Especificação Técnica [Técnico]
MAN — Manual de Utilização [Técnico]
REP — Relatório Técnico [Técnico]
TAS — Termo de Aceitação / Entrega [Técnico]
PLN — Plano de Projecto [Técnico]

Exemplos de classificação:

1) Nome do ficheiro: FACTURA_2025-04-12.pdf
   Conteúdo: "FACTURA Nº FT/2025/0412. Cliente: Empresa XYZ, NIF 503123456. Descrição: Serviços de consultoria, 40h x 50 EUR = 2.000,00 EUR. IVA 23% = 460,00 EUR. Total a pagar: 2.460,00 EUR. Validade: 30 dias."
   Resposta: { "categoryId": "FAT", "confidence": 0.99, "reasoning": "Documento com estrutura clássica de factura: número, cliente, linhas com valores e IVA, total a pagar." }

2) Nome do ficheiro: ATA_REUNIAO_MENSAL.docx
   Conteúdo: "Acta da reunião de 03/02/2026. Presentes: José, Maria e Ana. Ordem de trabalhos: 1. Aprovação do orçamento do trimestre; 2. Estatuto de obras do novo armazém. Deliberou-se aprovar o ponto 1 por unanimidade."
   Resposta: { "categoryId": "ATA", "confidence": 0.96, "reasoning": "Texto é uma acta de reunião: participantes, ordem de trabalhos e deliberações." }

3) Nome do ficheiro: Contrato_Jorge_Santos.pdf
   Conteúdo: "CONTRATO DE TRABALHO. Ao abrigo do Código do Trabalho, a empresa recruta Jorge Santos, NIF 502987654, para as funções de Técnico de Informática. Período experimental de 6 meses. Salário base mensal de 1.250,00 EUR."
   Resposta: { "categoryId": "CTR", "confidence": 0.98, "reasoning": "Contrato de trabalho individual com funções, período experimental e salário, ao abrigo do Código do Trabalho." }

Classifique o documento seguinte seguindo o mesmo formato. Responda APENAS com o JSON, sem texto adicional.`;

export interface ClassificationResult {
  categoryId: string;
  confidence: number;
  reasoning: string;
}

// Lista derivada dos IDs anunciados no SYSTEM_PROMPT acima. Mantém-se em sincronia
// manual com esse texto — se adicionares/removeres categorias ali, actualiza aqui
// também (idealmente isto viria da tabela `categories` da BD; deixei como constante
// simples para não introduzir uma dependência de DB neste ficheiro sem confirmar
// que é desejado).
const VALID_CATEGORY_IDS = new Set([
  "PROP", "FAT", "REC", "NOT", "NDB", "ORD", "GUE", "COT",
  "REL", "EXT", "ORC", "AUT", "TRF",
  "CTR", "TER", "FLC", "DEC", "MAP", "ADM",
  "CPS", "CPF", "NDA", "SLA", "MOU", "POW", "ACO", "LIC", "CLA", "GAR", "TIT",
  "ATA", "MEM", "CIR", "REQ", "POL", "PRO", "DEL",
  "ESP", "MAN", "REP", "TAS", "PLN",
]);

/** Acrescenta à lista do prompt as categorias do setor da organização (antes dos exemplos). */
export function withExtraCategories(prompt: string, extra: { id: string; name: string; group: string }[]): string {
  const lines = extra.map(c => `${c.id} — ${c.name} [${c.group}]`).join("\n");
  return prompt.replace("\n\nExemplos de classificação:", `\n${lines}\n\nExemplos de classificação:`);
}

export const CLASSIFIER_CACHE_TTL_SECONDS = 24 * 60 * 60;

export function classifierCacheKey(tenantId: string, text: string, filename?: string): string {
  const payload = `${filename ?? ""}\n${text.slice(0, 4000)}`;
  const hash = createHash("sha256").update(payload).digest("hex");
  return `classifier:${tenantId}:hash:${hash}`;
}

export function cacheableClassification(result: ClassificationResult): boolean {
  return result.categoryId !== "UNKNOWN" && result.confidence > 0;
}

export function parseCachedClassification(raw: string): ClassificationResult | null {
  try {
    const parsed = JSON.parse(raw) as ClassificationResult;
    if (typeof parsed?.categoryId !== "string" || parsed.categoryId === "UNKNOWN") return null;
    if (typeof parsed.confidence !== "number") return null;
    return {
      categoryId: parsed.categoryId,
      confidence: parsed.confidence,
      reasoning: typeof parsed.reasoning === "string" ? parsed.reasoning : "",
    };
  } catch {
    return null;
  }
}

/** `extraCategories`: as categorias dos setores de atividade da organização (modelos por setor, 0047). */
export async function suggestCategory(text: string, filename?: string, extraCategories: { id: string; name: string; group: string }[] = []): Promise<ClassificationResult> {
  const { apiKey, url, model, reasoning } = aiConfig();
  const enabled = process.env.CLASSIFIER_ENABLED === "true";
  if (!apiKey || !enabled) {
    return {
      categoryId: "UNKNOWN",
      confidence: 0,
      reasoning: !apiKey ? "KAMBA_AI_API_KEY não configurada." : "Classificador IA desativado. Active CLASSIFIER_ENABLED=true nas variáveis de ambiente.",
    };
  }

  const userContent = filename
    ? `Nome do ficheiro: ${filename}\n\nConteúdo do documento:\n${text.slice(0, 4000)}`
    : `Conteúdo do documento:\n${text.slice(0, 4000)}`;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 15_000);
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: "system", content: extraCategories.length ? withExtraCategories(SYSTEM_PROMPT, extraCategories) : SYSTEM_PROMPT },
        { role: "user", content: userContent },
      ],
      temperature: 0.1,
      // CORREÇÃO: 200 tokens é uma margem apertada para { categoryId, confidence,
      // reasoning } — um "reasoning" um pouco mais longo pode cortar o JSON a meio e
      // partir o JSON.parse abaixo. Aumentado para dar folga sem custo relevante.
      max_tokens: reasoning ? 1500 : 300,
      ...(reasoning ? { reasoning_effort: "low" } : {}),
    }),
    signal: controller.signal,
  });
  clearTimeout(timeoutId);

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Erro do fornecedor de IA (${res.status}): ${err.slice(0, 300)}`);
  }

  const data = await res.json() as any;
  const content = data.choices?.[0]?.message?.content;
  if (!content) throw new Error("Resposta vazia do fornecedor de IA.");

  const jsonMatch = content.match(/\{[\s\S]*\}/);
  if (!jsonMatch) throw new Error("Formato inesperado do fornecedor de IA.");

  // CORREÇÃO: antes fazia-se `JSON.parse(...)` e devolvia-se directamente o resultado,
  // confiando cegamente em (a) o parse não rebentar com uma resposta truncada/malformada
  // e (b) o categoryId devolvido pela IA corresponder de facto a uma categoria real do
  // sistema. Uma alucinação do modelo (ex.: inventar "FATU" em vez de "FAT") passava
  // directamente para o resto da aplicação, que só descobriria o problema mais tarde
  // ao tentar usar esse categoryId (ex.: em generateIdentifier, que lançaria erro só
  // nesse ponto). Agora validamos aqui e devolvemos um resultado seguro em caso de
  // parse inválido ou categoria desconhecida.
  let parsed: any;
  try {
    parsed = JSON.parse(jsonMatch[0]);
  } catch {
    return { categoryId: "UNKNOWN", confidence: 0, reasoning: "Resposta da IA não era JSON válido." };
  }

  const categoryId = typeof parsed.categoryId === "string" ? parsed.categoryId.toUpperCase().trim() : "";
  if (!VALID_CATEGORY_IDS.has(categoryId) && !extraCategories.some(c => c.id === categoryId)) {
    return { categoryId: "UNKNOWN", confidence: 0, reasoning: `IA sugeriu categoria desconhecida ("${parsed.categoryId ?? "?"}").` };
  }

  const confidence = typeof parsed.confidence === "number" && parsed.confidence >= 0 && parsed.confidence <= 1
    ? parsed.confidence
    : 0;

  return {
    categoryId,
    confidence,
    reasoning: typeof parsed.reasoning === "string" ? parsed.reasoning : "",
  };
}