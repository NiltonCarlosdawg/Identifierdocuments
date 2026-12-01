import { describe, expect, test } from "bun:test";
import { canAccessDocument } from "../services/attachment.service";
import type { AuthPayload } from "../middleware/auth";

const auth = (userId: string, tenantId: string, sectorId: string): AuthPayload => ({
  userId,
  tenantId,
  sectorId,
  roles: [],
});

const forbiddenTx = {
  query: new Proxy({}, {
    get() {
      throw new Error("admin não deve precisar de consultar partilhas");
    },
  }),
};

describe("admin do tenant em documentos sector_only", () => {
  test("admin descarrega sector_only de outro sector", async () => {
    const result = await canAccessDocument(
      forbiddenTx as any,
      auth("admin-a", "tenant-a", "sector-a"),
      "sector-b",
      "sector_only",
      "doc-b",
      "user-b",
      ["ORG_ADMIN"],
    );
    expect(result).toEqual({ allowed: true, restricted: false });
  });
  // A listagem do administrador (sector_only de outro setor, sem outras organizações) está em
  // documents-list-sql.integration.test.ts, contra a base de dados.
});
