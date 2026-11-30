/**
 * Assistente: perguntas sobre os documentos, com respostas que citam as fontes.
 *
 * 1. Procura (sempre no servidor): as palavras da pergunta no texto dos documentos (OCR ou
 *    extraído) e nos dados (identificador, tipo, outra parte, NIF, ficheiro); perguntas sobre
 *    prazos ("expira", "validade", "vence") trazem também os documentos com validade.
 * 2. Permissões: só entram documentos que a pessoa pode abrir (as regras da lista de documentos).
 *    O que ela não pode ver nunca chega à IA nem à resposta.
 * 3. IA (Groq), só se a organização o permitir (`ai_document_text`): responde só com os
 *    documentos enviados e cita-os como [1], [2]; citações a documentos que não foram enviados
 *    são retiradas. Sem IA, a resposta é a lista dos documentos encontrados.
 */
import { and, eq, inArray, ne } from "drizzle-orm";
import type { DB } from "../db";
import { auditLogs, categories, documents, documentVersions, identifiers, organizations } from "../db/schema";
import type { AuthPayload } from "../middleware/auth";
import { getFreshRoles } from "../middleware/auth";
import { isTenantAdmin } from "./access-decision.service";
import { getSharedDocIds } from "./identifier.service";
import { normalizeSearch } from "./attachment.service";
import { findTextMatches } from "./document-text.service";
import { aiConfig } from "./classifier.service";
import { amountText, todayIn } from "./identifier-fields.service";
import { logger } from "../lib/logger";

export const MAX_SOURCES = 8;
const SNIPPET = 700;

const STOPWORDS = new Set(("a o as os um uma uns umas de do da dos das em no na nos nas num numa para pra por pelo pela pelos pelas com sem e ou "
  + "que quais qual quando onde como quem quanto quantos quantas porque este esta estes estas esse essa esses essas isso isto aquele aquela "
  + "ano anos mes meses dia dias hoje meu minha meus minhas nosso nossa nossos nossas ha tem temos tenho ser sao foi era existe existem "
  + "documento documentos ficheiro ficheiros sobre ja ainda mais menos muito todos todas algum alguma alguns algumas me mim lhe lista listar "
  + "mostra mostrar diz dizer ver preciso quero gostaria saber favor").split(" "));

const EXPIRY_RE = /expir|validade|vence|vencimento|caduc|renova|prazo/;

/**
 * Raiz simples para procurar: plurais ("contratos" → "contrato", "facturas" → "factura",
 * "declaracoes" → "declaracao", sem acentos como o índice). A procura no texto já é
 * por prefixo.
 */
export function stem(w: string): string {
  if (w.length > 5 && w.endsWith("oes")) return `${w.slice(0, -3)}ao`;
  if (w.length > 4 && w.endsWith("s")) return w.slice(0, -1);
  return w;
}

/** Palavras com significado na pergunta (sem acentos, sem palavras vazias). */
export function questionWords(q: string): string[] {
  return [...new Set(normalizeSearch(q).split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !STOPWORDS.has(w)).map(stem))].slice(0, 10);
}

export interface Source {
  n: number;
  documentId: string;
  identifier: string;
  categoryName: string | null;
  counterparty: string | null;
  counterpartyNif: string | null;
  amount: string | null;
  currency: string | null;
  validUntil: string | null;
  filename: string | null;
  createdAt: string;
  snippet: string;
}

/** Excerto do texto à volta da primeira palavra encontrada (ou o início). */
export function snippetFor(text: string, words: string[]): string {
  if (!text) return "";
  const hay = normalizeSearch(text);
  let at = -1;
  for (const w of words) { const i = hay.indexOf(w); if (i >= 0 && (at < 0 || i < at)) at = i; }
  const start = Math.max(0, at < 0 ? 0 : at - 200);
  return text.slice(start, start + SNIPPET).replace(/\s+/g, " ").trim();
}

