/** Construtor de planos (0052): funcionalidades por plano e limite de identificadores por utilizador. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import Elysia from "elysia";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "../db";
import { withTenant } from "../db/withTenant";
import { organizations, plans, roles, sectors, userRoles, users } from "../db/schema";
import { authMiddleware } from "../middleware/auth";
import { tenantMiddleware } from "../middleware/tenant";
import { authModule } from "../modules/auth.module";
import { identifiersModule } from "../modules/identifiers.module";
import { integrationImportModule, integrationKeysModule } from "../modules/integrations.module";
import { assistantModule } from "../modules/assistant.module";
import { auditModule } from "../modules/audit.module";
import { whatsappMeModule } from "../modules/whatsapp.module";
import { tenantsModule } from "../modules/tenants.module";
import { hashPassword } from "../lib/password";

const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const password = "testpass123";
const adminEmail = `pf-a-${tag}@test.com`, userEmail = `pf-u-${tag}@test.com`;
let orgId = "", planId = "", adminToken = "", userToken = "";

const app = new (Elysia as any)().use(authMiddleware).use(tenantMiddleware).use(authModule).use(identifiersModule)
  .use(integrationKeysModule).use(integrationImportModule).use(assistantModule).use(auditModule)
  .use(whatsappMeModule).use(tenantsModule);

async function call(path: string, opts: { method?: string; token?: string; json?: unknown } = {}) {
  const headers: Record<string, string> = {};
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  let body: BodyInit | undefined;
  if (opts.json !== undefined) { headers["content-type"] = "application/json"; body = JSON.stringify(opts.json); }
  const res = await app.handle(new Request(`http://localhost${path}`, { method: opts.method ?? "GET", headers, body }));
  return { status: res.status, json: await res.json().catch(() => null) };
}
const login = async (email: string) => (await call("/auth/login", { method: "POST", json: { email, password } })).json.data.token as string;
const generate = (token: string) => call("/identifiers/generate", { method: "POST", token, json: { categoryId: "PROP", origin: "digital" } });

beforeAll(async () => {
  // Plano "básico": sem funcionalidades extra e 2 identificadores por utilizador e por mês.
  const [plan] = await db.insert(plans).values({
    name: `Básico ${tag}`, price: 0, maxUsers: 5, monthlyOnlineIdentifiers: 100, offlineBudgetPerMachine: 10,
    features: [], monthlyIdentifiersPerUser: 2,
  }).returning();
  planId = plan.id;
  const [org] = await db.insert(organizations).values({ name: `Planos ${tag}`, slug: `pf-${tag}`, identifierPrefix: "PF", planId }).returning();
  orgId = org.id;
  const hash = await hashPassword(password);
  const [adminRole] = await db.select().from(roles).where(and(eq(roles.name, "ORG_ADMIN"), isNull(roles.tenantId))).limit(1);
  await withTenant(orgId, async (tx) => {
    const [s] = await tx.insert(sectors).values({ tenantId: orgId, name: "Geral", code: "GER" }).returning();
    const past = new Date(Date.now() - 60_000);
    const [a] = await tx.insert(users).values({ tenantId: orgId, sectorId: s.id, email: adminEmail, passwordHash: hash, fullName: "Admin Planos", tokensValidAfter: past }).returning();
    await tx.insert(users).values({ tenantId: orgId, sectorId: s.id, email: userEmail, passwordHash: hash, fullName: "Pessoa", tokensValidAfter: past });
    await tx.insert(userRoles).values({ userId: a.id, roleId: adminRole.id });
  });
  adminToken = await login(adminEmail);
  userToken = await login(userEmail);
});

afterAll(async () => {
  // A organização fica (tem dados ligados); o plano deixa de estar activo para não aparecer no site.
  await db.update(plans).set({ active: false }).where(eq(plans.id, planId));
});

describe("funcionalidades do plano", () => {
  test("a app sabe o que o plano inclui e os limites", async () => {
    const me = await call("/tenants/me", { token: userToken });
    expect(me.status).toBe(200);
    expect(me.json.data.subscription).toMatchObject({
      features: [],
      limits: { maxUsers: 5, monthlyIdentifiers: 100, monthlyIdentifiersPerUser: 2 },
    });
  });

  test("sem a funcionalidade no plano: 403 PLAN_FEATURE_LOCKED", async () => {
    const locked = [
      await call("/integrations/keys", { token: adminToken }),
      await call("/assistant/ask", { method: "POST", token: userToken, json: { question: "Olá" } }),
      await call("/audit", { token: adminToken }),
      await call("/audit/export?format=csv", { token: adminToken }),
      await call("/me/whatsapp", { method: "POST", token: userToken, json: { phone: "+244923000000", consent: true } }),
    ];
    for (const r of locked) {
      expect(r.status).toBe(403);
      expect(r.json.error.code).toBe("PLAN_FEATURE_LOCKED");
    }
  });

  test("o básico continua: histórico de um documento e desligar o WhatsApp", async () => {
    expect((await call("/audit?resourceId=qualquer", { token: adminToken })).status).toBe(200);
    expect((await call("/me/whatsapp", { token: userToken })).status).toBe(200);
    expect((await call("/me/whatsapp", { method: "DELETE", token: userToken })).status).toBe(200);
  });

  test("ligar funcionalidades no plano liberta essas rotas logo, e só essas", async () => {
    await db.update(plans).set({ features: ["integrations", "audit"] }).where(eq(plans.id, planId));
    try {
      expect((await call("/integrations/keys", { token: adminToken })).status).toBe(200);
      expect((await call("/audit", { token: adminToken })).status).toBe(200);
      // Só as escolhidas: o assistente continua fora.
      expect((await call("/assistant/ask", { method: "POST", token: userToken, json: { question: "Olá" } })).json?.error?.code).toBe("PLAN_FEATURE_LOCKED");
    } finally {
      await db.update(plans).set({ features: [] }).where(eq(plans.id, planId));
    }
  });
});

describe("identificadores por utilizador", () => {
  test("cada utilizador gera até ao limite do plano; os outros continuam", async () => {
    expect((await generate(userToken)).status).toBe(200);
    expect((await generate(userToken)).status).toBe(200);
    const third = await generate(userToken);
    expect(third.status).toBe(403);
    expect(third.json.error.code).toBe("IDENTIFIER_USER_QUOTA_EXCEEDED");
    // O limite é de cada pessoa: o administrador ainda gera.
    expect((await generate(adminToken)).status).toBe(200);
  });

  test("sem limite por utilizador (null) só conta o da organização", async () => {
    await db.update(plans).set({ monthlyIdentifiersPerUser: null }).where(eq(plans.id, planId));
    try {
      expect((await generate(userToken)).status).toBe(200);
    } finally {
      await db.update(plans).set({ monthlyIdentifiersPerUser: 2 }).where(eq(plans.id, planId));
    }
  });
});
