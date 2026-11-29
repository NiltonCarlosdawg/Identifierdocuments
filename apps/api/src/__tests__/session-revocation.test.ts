/** Um token deixa de valer logo que a sessão é terminada, e não só quando expira (BACKLOG, Fase 18). */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import Elysia from "elysia";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { withTenant } from "../db/withTenant";
import { organizations, plans, users } from "../db/schema";
import {
  authMiddleware, invalidateUserSession, isTokenRevoked, revokeUserSessions, signToken,
} from "../middleware/auth";
import { authModule } from "../modules/auth.module";

const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
let orgId = "";
let userId = "";

const app = new (Elysia as any)()
  .use(authMiddleware)
  .get("/whoami", ({ auth, set }: any) => {
    if (!auth) { set.status = 401; return { error: "UNAUTHORIZED" }; }
    return { userId: auth.userId };
  })
  .use(authModule);

const call = (token: string, path = "/whoami", method = "GET") =>
  app.handle(new Request(`http://localhost${path}`, { method, headers: { authorization: `Bearer ${token}` } }));
const newToken = () => signToken({ userId, tenantId: orgId, sectorId: null, roles: [] });
const nextSecond = () => Bun.sleep(1100 - (Date.now() % 1000)); // o iat do JWT é em segundos

beforeAll(async () => {
  const [plan] = await db.select().from(plans).where(eq(plans.isFree, true)).limit(1);
  const [org] = await db.insert(organizations).values({ name: `SR ${tag}`, slug: `sr-${tag}`, identifierPrefix: "SR", planId: plan.id }).returning();
  orgId = org.id;
  const [u] = await withTenant(orgId, (tx) => tx.insert(users).values({
    tenantId: orgId, email: `sr-${tag}@test.com`, passwordHash: "x", fullName: "SR",
    tokensValidAfter: new Date(Date.now() - 60_000),
  }).returning());
  userId = u.id;
});

afterAll(async () => {
  await withTenant(orgId, (tx) => tx.delete(users).where(eq(users.id, userId)));
  await db.delete(organizations).where(eq(organizations.id, orgId));
});

describe("isTokenRevoked", () => {
  test("regra: activo e emitido depois do tokens_valid_after", () => {
    expect(isTokenRevoked({ issuedAt: 100 }, { isActive: true, validAfterSeconds: 100 })).toBe(false);
    expect(isTokenRevoked({ issuedAt: 99 }, { isActive: true, validAfterSeconds: 100 })).toBe(true);
    expect(isTokenRevoked({ issuedAt: 200 }, { isActive: false, validAfterSeconds: 100 })).toBe(true);
    expect(isTokenRevoked({ issuedAt: undefined }, { isActive: true, validAfterSeconds: 100 })).toBe(true);
    expect(isTokenRevoked({ issuedAt: 200 }, null)).toBe(true); // utilizador apagado
  });
});

describe("sessões terminadas em cada pedido", () => {
  test("terminar as sessões corta logo um token ainda dentro da validade; um token novo funciona", async () => {
    const stolen = await newToken();
    expect((await call(stolen)).status).toBe(200);

    await withTenant(orgId, (tx) => revokeUserSessions(tx, userId));
    expect((await call(stolen)).status).toBe(401);

    await nextSecond(); await nextSecond(); // passa o +1 s do revokeUserSessions
    expect((await call(await newToken())).status).toBe(200);
  });

  test("POST /auth/logout-all termina também a própria sessão", async () => {
    await nextSecond();
    const token = await newToken();
    expect((await call(token, "/auth/logout-all", "POST")).status).toBe(200);
    expect((await call(token)).status).toBe(401);
  });

  test("utilizador desactivado: o token deixa de valer assim que a cache é limpa", async () => {
    await nextSecond(); await nextSecond();
    const token = await newToken();
    expect((await call(token)).status).toBe(200); // estado fica em cache
    await withTenant(orgId, (tx) => tx.update(users).set({ isActive: false }).where(eq(users.id, userId)));
    invalidateUserSession(userId);
    expect((await call(token)).status).toBe(401);
    await withTenant(orgId, (tx) => tx.update(users).set({ isActive: true }).where(eq(users.id, userId)));
    invalidateUserSession(userId);
    expect((await call(token)).status).toBe(200);
  });
});
