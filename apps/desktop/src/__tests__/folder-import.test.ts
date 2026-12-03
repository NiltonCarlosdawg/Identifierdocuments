import { describe, expect, test } from "bun:test";
import { importable, referenceFromPath, ruleFor } from "../shared/folderImport";

describe("importação automática das pastas", () => {
  const rules = {
    "C:\\Primavera\\PDF": { categoryId: "FAT", system: "Primavera" },
    "C:\\Primavera\\PDF\\Recibos": { categoryId: "REC", system: "Primavera" },
    "/home/ana/Exportados/": { categoryId: "GUE", system: "PHC" },
  };

  test("a pasta mais próxima decide, também em subpastas e sem distinguir maiúsculas no Windows", () => {
    expect(ruleFor("C:\\Primavera\\PDF\\FA 2026_1.pdf", rules)?.categoryId).toBe("FAT");
    expect(ruleFor("c:/primavera/pdf/Recibos/RE 1.pdf", rules)?.categoryId).toBe("REC");
    expect(ruleFor("/home/ana/Exportados/2026/GR 5.pdf", rules)?.system).toBe("PHC");
    expect(ruleFor("C:\\Primavera\\PDFs\\FA 1.pdf", rules)).toBeNull(); // outra pasta com nome parecido
    expect(ruleFor("/home/ana/exportados/GR 5.pdf", rules)).toBeNull(); // Linux distingue maiúsculas
  });

  test("referência = nome do ficheiro sem extensão; só PDF e imagens", () => {
    expect(referenceFromPath("C:\\Primavera\\PDF\\FA 2026_0042.pdf")).toBe("FA 2026_0042");
    expect(referenceFromPath("/x/y/recibo.final.PDF")).toBe("recibo.final");
    expect(importable("a.PDF")).toBe(true);
    expect(importable("a.jpeg")).toBe(true);
    expect(importable("a.docx")).toBe(false);
  });
});
