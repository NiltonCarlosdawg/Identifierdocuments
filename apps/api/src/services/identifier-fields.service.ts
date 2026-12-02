/**
 * Campos do documento (migração 0041): a outra parte, o NIF, o valor e a validade. Ficam no
 * identificador (o registo do documento), editáveis por quem pode escrever nele, e auditados.
 * A validade alimenta o aviso "documento a expirar" (jobs/document-expiry.ts).
 */
import { and, eq } from "drizzle-orm";
import type { DB } from "../db";
import { auditLogs, identifiers } from "../db/schema";
import type { AuthPayload } from "../middleware/auth";
import { canWriteIdentifier } from "./attachment.service";

export const CURRENCIES = ["AOA", "USD", "EUR"] as const;
export type Currency = (typeof CURRENCIES)[number];

export interface FieldsInput {
  counterparty?: string | null;
  counterpartyNif?: string | null;
  /** Número ou texto ("125 000,50" ou "125000.50"). */
  amount?: number | string | null;
  currency?: Currency | null;
  /** AAAA-MM-DD */
  validUntil?: string | null;
}

export interface FieldsValues {
  counterparty?: string | null;
  counterpartyNif?: string | null;
  amount?: string | null;
  currency?: Currency | null;
  validUntil?: string | null;
}

export type FieldsError = "INVALID_NIF" | "INVALID_AMOUNT" | "INVALID_CURRENCY" | "INVALID_DATE" | "INVALID_COUNTERPARTY";

/**
 * NIF angolano: 10 dígitos (empresas) ou o número do BI (9 dígitos, 2 letras, 3 dígitos) para
 * pessoas. Aceita espaços, pontos e hífens à entrada; guarda só maiúsculas e algarismos.
 */
export function normalizeNif(raw: string): string | null {
  const v = raw.toUpperCase().replace(/[\s.\-/]/g, "");
  return /^[0-9A-Z]{9,14}$/.test(v) && /\d{6}/.test(v) ? v : null;
}

/** "125 000,50 Kz", "125.000,50", "125000.50" → "125000.50". */
export function normalizeAmount(raw: number | string): string | null {
  if (typeof raw === "number") return Number.isFinite(raw) && raw >= 0 && raw < 1e15 ? raw.toFixed(2) : null;
  let s = raw.replace(/\s|kz|aoa|usd|eur|€|\$/gi, "");
  if (!s) return null;
  // Vírgula decimal (pt): os pontos são milhares. Só pontos: o último com 1–2 casas é decimal.
  if (s.includes(",")) s = s.replace(/\./g, "").replace(",", ".");
  else if ((s.match(/\./g) ?? []).length > 1 || /\.\d{3}$/.test(s)) s = s.replace(/\./g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const n = Number(s);
  return n < 1e15 ? n.toFixed(2) : null;
}

/**
 * O mesmo formato em todas as respostas ("2500000.00"): o pg devolve numeric como texto, mas as
 * consultas relacionais do Drizzle (JSON) devolvem-no como número.
 */
export function amountText(v: string | number | null | undefined): string | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n.toFixed(2) : null;
}

