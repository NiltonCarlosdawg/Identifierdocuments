import { describe, expect, test } from "bun:test";
import { licenseChangesFromOrder } from "../services/order.service";

const decidedAt = new Date("2026-11-23T12:00:00Z");

describe("licenseChangesFromOrder", () => {
  test("saída do teste gratuito: 1 ano a partir da aprovação, com o limite do plano", () => {
    expect(licenseChangesFromOrder({ planId: "p1" }, { maxUsers: 20 }, { onFreePlan: true }, decidedAt)).toEqual({
      planId: "p1", maxUsers: 20, status: "active", validUntil: new Date("2027-11-23T12:00:00Z"),
    });
  });

  test("renovação de quem já paga: +365 dias a partir do fim actual", () => {
    expect(licenseChangesFromOrder({ planId: "p1" }, { maxUsers: 20 }, { onFreePlan: false }, decidedAt)).toEqual({
      planId: "p1", maxUsers: 20, status: "active", extendDays: 365,
    });
  });
});
