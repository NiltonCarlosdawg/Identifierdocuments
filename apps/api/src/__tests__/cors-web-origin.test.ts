import { describe, it, expect } from "bun:test";
import { allowedOrigins } from "../lib/cors";

describe("CORS da versão web", () => {
  it("aceita a origem da versão web quando WEB_APP_ORIGIN está definida", () => {
    expect(allowedOrigins({ NODE_ENV: "production", WEB_APP_ORIGIN: "https://app.docid.milvendas.ao" })).toContain("https://app.docid.milvendas.ao");
  });
  it("sem WEB_APP_ORIGIN, a origem não é aceite", () => {
    expect(allowedOrigins({ NODE_ENV: "production" })).not.toContain("https://app.docid.milvendas.ao");
  });
  it("em produção não aceita as origens de desenvolvimento", () => {
    expect(allowedOrigins({ NODE_ENV: "production" })).not.toContain("http://127.0.0.1:4173");
  });
});
