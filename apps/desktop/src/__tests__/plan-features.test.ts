import { describe, expect, test } from "bun:test";
import { planHas } from "../interfaces/stores/planStore";

describe("funcionalidades do plano no desktop", () => {
  test("sem saber o plano (offline, API antiga) nada fica trancado", () => {
    expect(planHas(null, "assistant")).toBe(true);
  });
  test("com o plano conhecido, só o que ele inclui", () => {
    expect(planHas(["audit"], "audit")).toBe(true);
    expect(planHas(["audit"], "integrations")).toBe(false);
    expect(planHas([], "assistant")).toBe(false);
  });
});
