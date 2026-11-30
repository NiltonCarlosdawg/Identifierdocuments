/**
 * Assistente de IA nos campos do documento: sugere a outra parte, o NIF, o valor e a validade a
 * partir do texto guardado (extraído pela API ou lido por OCR no desktop). Nada é gravado: a
 * pessoa confirma no painel (PATCH /identifiers/:identifier/fields).
 *
 * - A IA (Groq) só lê o texto se a organização o permitir (`organizations.ai_document_text`).
 *   Sem isso, ou se a IA falhar, ficam as regras: NIF, total e "válido até" encontrados no texto.
 * - Cada sugestão traz a frase do documento de onde veio ("quote"), e só passa se essa frase
 *   estiver mesmo no texto e contiver o valor: o que a IA inventar é descartado.
 */
import { and, eq } from "drizzle-orm";
import type { DB } from "../db";
import { auditLogs, categories, documents, documentVersions, identifiers, organizations } from "../db/schema";
import type { AuthPayload } from "../middleware/auth";
import { canWriteIdentifier } from "./attachment.service";
import { aiConfig } from "./classifier.service";
import { isValidDay, normalizeAmount, normalizeNif, type Currency } from "./identifier-fields.service";
import { logger } from "../lib/logger";

/** Texto enviado à IA: o início do documento (onde estão as partes) e o fim (totais, prazos). */
const AI_HEAD = 5000, AI_TAIL = 1500;

export interface Suggestion<T = string> { value: T; quote: string }
export interface FieldSuggestions {
  counterparty?: Suggestion;
  counterpartyNif?: Suggestion;
  amount?: Suggestion & { currency: Currency };
  validUntil?: Suggestion;
}

/* ───────────────────────────── verificação contra o texto ───────────────────────────── */

const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
const digits = (s: string) => s.replace(/\D/g, "");

/** A frase existe no texto (sem distinguir acentos, maiúsculas nem espaços)? */
export function quoteInText(quote: string, text: string): boolean {
  const q = norm(quote);
  return q.length >= 3 && norm(text).includes(q);
}

