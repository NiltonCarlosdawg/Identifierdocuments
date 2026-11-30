/** Campos do documento (outra parte, NIF, valor, validade): formatos e validade, como na API. */
export interface DocFields {
  counterparty?: string | null;
  counterpartyNif?: string | null;
  /** Decimal em texto ("125000.00"). */
  amount?: string | null;
  currency?: "AOA" | "USD" | "EUR" | null;
  /** AAAA-MM-DD */
  validUntil?: string | null;
}

const DAY = 86_400_000;

/** Hoje (AAAA-MM-DD) no fuso do computador. */
export function localToday(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

export function daysUntil(validUntil: string, today = localToday()): number {
  return Math.round((Date.parse(`${validUntil}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / DAY);
}

export type ValidityTone = "expired" | "soon" | "ok";

/** Etiqueta curta da validade: "Expirou há 3 dias", "Expira hoje", "Expira em 12 dias", "Válido até …". */
export function validityLabel(validUntil: string, today = localToday()): { text: string; tone: ValidityTone } {
  const d = daysUntil(validUntil, today);
  if (d < 0) return { text: d === -1 ? "Expirou ontem" : `Expirou há ${-d} dias`, tone: "expired" };
  if (d === 0) return { text: "Expira hoje", tone: "soon" };
  if (d <= 30) return { text: d === 1 ? "Expira amanhã" : `Expira em ${d} dias`, tone: "soon" };
  return { text: `Válido até ${formatDay(validUntil)}`, tone: "ok" };
}

export function formatDay(day: string): string {
  return new Date(`${day}T12:00:00`).toLocaleDateString("pt-AO", { day: "2-digit", month: "2-digit", year: "numeric" });
}

const SYMBOL: Record<string, string> = { AOA: "Kz", USD: "USD", EUR: "€" };

/** "2500000.00" + AOA → "2 500 000,00 Kz". */
export function formatAmount(amount: string | null | undefined, currency?: string | null): string {
  if (amount == null || amount === "") return "";
  const n = Number(amount);
  if (!Number.isFinite(n)) return "";
  const s = new Intl.NumberFormat("pt-PT", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n).replace(/ | /g, " ");
  return `${s} ${SYMBOL[currency || "AOA"] ?? currency}`;
}
