import type { WorkBook } from "xlsx";

/** Uma folha pronta a desenhar: texto das células já formatado como no Excel. */
export interface SheetData {
  name: string;
  rows: string[][];
  /** Número de colunas a desenhar (a linha mais larga, até ao limite). */
  cols: number;
  /** Células unidas: "linha:coluna" do canto superior esquerdo → extensão. */
  merges: Map<string, { rowSpan: number; colSpan: number }>;
  /** Células escondidas por estarem dentro de uma união. */
  covered: Set<string>;
  /** Linhas e colunas que ficaram de fora por causa dos limites. */
  truncatedRows: boolean;
  truncatedCols: boolean;
  totalRows: number;
  /** Primeira linha e coluna da área usada (0 = linha 1 / coluna A), para os rótulos. */
  firstRow: number;
  firstCol: number;
}

export const MAX_ROWS = 2000;
export const MAX_COLS = 60;

/** "A", "B", ..., "Z", "AA", "AB": o nome da coluna como no Excel. */
export function columnName(index: number): string {
  let n = index + 1;
  let s = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/** Lê o ficheiro (xlsx, xls, ods) sem executar nada: só os valores guardados nas células. */
export async function readWorkbook(data: ArrayBuffer): Promise<WorkBook> {
  const XLSX = await import("xlsx");
  return XLSX.read(new Uint8Array(data), { type: "array", cellFormula: false, cellHTML: false, cellStyles: false, bookVBA: false });
}

export async function sheetData(wb: WorkBook, name: string, maxRows = MAX_ROWS, maxCols = MAX_COLS): Promise<SheetData> {
  const XLSX = await import("xlsx");
  const sheet = wb.Sheets[name];
  const empty: SheetData = { name, rows: [], cols: 0, merges: new Map(), covered: new Set(), truncatedRows: false, truncatedCols: false, totalRows: 0, firstRow: 0, firstCol: 0 };
  if (!sheet || !sheet["!ref"]) return empty;
  const all = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: false, defval: "", blankrows: true });
  // Linhas vazias no fim não interessam.
  let last = all.length - 1;
  while (last >= 0 && (all[last] as unknown[]).every(c => String(c ?? "").trim() === "")) last--;
  const used = all.slice(0, last + 1);
  const rows = used.slice(0, maxRows).map(r => (r as unknown[]).slice(0, maxCols).map(c => String(c ?? "")));
  const widest = used.reduce((m, r) => Math.max(m, (r as unknown[]).length), 0);
  const cols = Math.min(Math.max(1, widest), maxCols);

  const merges = new Map<string, { rowSpan: number; colSpan: number }>();
  const covered = new Set<string>();
  const origin = XLSX.utils.decode_range(sheet["!ref"]).s; // sheet_to_json começa no canto da área usada
  for (const m of sheet["!merges"] || []) {
    const r0 = m.s.r - origin.r, c0 = m.s.c - origin.c;
    const r1 = Math.min(m.e.r - origin.r, rows.length - 1), c1 = Math.min(m.e.c - origin.c, cols - 1);
    if (r0 < 0 || c0 < 0 || r0 > r1 || c0 > c1) continue;
    merges.set(`${r0}:${c0}`, { rowSpan: r1 - r0 + 1, colSpan: c1 - c0 + 1 });
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) if (r !== r0 || c !== c0) covered.add(`${r}:${c}`);
  }
  return { name, rows, cols, merges, covered, truncatedRows: used.length > maxRows, truncatedCols: widest > maxCols, totalRows: used.length, firstRow: origin.r, firstCol: origin.c };
}

/** Números à direita, como no Excel (aceita "1 500,00", "-3.5", "12%", "1,234.50"). */
export function looksNumeric(value: string): boolean {
  return /^[-+]?[\d\s.,]*\d[\d\s.,]*%?$/.test(value.trim()) && value.trim().length > 0;
}
