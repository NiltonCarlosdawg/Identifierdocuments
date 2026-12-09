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
import { and, desc, eq, gte, inArray, isNotNull, lte, ne, or, sql, type SQL } from "drizzle-orm";
import type { DB } from "../db";
import { assistantHistory, auditLogs, categories, documents, documentVersions, identifiers, organizations } from "../db/schema";
import type { AuthPayload } from "../middleware/auth";
import { getFreshRoles } from "../middleware/auth";
import { isTenantAdmin } from "./access-decision.service";
import { getSharedDocIds } from "./identifier.service";
import { canAccessDocument, likeEscape, norm, normalizeSearch } from "./attachment.service";
import { findTextMatches } from "./document-text.service";
import { aiConfig } from "./classifier.service";
import { amountText, todayIn } from "./identifier-fields.service";
import { logger } from "../lib/logger";

export const MAX_SOURCES = 8;
export const MAX_PERIOD_SOURCES = 15;
/** Palavras de período que não identificam documentos ("semana", "proximo"…). */
const PERIOD_WORDS = new Set(["semana", "proximo", "proxima", "proximos", "proximas", "expira", "expiram", "expirar", "expirado", "expirados", "vence", "vencem", "caduca", "caducam", "validade", "prazo"]);
const SNIPPET = 700;

const STOPWORDS = new Set(("a o as os um uma uns umas de do da dos das em no na nos nas num numa para pra por pelo pela pelos pelas com sem e ou "
  + "que quais qual quando onde como quem quanto quantos quantas porque este esta estes estas esse essa esses essas isso isto aquele aquela "
  + "ano anos mes meses dia dias hoje meu minha meus minhas nosso nossa nossos nossas ha tem temos tenho ser sao foi era existe existem "
  + "documento documentos ficheiro ficheiros sobre ja ainda mais menos muito todos todas algum alguma alguns algumas me mim lhe lista listar "
  + "mostra mostrar diz dizer ver preciso quero gostaria saber favor "
  // Seguimento ("e desses, quais…?"): apontam para a resposta anterior, não para documentos.
  + "desses destes daqueles desse deste dele dela deles delas nesses nestes neles nelas esses aqueles aquelas").split(" "));

const EXPIRY_RE = /expir|validade|vence|vencimento|caduc|renova|prazo/;

/* ───────── Períodos ("o que expira este mês?") ───────── */
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const endOfMonth = (y: number, m: number) => new Date(Date.UTC(y, m + 1, 0)).toISOString().slice(0, 10);
const NUM: Record<string, number> = { um: 1, uma: 1, dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5, seis: 6, sete: 7, oito: 8, nove: 9, dez: 10, quinze: 15, vinte: 20, trinta: 30, sessenta: 60, noventa: 90 };

export interface ExpiryPeriod { from: string | null; to: string; label: string }

/**
 * Período de validade pedido na pergunta, a partir de hoje (AAAA-MM-DD): "este mês", "próximo
 * mês", "esta semana", "próxima semana", "este ano", "próximo ano", "nos próximos N dias/semanas/
 * meses", "já expirados". Só quando a pergunta é sobre prazos. null = sem período.
 */
