import { describe, expect, test } from "bun:test";
import { labelsHtml } from "../shared/helpers/printLabels";

describe("labelsHtml", () => {
  test("uma etiqueta por identificador, com o texto escapado", () => {
    const html = labelsHtml([
      { identifier: "VL-PROP-2026-1202-001", category: "Proposta", issuedTo: "Sonangol <EP>", date: "02/12/2026" },
      { identifier: "VL-FAT-2026-1202-002" },
    ]);
    expect(html.match(/class="label"/g)).toHaveLength(2);
    expect(html).toContain("Sonangol &lt;EP&gt;");
    expect(html).not.toContain("<EP>");
    expect(html).toContain("size: A4");
  });
});
