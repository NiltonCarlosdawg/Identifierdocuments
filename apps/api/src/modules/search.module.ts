import Elysia from "elysia";
import { Type as t } from "@sinclair/typebox";
import { and, asc, eq, ilike, or } from "drizzle-orm";
import { users } from "../db/schema";
import { getFreshRoles, requireAuth } from "../middleware/auth";
import { withTenant } from "../db/withTenant";
import { listIdentifiers } from "../services/identifier.service";
import { listDocumentsForApi } from "../services/attachment.service";
import { likePattern } from "../lib/like";
import { safeError } from "../lib/errors";

/**
 * Pesquisa global (Ctrl+K): identificadores, documentos e pessoas numa só chamada, com as mesmas
 * regras de acesso das listas (reaproveita listIdentifiers e listDocumentsForApi).
 */
export const searchModule = new (Elysia as any)({ prefix: "/search" })
  .use(requireAuth())

  .get("/", async ({ auth, tenantId, query, set }) => {
    const q = query.q.trim();
    if (q.length < 2) return { data: { identifiers: [], documents: [], people: [] } };
    try {
      return await withTenant(tenantId, async (tx) => {
        const roles = await getFreshRoles(auth!.userId, tenantId, tx);
        const [ids, docs] = [
          await listIdentifiers(tx, auth!, { q, page: 1, limit: 5 }),
          await listDocumentsForApi(tx, auth!, { tenantId, q, page: 1, limit: 5, roleNames: roles }),
        ];
        // Pessoas: só quem gere utilizadores (administrador: todos; supervisor: o seu setor).
        let people: { id: string; fullName: string; email: string }[] = [];
        const isAdmin = roles.includes("ORG_ADMIN");
        if (isAdmin || roles.includes("SECTOR_SUPERVISOR")) {
          const conds = [eq(users.tenantId, tenantId), or(ilike(users.fullName, likePattern(q)), ilike(users.email, likePattern(q)))!];
          if (!isAdmin) {
            const [me] = await tx.select({ sectorId: users.sectorId }).from(users).where(eq(users.id, auth!.userId));
            if (me?.sectorId) conds.push(eq(users.sectorId, me.sectorId));
          }
          people = await tx.select({ id: users.id, fullName: users.fullName, email: users.email }).from(users)
            .where(and(...conds)).orderBy(asc(users.fullName)).limit(5);
        }
        return {
          data: {
            identifiers: ids.data.map((i: any) => ({ id: i.id, identifier: i.identifier, categoryName: i.category?.name ?? null, issuedTo: i.issuedTo ?? null, status: i.status })),
            identifiersTotal: ids.meta.total,
            documents: docs.data.map((d: any) => ({ id: d.id, filename: d.filename, identifier: d.identifier?.identifier ?? null, matchedInText: d.matchedInText })),
            documentsTotal: docs.meta.total,
            people,
          },
        };
      });
    } catch (err) {
      set.status = 500;
      return { error: { code: "INTERNAL_ERROR", message: safeError(err) } };
    }
  }, {
    query: t.Object({ q: t.String({ maxLength: 100 }) }),
    detail: { summary: "Pesquisa global (identificadores, documentos, pessoas)", tags: ["Pesquisa"] },
  });
