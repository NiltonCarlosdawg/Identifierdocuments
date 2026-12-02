import { describe, expect, test } from "bun:test";
import * as XLSX from "xlsx";
import { columnName, looksNumeric, readWorkbook, sheetData } from "../interfaces/components/documents/spreadsheet";
import { previewKind } from "../interfaces/components/documents/preview-utils";

function book(): ArrayBuffer {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([["Mapa de facturas"], ["Referência", "Cliente", "Valor"], ["DOC-1", "Ana", 1500], ["DOC-2", "Rui", 250.5]], { origin: "B2" });
  ws["!ref"] = "B2:D5"; // como o Excel grava quando a tabela não começa em A1
  ws["!merges"] = [{ s: { r: 1, c: 1 }, e: { r: 1, c: 3 } }]; // B2:D2
  XLSX.utils.book_append_sheet(wb, ws, "Facturas");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([]), "Vazia");
  const out = XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
  return out;
}

describe("folhas de cálculo no desktop", () => {
  test("pré-visualização para Excel e OpenDocument", () => {
    expect(previewKind("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "a")).toBe("sheet");
    expect(previewKind("application/vnd.ms-excel", "a")).toBe("sheet");
    expect(previewKind(null, "mapa.ods")).toBe("sheet");
    expect(previewKind("text/csv", "mapa.csv")).toBe("csv");
  });

  test("nomes das colunas como no Excel", () => {
    expect([0, 25, 26, 27, 701, 702].map(columnName)).toEqual(["A", "Z", "AA", "AB", "ZZ", "AAA"]);
  });

  test("números alinhados à direita", () => {
    expect(looksNumeric("1 500,00")).toBe(true);
    expect(looksNumeric("12%")).toBe(true);
    expect(looksNumeric("DOC-1")).toBe(false);
    expect(looksNumeric("")).toBe(false);
  });

  test("lê a folha a partir da área usada, com células unidas e limites", async () => {
    const wb = await readWorkbook(book());
    expect(wb.SheetNames).toEqual(["Facturas", "Vazia"]);
    const d = await sheetData(wb, "Facturas");
    expect(d.firstRow).toBe(1);
    expect(d.firstCol).toBe(1);
    expect(d.rows[0][0]).toBe("Mapa de facturas");
    expect(d.rows[2]).toEqual(["DOC-1", "Ana", "1500"]);
    expect(d.merges.get("0:0")).toEqual({ rowSpan: 1, colSpan: 3 });
    expect(d.covered.has("0:1")).toBe(true);
    const cut = await sheetData(wb, "Facturas", 2, 2);
    expect(cut.rows.length).toBe(2);
    expect(cut.truncatedRows && cut.truncatedCols).toBe(true);
    expect((await sheetData(wb, "Vazia")).rows).toEqual([]);
  });
});
