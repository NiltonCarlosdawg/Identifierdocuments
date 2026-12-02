import * as XLSX from "xlsx";

/** Excel (.xlsx, .xlsm, .xls) e OpenDocument (.ods): as folhas de cálculo que o DocID lê. */
export const SPREADSHEET_EXTENSIONS = [".xlsx", ".xlsm", ".xls", ".ods"];

export function isSpreadsheet(mimeType: string, filename: string): boolean {
  const m = (mimeType || "").toLowerCase();
  return m.includes("spreadsheetml") || m.includes("ms-excel") || m.includes("opendocument.spreadsheet")
    || SPREADSHEET_EXTENSIONS.some((e) => filename.toLowerCase().endsWith(e));
}

/**
 * Texto de todas as folhas, para a pesquisa, o assistente e a verificação do identificador.
 * Cada folha começa pelo nome; as células de uma linha vão separadas por tabulação.
 * Fórmulas: só o valor calculado que o ficheiro guarda (nada é executado).
 */
export function spreadsheetText(buffer: Buffer | Uint8Array, maxChars = 2_000_000): string {
  const wb = XLSX.read(buffer, { type: "buffer", cellFormula: false, cellHTML: false, cellStyles: false, bookVBA: false });
  const parts: string[] = [];
  let size = 0;
  for (const name of wb.SheetNames) {
    const sheet = wb.Sheets[name];
    if (!sheet) continue;
    const csv = XLSX.utils.sheet_to_csv(sheet, { FS: "\t", blankrows: false, strip: true });
    const chunk = `${name}\n${csv}`;
    parts.push(chunk);
    size += chunk.length;
    if (size >= maxChars) break;
  }
  return parts.join("\n\n").slice(0, maxChars);
}