export function expiryPeriod(question: string, today: string): ExpiryPeriod | null {
  const q = normalizeSearch(question);
  if (!EXPIRY_RE.test(q)) return null;
  const [y, m] = [Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1];
  const dow = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7; // 0 = segunda
  if (/\b(ja )?expirad|\bvencid|caducad|\bexpiraram|\bvenceram/.test(q)) return { from: null, to: addDays(today, -1), label: "já expirados" };
  const n = q.match(/proxim[oa]s?\s+(\d+|[a-z]+)\s+(dia|semana|mes|meses)/);
  if (n) {
    const k = /^\d+$/.test(n[1]) ? Number(n[1]) : NUM[n[1]];
    if (k) {
      const days = n[2] === "dia" ? k : n[2] === "semana" ? k * 7 : k * 30;
      return { from: today, to: addDays(today, Math.min(days, 3650)), label: `nos próximos ${days} dias` };
    }
  }
  if (/esta semana/.test(q)) return { from: today, to: addDays(today, 6 - dow), label: "esta semana" };
  if (/proxima semana/.test(q)) return { from: addDays(today, 7 - dow), to: addDays(today, 13 - dow), label: "na próxima semana" };
  if (/(este|neste|deste) mes/.test(q)) return { from: today, to: endOfMonth(y, m), label: "este mês" };
  if (/proximo mes/.test(q)) return { from: `${m === 11 ? y + 1 : y}-${String((m + 1) % 12 + 1).padStart(2, "0")}-01`, to: endOfMonth(m === 11 ? y + 1 : y, (m + 1) % 12), label: "no próximo mês" };
  if (/(este|neste|deste) ano/.test(q)) return { from: today, to: `${y}-12-31`, label: "este ano" };
  if (/proximo ano/.test(q)) return { from: `${y + 1}-01-01`, to: `${y + 1}-12-31`, label: `em ${y + 1}` };
  const year = q.match(/\b(20\d\d)\b/);
  if (year) return { from: `${year[1]}-01-01`, to: `${year[1]}-12-31`, label: `em ${year[1]}` };
  return null;
}

/** Uma volta anterior da conversa (a app guarda-a; o servidor não guarda perguntas). */
export interface Turn { question: string; answer?: string | null }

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
  /** Página do texto onde está o excerto (1…); null quando o texto não tem marcas de página. */
  page: number | null;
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

/**
 * Excerto e página. O texto do OCR separa as páginas com "\f" (shared/ocr.ts); sem marcas, a
 * página fica null em vez de se inventar uma.
 */
export function snippetAndPage(text: string, words: string[]): { snippet: string; page: number | null } {
  const snippet = snippetFor(text, words);
  if (!text.includes("\f")) return { snippet, page: null };
  const pages = text.split("\f");
  const hay = normalizeSearch(text);
  const first = words.find((w) => hay.includes(w));
  if (!first) return { snippet, page: 1 };
  const at = pages.findIndex((p) => normalizeSearch(p).includes(first));
  return { snippet, page: at >= 0 ? at + 1 : 1 };
}