/** Documentos que respondem à pergunta e que a pessoa pode abrir, do mais relevante para o menos. */
export async function retrieve(tx: DB, auth: AuthPayload, question: string): Promise<Source[]> {
  const words = questionWords(question);
  const wantsExpiry = EXPIRY_RE.test(normalizeSearch(question));
  if (!words.length && !wantsExpiry) return [];

  const rows = await tx.select({
    documentId: documents.id, uploadedBy: documents.uploadedBy, createdAt: documents.createdAt,
    identifier: identifiers.identifier, visibility: identifiers.visibility, sectorId: identifiers.sectorId,
    counterparty: identifiers.counterparty, counterpartyNif: identifiers.counterpartyNif, amount: identifiers.amount,
    currency: identifiers.currency, validUntil: identifiers.validUntil, issuedTo: identifiers.issuedTo,
    categoryName: categories.name, categoryId: categories.id, filename: documentVersions.filename,
  }).from(documents)
    .innerJoin(identifiers, eq(identifiers.id, documents.identifierId))
    .leftJoin(categories, eq(categories.id, identifiers.categoryId))
    .leftJoin(documentVersions, and(eq(documentVersions.documentId, documents.id), eq(documentVersions.isCurrent, true)))
    .where(and(eq(documents.tenantId, auth.tenantId), eq(documents.kind, "primary"), ne(identifiers.status, "cancelled")));
  if (!rows.length) return [];

  const isAdmin = isTenantAdmin(await getFreshRoles(auth.userId, auth.tenantId, tx));
  const shared = isAdmin ? new Set<string>() : await getSharedDocIds(tx, auth);
  const visible = rows.filter((r) => isAdmin || r.uploadedBy === auth.userId || (r.visibility ?? "public") === "public"
    || (r.sectorId != null && r.sectorId === auth.sectorId) || shared.has(r.documentId));

  const hits = words.length ? await findTextMatches(tx, words) : new Map<string, Set<string>>();
  const scored = visible.map((r) => {
    const meta = normalizeSearch([r.identifier, r.categoryName, r.categoryId, r.counterparty, r.counterpartyNif, r.issuedTo, r.filename].filter(Boolean).join(" "));
    let score = 0;
    for (const w of words) {
      if (meta.includes(w)) score += 2; // nos dados conta mais que no texto
      else if (hits.get(w)?.has(r.documentId)) score += 1;
    }
    if (wantsExpiry && r.validUntil) score += 1.5;
    return { r, score };
  }).filter((x) => x.score > 0);
  // Mais relevantes primeiro; nos empates, a validade mais próxima e depois o mais recente.
  scored.sort((a, b) => b.score - a.score
    || (a.r.validUntil ?? "9999").localeCompare(b.r.validUntil ?? "9999")
    || b.r.createdAt.getTime() - a.r.createdAt.getTime());
  const top = scored.slice(0, MAX_SOURCES).map((x) => x.r);
  if (!top.length) return [];

  const texts = await tx.select({ documentId: documentVersions.documentId, text: documentVersions.contentText }).from(documentVersions)
    .where(and(inArray(documentVersions.documentId, top.map((r) => r.documentId)), eq(documentVersions.isCurrent, true)));
  const textOf = new Map(texts.map((t) => [t.documentId, t.text ?? ""]));
  return top.map((r, i) => ({
    n: i + 1, documentId: r.documentId, identifier: r.identifier, categoryName: r.categoryName ?? null,
    counterparty: r.counterparty ?? null, counterpartyNif: r.counterpartyNif ?? null, amount: amountText(r.amount),
    currency: r.currency ?? null, validUntil: r.validUntil ?? null, filename: r.filename ?? null,
    createdAt: r.createdAt.toISOString(), snippet: snippetFor(textOf.get(r.documentId) ?? "", words),
  }));
}

const SYSTEM = `É o assistente do DocID da organização "{ORG}". Responda em português de Angola, de forma curta e directa,
usando APENAS os documentos numerados abaixo. Cite as fontes no texto como [1], [2]. Se os documentos não
chegarem para responder, diga-o claramente e não invente. Hoje é {TODAY}.
Responda APENAS com JSON: {"answer": "...", "sources": [1, 2]}`;