export function isValidDay(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** Valida e normaliza. Campos ausentes ficam como estão; null ou "" apagam. */
export function normalizeFields(input: FieldsInput): { values: FieldsValues } | { error: FieldsError } {
  const out: FieldsValues = {};
  const empty = (v: unknown) => v === null || (typeof v === "string" && v.trim() === "");
  if (input.counterparty !== undefined) {
    if (empty(input.counterparty)) out.counterparty = null;
    else {
      const v = input.counterparty!.trim().replace(/\s+/g, " ");
      if (v.length > 200) return { error: "INVALID_COUNTERPARTY" };
      out.counterparty = v;
    }
  }
  if (input.counterpartyNif !== undefined) {
    if (empty(input.counterpartyNif)) out.counterpartyNif = null;
    else {
      const v = normalizeNif(input.counterpartyNif!);
      if (!v) return { error: "INVALID_NIF" };
      out.counterpartyNif = v;
    }
  }
  if (input.amount !== undefined) {
    if (empty(input.amount)) out.amount = null;
    else {
      const v = normalizeAmount(input.amount!);
      if (v == null) return { error: "INVALID_AMOUNT" };
      out.amount = v;
    }
  }
  if (input.currency !== undefined) {
    if (empty(input.currency)) out.currency = null;
    else if (!CURRENCIES.includes(input.currency as Currency)) return { error: "INVALID_CURRENCY" };
    else out.currency = input.currency as Currency;
  }
  // Um valor sem moeda é em kwanzas.
  if (out.amount && input.currency === undefined) out.currency = "AOA";
  if (input.validUntil !== undefined) {
    if (empty(input.validUntil)) out.validUntil = null;
    else if (!isValidDay(input.validUntil!)) return { error: "INVALID_DATE" };
    else out.validUntil = input.validUntil;
  }
  return { values: out };
}

export type UpdateFieldsError = FieldsError | "NOT_FOUND" | "FORBIDDEN" | "CANCELLED";

export async function updateIdentifierFields(tx: DB, auth: AuthPayload, identifier: string, input: FieldsInput, ip?: string | null)
  : Promise<{ data: typeof identifiers.$inferSelect } | { error: UpdateFieldsError }> {
  const norm = normalizeFields(input);
  if ("error" in norm) return norm;
  const row = await tx.query.identifiers.findFirst({
    where: and(eq(identifiers.identifier, identifier), eq(identifiers.tenantId, auth.tenantId)),
  });
  if (!row) return { error: "NOT_FOUND" };
  if (!(await canWriteIdentifier(tx, auth, row as any))) return { error: "FORBIDDEN" };
  if (row.status === "cancelled") return { error: "CANCELLED" };

  const changes: Record<string, unknown> = { ...norm.values };
  // Validade nova: os avisos recomeçam (a 30 e a 7 dias da nova data).
  if (norm.values.validUntil !== undefined && norm.values.validUntil !== row.validUntil) changes.expiryStage = 0;
  if (Object.keys(changes).length === 0) return { data: row };
  const [updated] = await tx.update(identifiers).set(changes).where(eq(identifiers.id, row.id)).returning();

  const before: Record<string, unknown> = {};
  for (const k of Object.keys(norm.values)) before[k] = (row as any)[k] ?? null;
  await tx.insert(auditLogs).values({
    tenantId: auth.tenantId, userId: auth.userId, action: "UPDATE_FIELDS", resource: "identifiers", resourceId: row.id,
    metadata: JSON.stringify({ identifier, before, after: norm.values }), ip: ip ?? null,
  });
  return { data: updated };
}

/* ───────────────────────────── validade ───────────────────────────── */

const DAY = 86_400_000;

/** Hoje (AAAA-MM-DD) no fuso dos identificadores. */
export function todayIn(now: Date, tz = process.env.IDENTIFIER_TIMEZONE || "Africa/Luanda"): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export function daysUntil(validUntil: string, today: string): number {
  return Math.round((Date.parse(`${validUntil}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / DAY);
}

/**
 * Aviso que cabe hoje: 1 (faltam 30 dias ou menos), 2 (7 ou menos), 3 (expirou há 7 dias ou
 * menos). Expirados há mais tempo não avisam (validades antigas registadas depois do facto).
 */
/** `firstNotice`: dias antes do primeiro aviso (por omissão 30; configurável por organização e categoria, 0048). */
export function expiryStageFor(validUntil: string, today: string, firstNotice = 30): 0 | 1 | 2 | 3 {
  const d = daysUntil(validUntil, today);
  if (d < -7) return 0;
  if (d < 0) return 3;
  if (d <= 7) return 2;
  if (d <= Math.max(8, firstNotice)) return 1;
  return 0;
}

export type ValidityFilter = "expiring" | "expired" | "valid" | "none";

/** Filtro "Validade" da lista de documentos: a expirar = nos próximos 30 dias. */
export function matchesValidity(validUntil: string | null | undefined, f: ValidityFilter, today: string): boolean {
  if (f === "none") return !validUntil;
  if (!validUntil) return false;
  const d = daysUntil(validUntil, today);
  if (f === "expired") return d < 0;
  if (f === "expiring") return d >= 0 && d <= 30;
  return d >= 0;
}
