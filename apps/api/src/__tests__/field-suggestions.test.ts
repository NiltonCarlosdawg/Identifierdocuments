/** Campos com confiança a partir do texto (P1 nº 10): padrões, datas, garantias de recusa. */
import { describe, expect, test } from "bun:test";
import { suggestFieldsFromText } from "../services/identifier-fields.service";

describe("sugestões a partir do texto", () => {
  test("lê NIF, total, moeda, validade e cliente de uma factura", () => {
    const text = [
      "FACTURA Nº 2026/12",
      "Cliente: Construções Kianda, Lda",
      "NIF: 5000123456",
      "Total a pagar: 1 250 000,50 Kz",
      "Válido até 31/12/2026",
    ].join("\n");
    const s = suggestFieldsFromText(text);
    expect(s.counterpartyNif).toMatchObject({ value: "5000123456", source: "label" });
    expect(s.counterpartyNif!.confidence).toBeGreaterThan(0.8);
    expect(s.amount).toMatchObject({ value: "1250000.50" });
    expect(s.currency).toMatchObject({ value: "AOA" });
    expect(s.validUntil).toMatchObject({ value: "2026-12-31" });
    expect(s.counterparty).toMatchObject({ value: "Construções Kianda, Lda" });
    expect(s.amount!.evidence).toContain("Total");
  });

  test("valor sem moeda baixa a confiança", () => {
    const s = suggestFieldsFromText("Montante: 500.000,00");
    expect(s.amount).toMatchObject({ value: "500000.00", confidence: 0.75 });
    expect(s.currency).toBeUndefined();
  });

  test("datas inválidas e NIF com letras a mais não passam", () => {
    expect(suggestFieldsFromText("Validade: 31/02/2026").validUntil).toBeUndefined();
    expect(suggestFieldsFromText("NIF: 12").counterpartyNif).toBeUndefined();
  });

  test("texto curto ou vazio não inventa campos", () => {
    expect(suggestFieldsFromText("")).toEqual({});
    expect(suggestFieldsFromText(null)).toEqual({});
    expect(suggestFieldsFromText("Fatura 1")).toEqual({});
  });

  test("não confunde o número da factura com o NIF", () => {
    const s = suggestFieldsFromText("FACTURA 2026/12\nTotal: 100,00 EUR");
    expect(s.counterpartyNif).toBeUndefined();
    expect(s.currency).toMatchObject({ value: "EUR" });
  });
});
