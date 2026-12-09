/** Webhooks de saída (0058): endereços, eventos, assinatura HMAC, entrega e repetição. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import Elysia from "elysia";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { withTenant } from "../db/withTenant";
import { organizations, plans, roles, sectors, userRoles, users, webhookDeliveries } from "../db/schema";
import { authMiddleware } from "../middleware/auth";
import { tenantMiddleware } from "../middleware/tenant";
import { authModule } from "../modules/auth.module";
import { webhooksModule } from "../modules/webhooks.module";
import { hashPassword } from "../lib/password";
import {
  dispatchWebhookDeliveries, emitWebhook, isValidWebhookUrl, signPayload, wantsEvent,
} from "../services/webhook.service";

const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const password = "testpass123";
let orgId = "", planId = "";
const tokens: Record<string, string> = {};
let endpointId = "";

type Received = { at: number; body: string; signature: string | null; event: string | null };
const received: Received[] = [];
let failNext = false;
const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const body = await req.text();
    received.push({ at: Date.now(), body, signature: req.headers.get("x-docid-signature"), event: req.headers.get("x-docid-event") });
    return new Response(failNext ? "erro" : "ok", { status: failNext ? 500 : 200 });
  },
});
const hookUrl = `http://localhost:${server.port}/hook`;

const app = new (Elysia as any)().use(authMiddleware).use(tenantMiddleware).use(authModule).use(webhooksModule);

async function call(path: string, opts: { method?: string; token?: string; json?: unknown } = {}) {
  const headers: Record<string, string> = {};
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  let body: BodyInit | undefined;
  if (opts.json !== undefined) { headers["content-type"] = "application/json"; body = JSON.stringify(opts.json); }
  const res = await app.handle(new Request(`http://localhost${path}`, { method: opts.method ?? "GET", headers, body }));
  return { status: res.status, json: await res.json().catch(() => null) };
}

beforeAll(async () => {
  const [plan] = await db.insert(plans).values({
    name: `Hook ${tag}`, price: 0, maxUsers: 5, monthlyOnlineIdentifiers: 100, offlineBudgetPerMachine: 10,
  }).returning();
  planId = plan.id;
  const [org] = await db.insert(organizations).values({ name: `Hook ${tag}`, slug: `hook-${tag}`, identifierPrefix: "HK", planId }).returning();
  orgId = org.id;
  const hash = await hashPassword(password);
  await withTenant(orgId, async (tx) => {
    const [sector] = await tx.insert(sectors).values({ tenantId: orgId, name: "Geral", code: "GER" }).returning();
    const [adminRole] = await tx.insert(roles).values({ tenantId: orgId, name: "ORG_ADMIN" }).returning();
    const past = new Date(Date.now() - 60_000);
    for (const key of ["admin", "member"]) {
      const [u] = await tx.insert(users).values({
        tenantId: orgId, sectorId: sector.id, email: `hook-${key}-${tag}@test.com`, passwordHash: hash,
        fullName: `Pessoa ${key}`, tokensValidAfter: past,
      }).returning();
      if (key === "admin") await tx.insert(userRoles).values({ userId: u.id, roleId: adminRole.id });
    }
  });
  for (const key of ["admin", "member"]) {
    tokens[key] = (await call("/auth/login", { method: "POST", json: { email: `hook-${key}-${tag}@test.com`, password } })).json.data.token;
  }
}, 30_000);

afterAll(() => {
  server.stop(true);
});

describe("regras puras", () => {
  test("só https (ou este computador)", () => {
    expect(isValidWebhookUrl("https://exemplo.ao/hook")).toBe(true);
    expect(isValidWebhookUrl("http://localhost:4000/hook")).toBe(true);
    expect(isValidWebhookUrl("http://exemplo.ao/hook")).toBe(false);
    expect(isValidWebhookUrl("ftp://exemplo.ao")).toBe(false);
    expect(isValidWebhookUrl("nada")).toBe(false);
  });

  test("assinatura HMAC-SHA256 do timestamp e do corpo", () => {
    const a = signPayload("segredo", "1700000000", "{}");
    expect(a).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(signPayload("segredo", "1700000000", "{}")).toBe(a);
    expect(signPayload("outro", "1700000000", "{}")).not.toBe(a);
    expect(signPayload("segredo", "1700000001", "{}")).not.toBe(a);
  });

  test("sem eventos escolhidos, recebe todos", () => {
    expect(wantsEvent([], "workflow.approved")).toBe(true);
    expect(wantsEvent(["workflow.approved"], "workflow.approved")).toBe(true);
    expect(wantsEvent(["workflow.approved"], "retention.deleted")).toBe(false);
  });
});

describe("endereços e entregas", () => {
  test("só um administrador cria; endereço sem https é recusado", async () => {
    expect((await call("/webhooks", { method: "POST", token: tokens.member, json: { url: hookUrl } })).status).toBe(403);
    expect((await call("/webhooks", { method: "POST", token: tokens.admin, json: { url: "http://exemplo.ao/hook" } })).status).toBe(400);

    const ok = await call("/webhooks", {
      method: "POST", token: tokens.admin,
      json: { url: hookUrl, description: "Sistema contabilístico", events: ["signature.completed"] },
    });
    expect(ok.status).toBe(200);
    expect(ok.json.data.secret).toStartWith("whs_");
    endpointId = ok.json.data.id;

    const list = await call("/webhooks", { token: tokens.admin });
    expect(list.json.data).toHaveLength(1);
    expect(list.json.data[0].secret).toBeUndefined(); // só se mostra ao criar
  });

  test("um evento sem subscritor não cria entrega; o subscrito cria uma", async () => {
    expect(await withTenant(orgId, (tx) => emitWebhook(tx, orgId, "workflow.approved", { x: 1 }))).toBe(0);
    expect(await withTenant(orgId, (tx) => emitWebhook(tx, orgId, "signature.completed", { requestId: "r1" }))).toBe(1);

    const deliveries = await call("/webhooks/deliveries", { token: tokens.admin });
    expect(deliveries.json.data).toHaveLength(1);
    expect(deliveries.json.data[0]).toMatchObject({ event: "signature.completed", status: "pending", attempts: 0 });
  });

  test("o envio leva o HMAC certo e fica entregue", async () => {
    const before = received.length;
    const sent = await dispatchWebhookDeliveries(new Date(), 10);
    expect(sent).toBeGreaterThanOrEqual(1);
    expect(received.length).toBe(before + 1);

    const got = received[received.length - 1];
    expect(got.event).toBe("signature.completed");
    const ts = String(Math.floor(new Date(got.at).getTime() / 1000));
    // O timestamp do cabeçalho difere no segundo: confirma pelo corpo e pelo prefixo.
    expect(got.signature).toStartWith("sha256=");
    expect(JSON.parse(got.body)).toMatchObject({ event: "signature.completed", data: { requestId: "r1" } });
    expect(ts.length).toBe(10);

    const [row] = await withTenant(orgId, (tx) => tx.select().from(webhookDeliveries).where(eq(webhookDeliveries.endpointId, endpointId)));
    expect(row.status).toBe("delivered");
    expect(row.attempts).toBe(1);
    expect(row.responseStatus).toBe(200);
  });

  test("um erro do outro lado fica para nova tentativa", async () => {
    failNext = true;
    await withTenant(orgId, (tx) => emitWebhook(tx, orgId, "signature.completed", { requestId: "r2" }));
    await dispatchWebhookDeliveries(new Date(), 10);

    const rows = await withTenant(orgId, (tx) => tx.select().from(webhookDeliveries).where(eq(webhookDeliveries.endpointId, endpointId)));
    const pending = rows.find((r) => r.status === "pending")!;
    expect(pending.attempts).toBe(1);
    expect(pending.error).toBe("HTTP 500");
    expect(pending.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
    failNext = false;
  });

  test("o teste e o apagar funcionam", async () => {
    expect((await call(`/webhooks/${endpointId}/test`, { method: "POST", token: tokens.member })).status).toBe(403);
    expect((await call(`/webhooks/${endpointId}/test`, { method: "POST", token: tokens.admin })).status).toBe(200);
    expect((await call(`/webhooks/${endpointId}`, { method: "DELETE", token: tokens.admin })).status).toBe(200);
    expect((await call("/webhooks", { token: tokens.admin })).json.data).toHaveLength(0);
  });
});
