/**
 * Célula CSV: entre aspas quando precisa, e protegida contra fórmulas (uma célula que começa por
 * = + - @ ou tabulação é executada pelo Excel; antecede-se com um apóstrofo).
 */
export function csvCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  let s = v instanceof Date ? v.toISOString() : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",;\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function csvLine(cells: unknown[]): string {
  return cells.map(csvCell).join(",") + "\n";
}

/** Marca de ordem de bytes: sem ela o Excel lê o UTF-8 como Latin-1 e estraga os acentos. */
export const CSV_BOM = "﻿";
