import Elysia from "elysia";
import { and, count, desc, eq } from "drizzle-orm";
import { identifiers, categories } from "../db/schema";
import { requireAuth } from "../middleware/auth";
import { withTenant } from "../db/withTenant";
import { safeError } from "../lib/errors";

/**
 * Dashboard centrado no trabalho de quem entra: os números que gerou há pouco e os que ainda
 * esperam pelo documento. (Aprovações pendentes e documentos a expirar vêm de /approvals e
 * /documents?validity=expiring, que já aplicam as regras de acesso.)
 */
export const dashboardModule = new (Elysia as any)({ prefix: "/dashboard" })
  .use(requireAuth())

  .get("/me", async ({ auth, tenantId, set }) => {
    try {
      return await withTenant(tenantId, async (tx) => {
        const mine = and(eq(identifiers.tenantId, tenantId), eq(identifiers.createdBy, auth!.userId));
        const cols = {
          id: identifiers.id, identifier: identifiers.identifier, status: identifiers.status,
          issuedTo: identifiers.issuedTo, createdAt: identifiers.createdAt, categoryName: categories.name,
        };
        const recent = await tx.select(cols).from(identifiers)
          .leftJoin(categories, eq(categories.id, identifiers.categoryId))
          .where(mine).orderBy(desc(identifiers.createdAt)).limit(5);
        // "active" = gerado, ainda sem documento anexado.
        const waiting = and(mine, eq(identifiers.status, "active"));
        const [{ total }] = await tx.select({ total: count() }).from(identifiers).where(waiting);
        const toAttach = await tx.select(cols).from(identifiers)
          .leftJoin(categories, eq(categories.id, identifiers.categoryId))
          .where(waiting).orderBy(desc(identifiers.createdAt)).limit(5);
        return { data: { recent, toAttach: { total: Number(total), items: toAttach } } };
      });
    } catch (err) {
      set.status = 500;
      return { error: { code: "INTERNAL_ERROR", message: safeError(err) } };
    }
  }, { detail: { summary: "O meu trabalho (dashboard)", tags: ["Dashboard"] } });