export function contextFor(sources: Source[]): string {
  return sources.map((s) => [
    `[${s.n}] ${s.identifier}${s.categoryName ? ` — ${s.categoryName}` : ""}`,
    s.counterparty && `Outra parte: ${s.counterparty}${s.counterpartyNif ? ` (NIF ${s.counterpartyNif})` : ""}`,
    s.amount && `Valor: ${s.amount} ${s.currency ?? "AOA"}`,
    s.validUntil && `Válido até: ${s.validUntil}`,
    `Registado em: ${s.createdAt.slice(0, 10)}`,
    s.snippet && `Texto: ${s.snippet}`,
  ].filter(Boolean).join("\n")).join("\n\n");
}

/** Tira citações a documentos que não foram enviados e devolve as que ficaram. */
export function cleanCitations(answer: string, sources: number[] | undefined, valid: Set<number>): { answer: string; cited: number[] } {
  const text = answer.replace(/\[(\d+)\]/g, (m, n) => (valid.has(Number(n)) ? m : "")).replace(/\s+([.,;])/g, "$1").trim();
  const inText = [...text.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1]));
  const cited = [...new Set([...inText, ...(sources ?? []).filter((n) => valid.has(n))])].sort((a, b) => a - b);
  return { answer: text, cited };
}

export async function askAi(question: string, sources: Source[], orgName: string, now = new Date())
  : Promise<{ answer: string; cited: number[] } | null> {
  const { apiKey, url, model, reasoning } = aiConfig();
  if (!apiKey || process.env.CLASSIFIER_ENABLED !== "true") return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: SYSTEM.replace("{ORG}", orgName.replace(/["\n]/g, " ")).replace("{TODAY}", todayIn(now)) },
          { role: "user", content: `Documentos:\n\n${contextFor(sources)}\n\nPergunta: ${question}` },
        ],
        temperature: 0.1,
        max_tokens: reasoning ? 2500 : 700,
        ...(reasoning ? { reasoning_effort: "low" } : {}),
      }),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`IA ${res.status}`);
    const content: string = ((await res.json()) as any).choices?.[0]?.message?.content ?? "";
    const json = content.match(/\{[\s\S]*\}/)?.[0];
    if (!json) return null;
    const parsed = JSON.parse(json);
    if (typeof parsed.answer !== "string" || !parsed.answer.trim()) return null;
    return cleanCitations(parsed.answer.slice(0, 3000), Array.isArray(parsed.sources) ? parsed.sources.map(Number) : [], new Set(sources.map((s) => s.n)));
  } catch (err) {
    logger.warn({ err }, "[ASSISTENTE] sem resposta válida da IA");
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export interface AskResult {
  answer: string | null;
  /** "ai": resposta escrita; "search": só os documentos encontrados. */
  mode: "ai" | "search";
  aiEnabled: boolean;
  sources: Source[];
  /** Números das fontes citadas na resposta (vazio no modo "search"). */
  cited: number[];
}

export async function ask(tx: DB, auth: AuthPayload, question: string, ip?: string | null, ai: typeof askAi = askAi): Promise<AskResult> {
  const q = question.trim().slice(0, 500);
  const sources = await retrieve(tx, auth, q);
  const [org] = await tx.select({ name: organizations.name, ai: organizations.aiDocumentText }).from(organizations).where(eq(organizations.id, auth.tenantId));
  const aiEnabled = !!org?.ai;
  const fromAi = aiEnabled && sources.length ? await ai(q, sources, org?.name ?? "") : null;
  await tx.insert(auditLogs).values({
    tenantId: auth.tenantId, userId: auth.userId, action: "ASSISTANT_QUERY", resource: "documents", resourceId: null,
    // A pergunta pode ter dados pessoais: fica só o que foi consultado.
    metadata: JSON.stringify({ sources: sources.map((s) => s.identifier), sentToAi: aiEnabled && sources.length > 0, answered: !!fromAi }), ip: ip ?? null,
  });
  if (fromAi) return { answer: fromAi.answer, mode: "ai", aiEnabled, sources, cited: fromAi.cited };
  return { answer: null, mode: "search", aiEnabled, sources, cited: [] };
}