/** Documentos que respondem à pergunta e que a pessoa pode abrir, do mais relevante para o menos. */
export async function retrieve(tx: DB, auth: AuthPayload, question: string, opts: {
  /** Documentos já citados nesta conversa: uma pergunta de seguimento ("e desses…?") parte deles. */
  contextDocumentIds?: string[];
  /** Pergunta anterior: dá as palavras quando a atual não as tem ("e quais expiram este mês?"). */
  previousQuestion?: string | null;
  now?: Date;
} = {}): Promise<Source[]> {
  const today = todayIn(opts.now ?? new Date());
  const period = expiryPeriod(question, today);
  const context = [...new Set(opts.contextDocumentIds ?? [])].slice(0, 20);
  let words = questionWords(question).filter((w) => !PERIOD_WORDS.has(w));
  if (!words.length && opts.previousQuestion && !context.length) words = questionWords(opts.previousQuestion).filter((w) => !PERIOD_WORDS.has(w));
  const wantsExpiry = EXPIRY_RE.test(normalizeSearch(question));
  if (!words.length && !wantsExpiry && !context.length) return [];

  const isAdmin = isTenantAdmin(await getFreshRoles(auth.userId, auth.tenantId, tx));
  const shared = isAdmin ? new Set<string>() : await getSharedDocIds(tx, auth);
  const hits = words.length ? await findTextMatches(tx, words) : new Map<string, Set<string>>();

  // Pré-filtro no SQL (antes vinham todos os documentos da organização): visíveis, e que
  // correspondem a uma palavra, ao texto, ao período, ou já citados na conversa.
  const visibleSql: SQL[] = [];
  if (!isAdmin) {
    const v: SQL[] = [eq(documents.uploadedBy, auth.userId), eq(identifiers.visibility, "public")];
    if (auth.sectorId) v.push(eq(identifiers.sectorId, auth.sectorId));
    if (shared.size) v.push(inArray(documents.id, [...shared]));
    visibleSql.push(or(...v)!);
  }
  const meta = norm(sql`concat_ws(' ', ${identifiers.identifier}, ${categories.name}, ${categories.id}, ${identifiers.counterparty},
    ${identifiers.counterpartyNif}, ${identifiers.issuedTo}, ${documentVersions.filename})`);
  const match: SQL[] = words.map((w) => sql`${meta} like ${`%${likeEscape(w)}%`}`);
  const textIds = [...new Set([...hits.values()].flatMap((set) => [...set]))];
  if (textIds.length) match.push(inArray(documents.id, textIds));
  if (period) match.push(and(isNotNull(identifiers.validUntil), lte(identifiers.validUntil, period.to), ...(period.from ? [gte(identifiers.validUntil, period.from)] : []))!);
  else if (wantsExpiry) match.push(isNotNull(identifiers.validUntil));
  if (context.length) match.push(inArray(documents.id, context));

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
    .where(and(eq(documents.tenantId, auth.tenantId), eq(documents.kind, "primary"), ne(identifiers.status, "cancelled"), ...visibleSql, or(...match)!));
  if (!rows.length) return [];
  const inContext = new Set(context);
  // Pergunta de seguimento sem palavras próprias ("e desses, quais expiram?"): fica-se nos já citados.
  const followUp = context.length > 0 && words.length === 0;

  const scored = rows.filter((r) => !followUp || inContext.has(r.documentId)).map((r) => {
    const meta = normalizeSearch([r.identifier, r.categoryName, r.categoryId, r.counterparty, r.counterpartyNif, r.issuedTo, r.filename].filter(Boolean).join(" "));
    let score = 0;
    for (const w of words) {
      if (meta.includes(w)) score += 2; // nos dados conta mais que no texto
      else if (hits.get(w)?.has(r.documentId)) score += 1;
    }
    if (period) {
      const inPeriod = !!r.validUntil && r.validUntil <= period.to && (!period.from || r.validUntil >= period.from);
      if (!inPeriod) return { r, score: 0 };
      score += 3;
    } else if (wantsExpiry && r.validUntil) score += 1.5;
    // Já citado na conversa: desempata, mas não traz documentos que não respondem à pergunta.
    if (inContext.has(r.documentId) && (score > 0 || followUp)) score += 0.5;
    return { r, score };
  }).filter((x) => x.score > 0);
  // Mais relevantes primeiro; nos empates, a validade mais próxima e depois o mais recente.
  scored.sort((a, b) => b.score - a.score
    || (a.r.validUntil ?? "9999").localeCompare(b.r.validUntil ?? "9999")
    || b.r.createdAt.getTime() - a.r.createdAt.getTime());
  // Listas por período ("o que expira este mês") podem ter mais documentos.
  const top = scored.slice(0, period ? MAX_PERIOD_SOURCES : MAX_SOURCES).map((x) => x.r);
  if (!top.length) return [];

  const texts = await tx.select({ documentId: documentVersions.documentId, text: documentVersions.contentText }).from(documentVersions)
    .where(and(inArray(documentVersions.documentId, top.map((r) => r.documentId)), eq(documentVersions.isCurrent, true)));
  const textOf = new Map(texts.map((t) => [t.documentId, t.text ?? ""]));
  return top.map((r, i) => ({
    n: i + 1, documentId: r.documentId, identifier: r.identifier, categoryName: r.categoryName ?? null,
    counterparty: r.counterparty ?? null, counterpartyNif: r.counterpartyNif ?? null, amount: amountText(r.amount),
    currency: r.currency ?? null, validUntil: r.validUntil ?? null, filename: r.filename ?? null,
    createdAt: r.createdAt.toISOString(), ...(() => {
      const { snippet, page } = snippetAndPage(textOf.get(r.documentId) ?? "", words);
      return { snippet, page };
    })(),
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
    s.page && `Página: ${s.page}`,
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

export async function askAi(question: string, sources: Source[], orgName: string, now = new Date(), history: Turn[] = [], period: ExpiryPeriod | null = null)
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
          // Voltas anteriores (só texto; os documentos de agora vão na última mensagem).
          ...history.slice(-3).flatMap((t) => [
            { role: "user" as const, content: t.question.slice(0, 500) },
            ...(t.answer ? [{ role: "assistant" as const, content: JSON.stringify({ answer: t.answer.slice(0, 800), sources: [] }) }] : []),
          ]),
          { role: "user", content: `Documentos:\n\n${contextFor(sources)}\n\n${period ? `Período pedido: validade ${period.from ? `de ${period.from} ` : ""}até ${period.to} (${period.label}).\n` : ""}Pergunta: ${question}` },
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
  /** Período de validade entendido na pergunta ("este mês"…), para a app o mostrar. */
  period: ExpiryPeriod | null;
}

export async function ask(tx: DB, auth: AuthPayload, question: string, ip?: string | null, ai: typeof askAi = askAi,
  conversation: { history?: Turn[]; contextDocumentIds?: string[] } = {}, now = new Date()): Promise<AskResult> {
  const q = question.trim().slice(0, 500);
  const history = (conversation.history ?? []).slice(-3);
  const period = expiryPeriod(q, todayIn(now));
  const sources = await retrieve(tx, auth, q, { contextDocumentIds: conversation.contextDocumentIds, previousQuestion: history.at(-1)?.question ?? null, now });
  const [org] = await tx.select({ name: organizations.name, ai: organizations.aiDocumentText }).from(organizations).where(eq(organizations.id, auth.tenantId));
  const aiEnabled = !!org?.ai;
  const fromAi = aiEnabled && sources.length ? await ai(q, sources, org?.name ?? "", now, history, period) : null;
  await tx.insert(auditLogs).values({
    tenantId: auth.tenantId, userId: auth.userId, action: "ASSISTANT_QUERY", resource: "documents", resourceId: null,
    // A pergunta pode ter dados pessoais: fica só o que foi consultado.
    metadata: JSON.stringify({ sources: sources.map((s) => s.identifier), sentToAi: aiEnabled && sources.length > 0, answered: !!fromAi }), ip: ip ?? null,
  });
  const result: AskResult = fromAi
    ? { answer: fromAi.answer, mode: "ai", aiEnabled, sources, cited: fromAi.cited, period }
    : { answer: null, mode: "search", aiEnabled, sources, cited: [], period };

  // Histórico da pessoa (0059): a pergunta e a resposta ficam guardadas para voltar noutro dia
  // ou noutro computador. A auditoria continua a guardar só as fontes.
  await tx.insert(assistantHistory).values({
    tenantId: auth.tenantId, userId: auth.userId, question: q, answer: result.answer,
    mode: result.mode, sources, cited: result.cited, period: result.period,
  });
  return result;
}

export interface HistoryEntry {
  id: string; question: string; answer: string | null; mode: "ai" | "search";
  sources: Source[]; cited: number[]; period: ExpiryPeriod | null; createdAt: string;
}

/** Últimas perguntas da pessoa (só as dela). */
export async function listAssistantHistory(tx: DB, auth: AuthPayload, limit = 20): Promise<HistoryEntry[]> {
  const rows = await tx.select().from(assistantHistory)
    .where(and(eq(assistantHistory.tenantId, auth.tenantId), eq(assistantHistory.userId, auth.userId)))
    .orderBy(desc(assistantHistory.createdAt)).limit(Math.min(Math.max(limit, 1), 50));
  return rows.map((r) => ({
    id: r.id, question: r.question, answer: r.answer, mode: r.mode,
    sources: (r.sources ?? []) as Source[], cited: r.cited ?? [],
    period: (r.period ?? null) as ExpiryPeriod | null, createdAt: r.createdAt.toISOString(),
  }));
}

/** Apaga o histórico da pessoa. Devolve quantas perguntas saíram. */
export async function clearAssistantHistory(tx: DB, auth: AuthPayload): Promise<number> {
  const rows = await tx.delete(assistantHistory)
    .where(and(eq(assistantHistory.tenantId, auth.tenantId), eq(assistantHistory.userId, auth.userId)))
    .returning({ id: assistantHistory.id });
  return rows.length;
}

/* ───────── Resumo de um documento ───────── */

const SUMMARY_SYSTEM = `Resuma o documento abaixo em português de Angola, para quem o vai tratar no trabalho.
Responda APENAS com JSON: {"summary": "uma ou duas frases", "points": ["até 5 pontos curtos"], "attention": ["prazos, valores, obrigações ou riscos, se houver"]}.
Use só o que está no texto; se faltar informação, não invente.`;

export interface SummaryResult { summary: string; points: string[]; attention: string[] }

export async function summarizeAi(text: string, meta: string): Promise<SummaryResult | null> {
  const { apiKey, url, model, reasoning } = aiConfig();
  if (!apiKey || process.env.CLASSIFIER_ENABLED !== "true") return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const res = await fetch(url, {
      method: "POST", headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model, temperature: 0.1, max_tokens: reasoning ? 2500 : 700, ...(reasoning ? { reasoning_effort: "low" } : {}),
        messages: [{ role: "system", content: SUMMARY_SYSTEM }, { role: "user", content: `${meta}\n\nTexto:\n${text.slice(0, 8000)}` }],
      }),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`IA ${res.status}`);
    const content: string = ((await res.json()) as any).choices?.[0]?.message?.content ?? "";
    const parsed = JSON.parse(content.match(/\{[\s\S]*\}/)?.[0] ?? "null");
    if (!parsed || typeof parsed.summary !== "string") return null;
    const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").map((x) => x.slice(0, 300)).slice(0, 5) : []);
    return { summary: parsed.summary.slice(0, 600), points: list(parsed.points), attention: list(parsed.attention) };
  } catch (err) {
    logger.warn({ err }, "[ASSISTENTE] resumo sem resposta válida da IA");
    return null;
  } finally { clearTimeout(timer); }
}

export type SummarizeOutcome =
  | { ok: true; aiEnabled: boolean; summary: SummaryResult | null; reason?: "no_text" | "ai_failed" }
  | { ok: false; status: number; code: string; message: string };

/**
 * Resumo de um documento pela IA: com as permissões de o descarregar (canAccessDocument) e só se a
 * organização permitir que a IA leia o texto. Fica na auditoria (sem o texto).
 */
export async function summarizeDocument(tx: DB, auth: AuthPayload, documentId: string, ip?: string | null, ai: typeof summarizeAi = summarizeAi): Promise<SummarizeOutcome> {
  const [row] = await tx.select({
    id: documents.id, uploadedBy: documents.uploadedBy, identifier: identifiers.identifier, visibility: identifiers.visibility,
    sectorId: identifiers.sectorId, categoryName: categories.name, counterparty: identifiers.counterparty,
  }).from(documents).innerJoin(identifiers, eq(identifiers.id, documents.identifierId)).leftJoin(categories, eq(categories.id, identifiers.categoryId))
    .where(and(eq(documents.id, documentId), eq(documents.tenantId, auth.tenantId)));
  if (!row) return { ok: false, status: 404, code: "NOT_FOUND", message: "Documento não encontrado." };
  const access = await canAccessDocument(tx, auth, row.sectorId, row.visibility, row.id, row.uploadedBy);
  if (!access.allowed) return { ok: false, status: 403, code: "FORBIDDEN", message: "Sem acesso a este documento." };
  const [org] = await tx.select({ ai: organizations.aiDocumentText }).from(organizations).where(eq(organizations.id, auth.tenantId));
  if (!org?.ai) return { ok: true, aiEnabled: false, summary: null };
  const [version] = await tx.select({ text: documentVersions.contentText }).from(documentVersions)
    .where(and(eq(documentVersions.documentId, documentId), eq(documentVersions.isCurrent, true)));
  const text = (version?.text ?? "").trim();
  if (text.length < 40) return { ok: true, aiEnabled: true, summary: null, reason: "no_text" };
  const meta = [`Identificador: ${row.identifier}`, row.categoryName && `Tipo: ${row.categoryName}`, row.counterparty && `Outra parte: ${row.counterparty}`].filter(Boolean).join("\n");
  const summary = await ai(text, meta);
  await tx.insert(auditLogs).values({
    tenantId: auth.tenantId, userId: auth.userId, action: "ASSISTANT_SUMMARY", resource: "documents", resourceId: documentId,
    metadata: JSON.stringify({ identifier: row.identifier, answered: !!summary }), ip: ip ?? null,
  });
  return { ok: true, aiEnabled: true, summary, ...(summary ? {} : { reason: "ai_failed" as const }) };
}
