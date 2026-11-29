/**
 * Pedidos de subscrição: token de checkout single-use, fallback e notificação.
 * Self-contained: arranca a API numa porta própria e mata-a no fim.
 * TABELAS GLOBAIS — orders/plans/organizations sem withTenant nas queries directas.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawn, type Subprocess } from "bun";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { decodeJwt, SignJWT } from "jose";

import { db } from "../db";
import { withTenant } from "../db/withTenant";
import { auditLogs, documents, emailLogs, identifiers, orders, organizations, plans, providerUsers, roles, sectors, userRoles, users } from "../db/schema";
import { hashPassword } from "../lib/password";
import { signProviderToken } from "../middleware/auth";

/** Campos de licença só mudam com app.license_admin (trigger LIC02), como na plataforma. */
function setOrg(tenantId: string, fields: Record<string, unknown>) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('app.license_admin', 'on', true)`);
    await tx.update(organizations).set(fields).where(eq(organizations.id, tenantId));
  });
}

const API_ROOT = join(import.meta.dir, "..", "..");
const TEST_PORT = process.env.ORDERS_TEST_PORT || "3110";
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const RUN_ID = Date.now().toString(36);
const SLUG = `orders-tenant-${RUN_ID}`;
const ADMIN_EMAIL = `orders-admin-${RUN_ID}@test.docid`;
const PROVIDER_EMAIL = `orders-provider-${RUN_ID}@test.docid`;
const TENANT_NAME = `Pedidos Org ${RUN_ID}`;
const PASSWORD = "testpass123";
const DAY_MS = 24 * 60 * 60 * 1000;

let serverProc: Subprocess | null = null;
let adminToken = "";
let adminUserId = "";
let providerToken = "";
let providerUserId = "";
let tenantId = "";
let paidPlanId = "";
let upgradePlanId = "";
let freePlanId = "";
let inactivePlanId = "";
let firstApprovedOrderId = "";

type AnyBody = Record<string, any>;

async function api<T = AnyBody>(
  path: string,
  opts: RequestInit & { token?: string } = {},
): Promise<{ status: number; body: T }> {
  const headers: Record<string, string> = { ...(opts.headers as Record<string, string>) };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.body) headers["Content-Type"] = "application/json";
  const res = await fetch(`${BASE}${path}`, { ...opts, headers });
  const body = await res.json();
  return { status: res.status, body: body as T };
}

async function waitForApi(maxMs = 20000): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < maxMs) {
    try {
      const res = await fetch(`${BASE}/`);
      if (res.ok) return true;
    } catch {
      /* retry */
    }
    await Bun.sleep(300);
  }
  return false;
}

async function checkoutToken(): Promise<string> {
  const res = await api<{ token: string; url: string }>("/subscriptions/checkout-token", {
    method: "POST",
    token: adminToken,
    body: JSON.stringify({}),
  });
  expect(res.status).toBe(200);
  expect(res.body.token).toBeTruthy();
  return res.body.token;
}

type OrderFields = {
  planId: string;
  paymentMethod: "multicaixa" | "transfer" | "send_order";
  phone: string;
  contactEmail: string;
};

function orderBody(planId = paidPlanId): OrderFields {
  return {
    planId,
    paymentMethod: "multicaixa",
    phone: "912345678",
    contactEmail: `contacto-${RUN_ID}@test.docid`,
  };
}

async function newPendingOrder(planId = paidPlanId): Promise<string> {
  const res = await api<any>("/orders", {
    method: "POST",
    body: JSON.stringify({ ...orderBody(planId), tenantSlug: SLUG }),
  });
  expect(res.status).toBe(200);
  return res.body.orderId;
}

function approve(orderId: string) {
  return api<any>(`/provider/orders/${orderId}/approve`, { method: "POST", token: providerToken });
}

function reject(orderId: string, body: Record<string, unknown>) {
  return api<any>(`/provider/orders/${orderId}/reject`, {
    method: "POST", token: providerToken, body: JSON.stringify(body),
  });
}

beforeAll(async () => {
  const [free] = await db.select().from(plans).where(eq(plans.isFree, true)).limit(1);
  expect(free).toBeTruthy();
  freePlanId = free.id;

  const [paid] = await db.insert(plans).values({
    name: `Pedidos pago ${RUN_ID}`,
    price: 250000,
    maxUsers: 10,
    monthlyOnlineIdentifiers: 500,
    offlineBudgetPerMachine: 1000,
  }).returning();
  paidPlanId = paid.id;

  // Plano de upgrade: headroom para o teste de geração pós-aprovação e para renovação.
  const [upgrade] = await db.insert(plans).values({
    name: `Pedidos upgrade ${RUN_ID}`,
    price: 400000,
    maxUsers: 20,
    monthlyOnlineIdentifiers: 500,
    offlineBudgetPerMachine: 1000,
  }).returning();
  upgradePlanId = upgrade.id;

  const [inactive] = await db.insert(plans).values({
    name: `Pedidos inactivo ${RUN_ID}`,
    price: 250000,
    maxUsers: 10,
    monthlyOnlineIdentifiers: 500,
    offlineBudgetPerMachine: 1000,
    active: false,
  }).returning();
  inactivePlanId = inactive.id;

  const [provider] = await db.insert(providerUsers).values({
    email: PROVIDER_EMAIL,
    passwordHash: await hashPassword(PASSWORD),
    name: "Provedora Teste",
  }).returning();
  providerUserId = provider.id;
  providerToken = await signProviderToken({ id: provider.id, email: provider.email });

  serverProc = spawn({
    cmd: ["bun", "src/index.ts"],
    cwd: API_ROOT,
    stdout: "pipe",
    stderr: "pipe",
    // Sem SMTP: mailer cai para log; NODE_ENV=test desactiva rate limit.
    env: { ...process.env, PORT: TEST_PORT, NODE_ENV: "test", SMTP_HOST: "", ALLOW_PUBLIC_ONBOARDING: "true" },
  });
  if (!(await waitForApi())) throw new Error("API não está disponível em " + BASE);

  const created = await api<any>("/tenants", {
    method: "POST",
    body: JSON.stringify({
      name: TENANT_NAME,
      slug: SLUG,
      adminEmail: ADMIN_EMAIL,
      adminPassword: PASSWORD,
      identifierPrefix: "PED",
      termsAccepted: true,
    }),
  });
  expect(created.status).toBe(200);
  tenantId = created.body.data.id;

  const login = await api<any>("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: ADMIN_EMAIL, password: PASSWORD }),
  });
  expect(login.status).toBe(200);
  adminToken = login.body.data.token;
  expect(login.body.data.user.roles).toContain("ORG_ADMIN");
  const [adminUser] = await db.select({ id: users.id }).from(users)
    .where(eq(users.email, ADMIN_EMAIL)).limit(1);
  adminUserId = adminUser.id;
}, 45000);

afterAll(async () => {
  serverProc?.kill(9);
  if (tenantId) {
    // Tabela global: SEM withTenant.
    await db.delete(orders).where(eq(orders.tenantId, tenantId));
    await withTenant(tenantId, async (tx) => {
      await tx.delete(auditLogs).where(eq(auditLogs.tenantId, tenantId));
      await tx.delete(emailLogs).where(eq(emailLogs.tenantId, tenantId));
      await tx.delete(documents).where(eq(documents.tenantId, tenantId));
      await tx.delete(identifiers).where(eq(identifiers.tenantId, tenantId));
      await tx.delete(userRoles).where(
        sql`${userRoles.userId} IN (SELECT ${users.id} FROM ${users} WHERE ${users.tenantId} = ${tenantId})`,
      );
      await tx.delete(users).where(eq(users.tenantId, tenantId));
      await tx.delete(roles).where(eq(roles.tenantId, tenantId));
      await tx.delete(sectors).where(eq(sectors.tenantId, tenantId));
      await tx.delete(organizations).where(eq(organizations.id, tenantId));
    });
  }
  await db.delete(orders).where(sql`${orders.companyName} LIKE ${`%${RUN_ID}%`}`);
  if (providerUserId) await db.delete(providerUsers).where(eq(providerUsers.id, providerUserId));
  if (paidPlanId) await db.delete(plans).where(eq(plans.id, paidPlanId));
  if (upgradePlanId) await db.delete(plans).where(eq(plans.id, upgradePlanId));
  if (inactivePlanId) await db.delete(plans).where(eq(plans.id, inactivePlanId));
});

describe("token de checkout", () => {
  test("admin obtém token assinado com purpose/audience/48h e url da landing", async () => {
    const res = await api<{ token: string; url: string }>("/subscriptions/checkout-token", {
      method: "POST",
      token: adminToken,
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(200);
    const claims = decodeJwt(res.body.token);
    expect(claims.purpose).toBe("checkout");
    expect(claims.tenantId).toBe(tenantId);
    expect(claims.aud).toBe("docid-checkout");
    expect(claims.iss).toBe("docid-api");
    expect(typeof claims.jti).toBe("string");
    expect((claims.exp ?? 0) - (claims.iat ?? 0)).toBe(48 * 3600);
    expect(res.body.url).toContain("/?pedido=");
    expect(res.body.url).toContain(res.body.token);
  });

  test("GET /subscriptions/checkout devolve o nome do tenant; token inválido/expirado é 401", async () => {
    const token = await checkoutToken();
    const ok = await api<any>(`/subscriptions/checkout?token=${encodeURIComponent(token)}`);
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ tenantName: TENANT_NAME });

    const bad = await api<any>("/subscriptions/checkout?token=nao-e-um-jwt");
    expect(bad.status).toBe(401);
    expect(bad.body.error).toEqual({
      code: "INVALID_TOKEN",
      message: "Token de checkout inválido ou expirado.",
    });

    const secret = new TextEncoder().encode(process.env.JWT_SECRET!);
    const expired = await new SignJWT({ purpose: "checkout", tenantId, jti: randomUUID() })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt(Math.floor(Date.now() / 1000) - 7200)
      .setExpirationTime(Math.floor(Date.now() / 1000) - 3600)
      .setIssuer("docid-api")
      .setAudience("docid-checkout")
      .sign(secret);
    const expiredRes = await api<any>(`/subscriptions/checkout?token=${encodeURIComponent(expired)}`);
    expect(expiredRes.status).toBe(401);
    expect(expiredRes.body.error?.code).toBe("INVALID_TOKEN");
  });

  test("sem auth, checkout-token é 401; sem ORG_ADMIN é 403", async () => {
    const noAuth = await api<any>("/subscriptions/checkout-token", {
      method: "POST",
      body: JSON.stringify({}),
    });
    expect(noAuth.status).toBe(401);
    expect(noAuth.body.error?.code).toBe("UNAUTHORIZED");

    // Utilizador real: um token de um utilizador que não existe é recusado logo com 401.
    const [member] = await withTenant(tenantId, (tx) => tx.insert(users).values({
      tenantId, email: `orders-member-${RUN_ID}@test.docid`, passwordHash: "x", fullName: "Membro",
      tokensValidAfter: new Date(Date.now() - 60_000),
    }).returning());
    const memberToken = await new SignJWT({
      userId: member.id, tenantId, sectorId: null, roles: ["MEMBER"],
    })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt()
      .setIssuer("docid-api")
      .setAudience("docid-desktop")
      .setExpirationTime("15m")
      .sign(new TextEncoder().encode(process.env.JWT_SECRET!));
    const res = await api<any>("/subscriptions/checkout-token", {
      method: "POST",
      token: memberToken,
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(403);
    expect(res.body.error?.code).toBe("FORBIDDEN");
  });
});

describe("criação de pedidos", () => {
  test("com token + plano pago cria pedido pending e guarda o jti", async () => {
    const token = await checkoutToken();
    const claims = decodeJwt(token);
    const res = await api<any>("/orders", {
      method: "POST",
      body: JSON.stringify({ ...orderBody(), token }),
    });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ orderId: expect.any(String), status: "pending" });

    // Tabela global: SEM withTenant.
    const [row] = await db.select().from(orders).where(eq(orders.id, res.body.orderId));
    expect(row).toMatchObject({
      tenantId,
      planId: paidPlanId,
      paymentMethod: "multicaixa",
      phone: "912345678",
      contactEmail: `contacto-${RUN_ID}@test.docid`,
      status: "pending",
      checkoutJti: claims.jti,
    });
  });

  test("repetir o mesmo token dá 409 TOKEN_USED", async () => {
    const token = await checkoutToken();
    const body = JSON.stringify({ ...orderBody(), token });
    expect((await api<any>("/orders", { method: "POST", body })).status).toBe(200);
    const again = await api<any>("/orders", { method: "POST", body });
    expect(again.status).toBe(409);
    expect(again.body.error).toEqual({
      code: "TOKEN_USED",
      message: "Este token de checkout já foi utilizado.",
    });
  });

  test("sem token, fallback por slug e por email de utilizador existente", async () => {
    const bySlug = await api<any>("/orders", {
      method: "POST",
      body: JSON.stringify({ ...orderBody(), tenantSlug: SLUG }),
    });
    expect(bySlug.status).toBe(200);

    const byEmail = await api<any>("/orders", {
      method: "POST",
      body: JSON.stringify({ ...orderBody(), tenantEmail: ADMIN_EMAIL }),
    });
    expect(byEmail.status).toBe(200);

    for (const id of [bySlug.body.orderId, byEmail.body.orderId]) {
      const [row] = await db.select().from(orders).where(eq(orders.id, id));
      expect(row.tenantId).toBe(tenantId);
      expect(row.checkoutJti).toBeTruthy();
    }
  });

  test("tenant inexistente (slug/email) dá 404 TENANT_NOT_FOUND", async () => {
    const byEmail = await api<any>("/orders", {
      method: "POST",
      body: JSON.stringify({ ...orderBody(), tenantEmail: `ninguem-${RUN_ID}@test.docid` }),
    });
    expect(byEmail.status).toBe(404);
    expect(byEmail.body.error).toEqual({
      code: "TENANT_NOT_FOUND",
      message: "Organização não encontrada.",
    });

    const bySlug = await api<any>("/orders", {
      method: "POST",
      body: JSON.stringify({ ...orderBody(), tenantSlug: `sem-este-slug-${RUN_ID}` }),
    });
    expect(bySlug.status).toBe(404);
    expect(bySlug.body.error?.code).toBe("TENANT_NOT_FOUND");
  });

  test("plano free, inactivo ou inexistente dá 404 PLAN_NOT_FOUND", async () => {
    for (const planId of [freePlanId, inactivePlanId, randomUUID()]) {
      const res = await api<any>("/orders", {
        method: "POST",
        body: JSON.stringify({ ...orderBody(planId), tenantSlug: SLUG }),
      });
      expect(res.status).toBe(404);
      expect(res.body.error).toEqual({
        code: "PLAN_NOT_FOUND",
        message: "Plano não encontrado.",
      });
    }
  });

  test("sem telefone ou email de contacto: 422 VALIDATION_ERROR e nenhum pedido criado", async () => {
    const countSql = sql<number>`count(*)::int`;
    const [before] = await db.select({ n: countSql }).from(orders).where(eq(orders.tenantId, tenantId));

    for (const campo of ["phone", "contactEmail"]) {
      const body: AnyBody = { ...orderBody(), tenantSlug: SLUG };
      delete body[campo];
      const res = await api<any>("/orders", { method: "POST", body: JSON.stringify(body) });
      expect(res.status).toBe(422);
      expect(res.body.error).toEqual({
        code: "VALIDATION_ERROR",
        message: "Dados inválidos.",
      });
    }

    const [after] = await db.select({ n: countSql }).from(orders).where(eq(orders.tenantId, tenantId));
    expect(after.n).toBe(before.n);
  });

  test("sem SMTP, createOrder não lança e devolve log", async () => {
    // Import dinâmico: o serviço é testável sem HTTP.
    const { createOrder } = await import("../services/order.service");
    const result = await createOrder({ ...orderBody(), tenantSlug: SLUG });
    expect(result.status).toBe("pending");
    expect(result.orderId).toBeTruthy();

    const [row] = await db.select().from(orders).where(eq(orders.id, result.orderId));
    expect(row.tenantId).toBe(tenantId);
  });
});

describe("pedidos de clientes novos (sem conta)", () => {
  const company = `Empresa Nova ${RUN_ID}`;
  let leadId = "";

  test("sem organização nem nome da empresa: 400 COMPANY_REQUIRED", async () => {
    const res = await api<any>("/orders", { method: "POST", body: JSON.stringify(orderBody()) });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("COMPANY_REQUIRED");
  });

  test("com o nome da empresa cria pedido pending sem organização", async () => {
    const res = await api<any>("/orders", {
      method: "POST",
      body: JSON.stringify({ ...orderBody(), companyName: company, contactName: "Ana Teste" }),
    });
    expect(res.status).toBe(200);
    leadId = res.body.orderId;
    const [row] = await db.select().from(orders).where(eq(orders.id, leadId));
    expect(row.tenantId).toBeNull();
    expect(row.companyName).toBe(company);
    expect(row.contactName).toBe("Ana Teste");
    expect(row.status).toBe("pending");
  });

  test("o painel lista-o como cliente novo", async () => {
    const res = await api<any>("/provider/orders", { token: providerToken });
    expect(res.status).toBe(200);
    const lead = res.body.find((o: any) => o.id === leadId);
    expect(lead.isNewCustomer).toBe(true);
    expect(lead.tenantName).toContain(company);
    expect(lead.tenantName).toContain("cliente novo");
  });

  test("não se aprova sem organização (409); rejeita-se com motivo", async () => {
    const ap = await approve(leadId);
    expect(ap.status).toBe(409);
    expect(ap.body.error.code).toBe("ORDER_WITHOUT_TENANT");

    const rj = await reject(leadId, { reason: "Contactado por telefone; conta criada à parte." });
    expect(rj.status).toBe(200);
    const [row] = await db.select().from(orders).where(eq(orders.id, leadId));
    expect(row.status).toBe("rejected");
  });
});

describe("aprovação e rejeição de pedidos (painel)", () => {
  async function currentOrg() {
    const [row] = await db.select().from(organizations).where(eq(organizations.id, tenantId)).limit(1);
    return row;
  }

  test("aprovar (saída do teste): pedido approved, plano novo e licença ≈ now+365d", async () => {
    const orderId = await newPendingOrder();
    const antes = Date.now();
    const res = await approve(orderId);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ orderId, status: "approved" });

    const [order] = await db.select().from(orders).where(eq(orders.id, orderId));
    expect(order).toMatchObject({ status: "approved", decidedBy: providerUserId });
    expect(order.decidedAt).toBeTruthy();

    const org = await currentOrg();
    expect(org.licenseStatus).toBe("active");
    expect(org.planId).toBe(paidPlanId);
    expect(org.licenseMaxUsers).toBe(10); // limite do plano pago
    const dias = (org.licenseValidUntil!.getTime() - antes) / DAY_MS;
    expect(dias).toBeGreaterThan(364.9);
    expect(dias).toBeLessThan(365.1);
    firstApprovedOrderId = orderId;
  });

  test("2.ª aprovação do mesmo pedido: 409 ORDER_NOT_PENDING", async () => {
    const res = await approve(firstApprovedOrderId);
    expect(res.status).toBe(409);
    expect(res.body.error).toEqual({
      code: "ORDER_NOT_PENDING",
      message: "Este pedido já foi decidido.",
    });
  });

  test("rejeitar com motivo: pedido rejected, reason guardado, tenant intacto", async () => {
    const orderId = await newPendingOrder();
    const antes = await currentOrg();
    const semMotivo = await reject(orderId, {});
    expect(semMotivo.status).toBe(422);
    expect(semMotivo.body.error?.code).toBe("VALIDATION_ERROR");

    const res = await reject(orderId, { reason: "Pagamento não confirmado." });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ orderId, status: "rejected" });

    const [order] = await db.select().from(orders).where(eq(orders.id, orderId));
    expect(order).toMatchObject({
      status: "rejected",
      rejectReason: "Pagamento não confirmado.",
      decidedBy: providerUserId,
    });
    const depois = await currentOrg();
    expect(depois.licenseStatus).toBe(antes.licenseStatus);
    expect(depois.planId).toBe(antes.planId);
    expect(depois.licenseValidUntil?.getTime()).toBe(antes.licenseValidUntil?.getTime());
  });

  test("VERIFICAÇÃO DEV: após aprovar, ORG_ADMIN gera identificador sem bloqueio", async () => {
    const res = await api<any>("/identifiers/generate", {
      method: "POST",
      token: adminToken,
      body: JSON.stringify({ categoryId: "PROP", origin: "digital" }),
    });
    expect(res.status).toBe(200);
    expect(res.body.data.identifier).toBeTruthy();
  });

  test("auditoria: row subscription.approve no tenant com providerUserId no metadata", async () => {
    const [row] = await db.select().from(auditLogs)
      .where(eq(auditLogs.resourceId, firstApprovedOrderId)).limit(1);
    expect(row).toBeTruthy();
    expect(row.tenantId).toBe(tenantId);
    expect(row.userId).toBeNull();
    expect(row.action).toBe("subscription.approve");
    expect(JSON.parse(row.metadata!).providerUserId).toBe(providerUserId);
  });

  test("renovação: licença paga já terminada conta 1 ano a partir da aprovação", async () => {
    await setOrg(tenantId, { planId: upgradePlanId, licenseValidUntil: new Date("2020-01-01T00:00:00Z") });

    const orderId = await newPendingOrder();
    const antes = Date.now();
    const res = await approve(orderId);
    expect(res.status).toBe(200);

    const org = await currentOrg();
    expect(org.planId).toBe(paidPlanId);
    const dias = (org.licenseValidUntil!.getTime() - antes) / DAY_MS;
    expect(dias).toBeGreaterThan(364.9);
    expect(dias).toBeLessThan(365.1);
  });

  test("renovação antes do fim: soma 1 ano ao fim actual (não perde os dias pagos)", async () => {
    const fim = new Date(Date.now() + 40 * DAY_MS);
    await setOrg(tenantId, { planId: paidPlanId, licenseValidUntil: fim });

    const res = await approve(await newPendingOrder());
    expect(res.status).toBe(200);

    const org = await currentOrg();
    expect(org.licenseValidUntil!.getTime()).toBe(fim.getTime() + 365 * DAY_MS);
  });
});

describe("suspensão e reativação de tenants (painel)", () => {
  const set = (fields: Record<string, unknown>) => setOrg(tenantId, fields);

  async function currentOrg() {
    const [row] = await db.select().from(organizations).where(eq(organizations.id, tenantId)).limit(1);
    return row;
  }

  test("GET /provider/tenants: estado da licença (depois da tolerância => expired), planName e userCount", async () => {
    await set({
      planId: paidPlanId, licenseStatus: "active",
      licenseValidUntil: new Date(Date.now() - 8 * DAY_MS), // tolerância de 7 dias já passou
    });
    const res = await api<any>("/provider/tenants", { token: providerToken });
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    const row = res.body.find((r: any) => r.id === tenantId);
    expect(row).toMatchObject({
      id: tenantId,
      name: TENANT_NAME,
      slug: SLUG,
      status: "expired",
      planName: `Pedidos pago ${RUN_ID}`,
    });
    expect(row.expiresAt).toBeTruthy();
    expect(row.userCount).toBeGreaterThanOrEqual(1);
  });

  /** Último LICENSE_UPDATED com esta acção do painel. */
  async function lastLicenseAudit(action: string) {
    const rows = await db.select().from(auditLogs)
      .where(and(eq(auditLogs.tenantId, tenantId), eq(auditLogs.action, "LICENSE_UPDATED")));
    return rows.map((r) => ({ ...r, meta: JSON.parse(r.metadata!) })).filter((r) => r.meta.action === action).pop();
  }

  test("suspender: a licença fica suspensa, a escrita é bloqueada (só consulta) e fica auditado", async () => {
    await set({ planId: paidPlanId, licenseStatus: "active", licenseValidUntil: new Date(Date.now() + 30 * DAY_MS) });

    const res = await api<any>(`/provider/tenants/${tenantId}/suspend`, {
      method: "POST", token: providerToken,
    });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("suspended");
    expect((await currentOrg()).licenseStatus).toBe("suspended");

    // O que faltava antes da unificação: a suspensão no painel passa a bloquear de facto.
    const blocked = await api<any>("/identifiers/generate", {
      method: "POST", token: adminToken, body: JSON.stringify({ categoryId: "PROP", origin: "digital" }),
    });
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe("LICENSE_READ_ONLY");

    const audit = await lastLicenseAudit("tenant.suspend");
    expect(audit).toBeTruthy();
    expect(audit!.userId).toBeNull();
    expect(audit!.meta.providerUserId).toBe(providerUserId);
    expect(audit!.meta.before.status).toBe("active");
    expect(audit!.meta.after.status).toBe("suspended");

    // E-mail aos administradores, só na passagem para suspensa.
    const suspendedMails = () => withTenant(tenantId, (tx) => tx.select().from(emailLogs).where(and(
      eq(emailLogs.tenantId, tenantId), eq(emailLogs.eventType, "license_alert"))));
    const mails = await suspendedMails();
    expect(mails.map((m) => m.recipientUserId)).toEqual([adminUserId]);
    expect(mails[0].subject).toBe("A licença do DocID foi suspensa");
    await api<any>(`/provider/tenants/${tenantId}/suspend`, { method: "POST", token: providerToken });
    expect(await suspendedMails()).toHaveLength(1);
  });

  test("reativar dentro do prazo: paid e auditoria tenant.reactivate", async () => {
    await set({ planId: paidPlanId, licenseStatus: "suspended", licenseValidUntil: new Date(Date.now() + 30 * DAY_MS) });
    const res = await api<any>(`/provider/tenants/${tenantId}/reactivate`, {
      method: "POST", token: providerToken,
    });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("paid");
    expect((await currentOrg()).licenseStatus).toBe("active");

    const audit = await lastLicenseAudit("tenant.reactivate");
    expect(audit).toBeTruthy();
    expect(audit!.meta.providerUserId).toBe(providerUserId);
  });

  test("reativar com a licença terminada há mais de 7 dias: expired", async () => {
    await set({ planId: paidPlanId, licenseStatus: "suspended", licenseValidUntil: new Date(Date.now() - 8 * DAY_MS) });
    const res = await api<any>(`/provider/tenants/${tenantId}/reactivate`, {
      method: "POST", token: providerToken,
    });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("expired");
    expect((await currentOrg()).licenseStatus).toBe("active");
  });

  test("reativar tenant free: free", async () => {
    await set({ planId: freePlanId, licenseStatus: "suspended", licenseValidUntil: null });
    const res = await api<any>(`/provider/tenants/${tenantId}/reactivate`, {
      method: "POST", token: providerToken,
    });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("free");
    expect((await currentOrg()).licenseStatus).toBe("active");
  });

  test("rotas exigem token de provedor (401 UNAUTHORIZED)", async () => {
    const noAuth = await api<any>(`/provider/tenants/${tenantId}/suspend`, { method: "POST" });
    expect(noAuth.status).toBe(401);
    expect(noAuth.body.error?.code).toBe("UNAUTHORIZED");
  });
});
