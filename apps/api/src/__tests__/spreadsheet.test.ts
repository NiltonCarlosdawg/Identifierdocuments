import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as XLSX from "xlsx";
import { isSpreadsheet, spreadsheetText } from "../lib/spreadsheet";
import { extractDocumentText, findIdentifierIndex, verifyDocumentContainsIdentifier } from "../services/document.service";

function workbook(bookType: "xlsx" | "xls" | "ods"): Buffer {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["Referência", "Valor"], ["DOC-FAT-2026-0001", 1500], ["Total", 1500]]), "Facturas");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["Notas"], ["Pago em Dezembro"]]), "Notas");
  return XLSX.write(wb, { type: "buffer", bookType });
}

describe("folhas de cálculo", () => {
  test("reconhece Excel e OpenDocument pelo tipo ou pela extensão", () => {
    expect(isSpreadsheet("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "a")).toBe(true);
    expect(isSpreadsheet("application/vnd.ms-excel", "a")).toBe(true);
    expect(isSpreadsheet("application/octet-stream", "Mapa.XLSX")).toBe(true);
    expect(isSpreadsheet("application/octet-stream", "mapa.ods")).toBe(true);
    expect(isSpreadsheet("application/pdf", "mapa.pdf")).toBe(false);
  });

  for (const bookType of ["xlsx", "xls", "ods"] as const) {
    test(`texto de todas as folhas (.${bookType})`, () => {
      const text = spreadsheetText(workbook(bookType));
      expect(text).toContain("Facturas");
      expect(text).toContain("DOC-FAT-2026-0001\t1500");
      expect(text).toContain("Pago em Dezembro");
      expect(findIdentifierIndex(text, "DOC-FAT-2026-0001")).toBeGreaterThanOrEqual(0);
    });
  }

  test("a verificação do identificador e a extracção lêem o ficheiro .xlsx", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "docid-xlsx-"));
    const file = path.join(dir, "mapa.xlsx");
    fs.writeFileSync(file, workbook("xlsx"));
    try {
      const v = await verifyDocumentContainsIdentifier(file, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "DOC-FAT-2026-0001");
      expect(v.found).toBe(true);
      expect(v.method).toBe("sheetjs");
      expect((await extractDocumentText(file, "application/octet-stream")).text).toContain("Pago em Dezembro");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