/** dd/mm/aaaa, dd-mm-aaaa, dd.mm.aaaa ou aaaa-mm-dd → AAAA-MM-DD. */
export function parseDay(s: string): string | null {
  let m = s.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (m) return isValidDay(`${m[1]}-${m[2]}-${m[3]}`) ? `${m[1]}-${m[2]}-${m[3]}` : null;
  m = s.match(/\b(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4})\b/);
  if (m) {
    const day = `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
    return isValidDay(day) ? day : null;
  }
  const months = ["janeiro", "fevereiro", "marco", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
  m = norm(s).match(/\b(\d{1,2}) de ([a-z]+) de (\d{4})\b/);
  if (m) {
    const mo = months.indexOf(m[2]);
    if (mo < 0) return null;
    const day = `${m[3]}-${String(mo + 1).padStart(2, "0")}-${m[1].padStart(2, "0")}`;
    return isValidDay(day) ? day : null;
  }
  return null;
}

const CURRENCY_RE = /(kz|kwanzas?|aoa)|(usd|us\$|d[oó]lar(?:es)?)|(eur|€|euros?)/i;
function currencyOf(s: string): Currency | null {
  const m = s.match(CURRENCY_RE);
  return !m ? null : m[1] ? "AOA" : m[2] ? "USD" : "EUR";
}

/** Valida uma sugestão (da IA ou das regras) contra o texto e normaliza-a; null = descartada. */
export function verifySuggestions(raw: Record<string, any>, text: string): FieldSuggestions {
  const out: FieldSuggestions = {};
  const q = (f: any) => (f && typeof f.quote === "string" ? f.quote.trim().slice(0, 300) : "");
  const v = (f: any) => (f && f.value != null ? String(f.value).trim() : "");

  const cp = raw.counterparty;
  if (v(cp) && quoteInText(q(cp), text) && norm(q(cp)).includes(norm(v(cp)))) {
    const value = v(cp).replace(/\s+/g, " ").slice(0, 200);
    if (value.length >= 2) out.counterparty = { value, quote: q(cp) };
  }

  const nif = raw.counterpartyNif;
  const nifValue = v(nif) ? normalizeNif(v(nif)) : null;
  // O NIF tem de estar na frase (ignorando espaços e pontos), e a frase no texto.
  if (nifValue && quoteInText(q(nif), text) && q(nif).toUpperCase().replace(/[^0-9A-Z]/g, "").includes(nifValue)) {
    out.counterpartyNif = { value: nifValue, quote: q(nif) };
  }

  const am = raw.amount;
  const amount = v(am) ? normalizeAmount(v(am)) : null;
  if (amount && quoteInText(q(am), text)) {
    // O número tem de estar na frase (com qualquer separador de milhares).
    const want = digits(amount.replace(/\.00$/, ""));
    if (want && digits(q(am)).includes(want)) {
      const cur = (["AOA", "USD", "EUR"].includes(String(am.currency)) ? am.currency : currencyOf(q(am))) ?? "AOA";
      out.amount = { value: amount, currency: cur as Currency, quote: q(am) };
    }
  }

  const vu = raw.validUntil;
  const day = v(vu) && isValidDay(v(vu)) ? v(vu) : null;
  if (day && quoteInText(q(vu), text) && parseDay(q(vu)) === day) out.validUntil = { value: day, quote: q(vu) };
  return out;
}

/* ───────────────────────────── regras (sem IA) ───────────────────────────── */

/** A linha (ou um troço de 160 caracteres) à volta de uma posição: é a "frase" da sugestão. */
function around(text: string, start: number, end: number): string {
  const ls = text.lastIndexOf("\n", start) + 1;
  let le = text.indexOf("\n", end);
  if (le < 0) le = text.length;
  return text.slice(Math.max(ls, start - 80), Math.min(le, end + 80)).trim();
}

/** Sugestões só com expressões regulares: NIF junto de "NIF/Contribuinte", total, "válido até". */
export function ruleSuggestions(text: string): FieldSuggestions {
  const raw: Record<string, any> = {};
  const nif = text.match(/(?:NIF|N\.?\s?I\.?\s?F\.?|Contribuinte)\s*(?:n\.?\s*[ºo°]\s*)?[:.\-]?\s*([0-9][0-9 .]{8,14}[0-9]|\d{9}[A-Z]{2}\d{3})/i);
  if (nif) raw.counterpartyNif = { value: nif[1], quote: around(text, nif.index!, nif.index! + nif[0].length) };

  // O último "total" do documento (os subtotais vêm antes).
  const totals = [...text.matchAll(/total(?:\s+(?:a\s+pagar|geral|do\s+documento|liquido|líquido))?\s*[:\-]?\s*(?:kz|aoa|usd|eur|€)?\s*([0-9][0-9 .]*(?:,\d{2})?)\s*(kz|kwanzas|aoa|usd|eur|€)?/gi)];
  const t = totals.at(-1);
  if (t) raw.amount = { value: t[1], quote: around(text, t.index!, t.index! + t[0].length) };

  const val = text.match(/(?:v[aá]lid[oa]\s+at[eé]|validade|data\s+de\s+validade|expira(?:\s+em)?|v[aá]lido\s+por\s+at[eé])\s*[:\-]?\s*(\d{1,2}[/.\-]\d{1,2}[/.\-]\d{4}|\d{4}-\d{2}-\d{2}|\d{1,2}\s+de\s+[A-Za-zçÇ]+\s+de\s+\d{4})/i);
  if (val) {
    const day = parseDay(val[1]);
    if (day) raw.validUntil = { value: day, quote: around(text, val.index!, val.index! + val[0].length) };
  }
  return verifySuggestions(raw, text);
}

/* ───────────────────────────── IA ───────────────────────────── */

const SYSTEM = `Extraia campos de um documento empresarial angolano. Responda APENAS com JSON:
{"counterparty": {"value": "...", "quote": "..."} | null,
 "counterpartyNif": {"value": "...", "quote": "..."} | null,
 "amount": {"value": "125000.50", "currency": "AOA|USD|EUR", "quote": "..."} | null,
 "validUntil": {"value": "AAAA-MM-DD", "quote": "..."} | null}
- counterparty: a OUTRA parte (cliente, fornecedor, contratado, colaborador), nunca a organização que emitiu o documento ("{ORG}").
- counterpartyNif: o NIF dessa outra parte.
- amount: o valor total do documento.
- validUntil: a data até à qual o documento é válido (fim do contrato, validade da proposta, data de vencimento).
- quote: copie EXACTAMENTE o troço do documento onde está o valor (até 150 caracteres). Sem quote exacta, use null.
- Não invente: se não estiver no texto, null.`;

export async function aiSuggestions(text: string, orgName: string, categoryName?: string | null): Promise<FieldSuggestions | null> {
  const { apiKey, url, model, reasoning } = aiConfig();
  if (!apiKey || process.env.CLASSIFIER_ENABLED !== "true") return null;
  const body = text.length > AI_HEAD + AI_TAIL ? `${text.slice(0, AI_HEAD)}\n[…]\n${text.slice(-AI_TAIL)}` : text;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: SYSTEM.replace("{ORG}", orgName.replace(/["\n]/g, " ")) },
          { role: "user", content: `${categoryName ? `Tipo: ${categoryName}\n\n` : ""}Documento:\n${body}` },
        ],
        temperature: 0,
        max_tokens: reasoning ? 2000 : 600,
        ...(reasoning ? { reasoning_effort: "low" } : {}),
      }),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`IA ${res.status}`);
    const content: string = ((await res.json()) as any).choices?.[0]?.message?.content ?? "";
    const json = content.match(/\{[\s\S]*\}/)?.[0];
    if (!json) return {};
    return verifySuggestions(JSON.parse(json), text);
  } catch (err) {
    logger.warn({ err }, "[IA] campos do documento: sem resposta válida, ficam as regras");
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/* ───────────────────────────── caso de uso ───────────────────────────── */

export type SuggestError = "NOT_FOUND" | "FORBIDDEN";

export async function suggestIdentifierFields(tx: DB, auth: AuthPayload, identifier: string, ip?: string | null,
  ai: typeof aiSuggestions = aiSuggestions)
  : Promise<{ data: { suggestions: FieldSuggestions; source: "ai" | "rules" | "none"; aiEnabled: boolean; hasText: boolean } } | { error: SuggestError }> {
  const row = await tx.query.identifiers.findFirst({
    where: and(eq(identifiers.identifier, identifier), eq(identifiers.tenantId, auth.tenantId)),
  });
  if (!row) return { error: "NOT_FOUND" };
  // Só para quem pode gravar os campos (as sugestões servem para preencher o formulário).
  if (!(await canWriteIdentifier(tx, auth, row as any))) return { error: "FORBIDDEN" };

  const [org] = await tx.select({ name: organizations.name, ai: organizations.aiDocumentText }).from(organizations).where(eq(organizations.id, auth.tenantId));
  const [cat] = await tx.select({ name: categories.name }).from(categories).where(eq(categories.id, row.categoryId));
  const [ver] = await tx.select({ text: documentVersions.contentText }).from(documentVersions)
    .innerJoin(documents, eq(documents.id, documentVersions.documentId))
    .where(and(eq(documents.identifierId, row.id), eq(documents.kind, "primary"), eq(documentVersions.isCurrent, true))).limit(1);
  const text = ver?.text ?? "";
  const aiEnabled = !!org?.ai;
  if (!text.trim()) return { data: { suggestions: {}, source: "none", aiEnabled, hasText: false } };

  const rules = ruleSuggestions(text);
  const fromAi = aiEnabled ? await ai(text, org?.name ?? "", cat?.name) : null;
  // A IA manda; as regras preenchem o que ela não encontrou.
  const suggestions: FieldSuggestions = fromAi ? { ...rules, ...fromAi } : rules;
  const source = fromAi ? "ai" : Object.keys(rules).length ? "rules" : "none";

  await tx.insert(auditLogs).values({
    tenantId: auth.tenantId, userId: auth.userId, action: "AI_FIELDS_SUGGEST", resource: "identifiers", resourceId: row.id,
    // Só os nomes dos campos sugeridos: os valores ficam no documento, não na auditoria.
    metadata: JSON.stringify({ identifier, source, fields: Object.keys(suggestions), sentToAi: aiEnabled }), ip: ip ?? null,
  });
  return { data: { suggestions, source, aiEnabled, hasText: true } };
}
