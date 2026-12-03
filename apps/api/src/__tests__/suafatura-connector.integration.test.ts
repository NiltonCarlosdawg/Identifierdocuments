/** Ligação ao SuaFatura (0051): webhook assinado → PDF pelo MCP → documento arquivado; anulação revoga o QR. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
process.env.EMAIL_SECRETS_KEY ||= Buffer.alloc(32, 9).toString("base64"); // chave só de teste
import Elysia from "elysia";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "../db";
import { withTenant } from "../db/withTenant";
import { identifiers, integrationConnections, integrationEvents, organizations, plans, roles, sectors, userRoles, users } from "../db/schema";
import { authMiddleware } from "../middleware/auth";
import { tenantMiddleware } from "../middleware/tenant";
import { authModule } from "../modules/auth.module";
import { integrationHooksModule, integrationSuaFaturaModule } from "../modules/integrations.module";
import { hashPassword } from "../lib/password";
import { signForTest, verifySignature, normalizeBaseUrl } from "../services/suafatura.service";

const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const password = "testpass123";
const adminEmail = `sf-a-${tag}@test.com`;
const SF_KEY = "sf_test_" + "k".repeat(24);
const SECRET = "whsec_" + "s".repeat(24);
let orgId = "", adminToken = "", webhookPath = "";

// SuaFatura falso: MCP (tools/list, documents_get_pdf) e o link do PDF.
const fake = { pdfRequests: 0, failPdf: false };
const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/mcp") {
      if (req.headers.get("authorization") !== `Bearer ${SF_KEY}`) return new Response("{}", { status: 401 });
      const rpc = await req.json() as any;
      if (rpc.method === "tools/list") return Response.json({ jsonrpc: "2.0", id: rpc.id, result: { tools: [{ name: "documents_get" }, { name: "documents_get_pdf" }] } });
      if (rpc.method === "tools/call" && rpc.params.name === "documents_get_pdf") {
        return Response.json({ jsonrpc: "2.0", id: rpc.id, result: { structuredContent: { url: `${url.origin}/pdf/${rpc.params.arguments.id}`, expiresAt: new Date().toISOString() } } });
      }
      return Response.json({ jsonrpc: "2.0", id: rpc.id, error: { code: -32601, message: "unknown" } });
    }
    if (url.pathname.startsWith("/pdf/")) {
      fake.pdfRequests++;
      if (fake.failPdf) return new Response("down", { status: 500 });
      return new Response(`%PDF-1.4\n% ${url.pathname}\n%%EOF`, { headers: { "content-type": "application/pdf" } });
    }
    return new Response("not found", { status: 404 });
  },
});
const SF_URL = `http://127.0.0.1:${server.port}`;

const app = new (Elysia as any)().use(authMiddleware).use(tenantMiddleware).use(authModule).use(integrationHooksModule).use(integrationSuaFaturaModule);
async function call(path: string, opts: { method?: string; token?: string; json?: unknown; raw?: string; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  let body: string | undefined;
  if (opts.json !== undefined) { headers["content-type"] = "application/json"; body = JSON.stringify(opts.json); }
  if (opts.raw !== undefined) { headers["content-type"] = "application/json"; body = opts.raw; }
  const res = await app.handle(new Request(`http://localhost${path}`, { method: opts.method ?? "GET", headers, body }));
  return { status: res.status, json: await res.json().catch(() => null) };
}

function event(id: string, type: string, doc: Record<string, unknown>) {
  const raw = JSON.stringify({ id, type, createdAt: new Date().toISOString(), data: { document: doc } });
  return { raw, headers: { "suafatura-event": type, "suafatura-event-id": id, "suafatura-signature": signForTest(SECRET, raw) } };
}
const invoice = (code: string, typeCode = "FT") => ({
  id: crypto.randomUUID(), type: "invoice", typeCode, code, status: "issued", issueDate: "2026-12-03", currency: "AOA",
  client: { id: "c1", name: "Cliente Exemplo, Lda", nif: "5000000000" }, totals: { total: "27800.00" },
});
const send = (e: { raw: string; headers: Record<string, string> }) => call(webhookPath, { method: "POST", raw: e.raw, headers: e.headers });

beforeAll(async () => {
  const [plan] = await db.select().from(plans).where(eq(plans.isFree, true)).limit(1);
  const [org] = await db.insert(organizations).values({ name: `SF ${tag}`, slug: `sf-${tag}`, identifierPrefix: "SF", planId: plan.id }).returning();
  orgId = org.id;
  const [adminRole] = await db.select().from(roles).where(and(eq(roles.name, "ORG_ADMIN"), isNull(roles.tenantId))).limit(1);
  const hash = await hashPassword(password);
  await withTenant(orgId, async (tx) => {
    const [s] = await tx.insert(sectors).values({ tenantId: orgId, name: "Financeiro", code: "FIN" }).returning();
    const [a] = await tx.insert(users).values({ tenantId: orgId, sectorId: s.id, email: adminEmail, passwordHash: hash, fullName: "Admin SF", tokensValidAfter: new Date(Date.now() - 60_000) }).returning();
    await tx.insert(userRoles).values({ userId: a.id, roleId: adminRole.id });
  });
  adminToken = (await call("/auth/login", { method: "POST", json: { email: adminEmail, password } })).json.data.token;
});
afterAll(() => server.stop(true));

describe("ligar o SuaFatura", () => {
  test("chave errada não fica guardada; a certa liga e os segredos não voltam ao ecrã", async () => {
    const bad = await call("/integrations/suafatura", { method: "PUT", token: adminToken, json: { baseUrl: SF_URL, apiKey: "sf_errada_" + "x".repeat(20), webhookSecret: SECRET } });
    expect(bad.status).toBe(422);
    expect((await call("/integrations/suafatura", { token: adminToken })).json.data).toBeNull();

    const ok = await call("/integrations/suafatura", { method: "PUT", token: adminToken, json: { baseUrl: `${SF_URL}/mcp/`, apiKey: SF_KEY, webhookSecret: SECRET } });
    expect(ok.status).toBe(200);
    const d = ok.json.data;
    expect(d.baseUrl).toBe(SF_URL);
    expect(d.hasWebhookSecret).toBe(true);
    expect(d.categoryMap.FT).toBe("FAT");
    webhookPath = d.webhookPath;
    expect(JSON.stringify(ok.json)).not.toContain(SF_KEY);
    expect(JSON.stringify(ok.json)).not.toContain(SECRET);
    const [row] = await withTenant(orgId, (tx) => tx.select().from(integrationConnections).where(eq(integrationConnections.tenantId, orgId)));
    expect(row.apiKeyEnc).not.toContain(SF_KEY);
    expect((await call("/integrations/suafatura/test", { method: "POST", token: adminToken })).status).toBe(200);
  });
});

describe("avisos do SuaFatura", () => {
  let identifier = "";
  const ft = invoice("FT A2026/63");

  test("assinatura errada ou token desconhecido: recusado", async () => {
    const e = event("evt-bad", "document.issued", ft);
    expect((await send({ ...e, headers: { ...e.headers, "suafatura-signature": signForTest("whsec_outro_segredo_x", e.raw) } })).status).toBe(401);
    expect((await call("/integrations/hooks/suafatura/naoexisteaaaaaaaaaaaaaaaaaaa", { method: "POST", raw: e.raw, headers: e.headers })).status).toBe(404);
    expect(fake.pdfRequests).toBe(0);
  });

  test("factura emitida → PDF oficial arquivado com identificador e dados", async () => {
    const res = await send(event("evt-1", "document.issued", ft));
    expect(res.status).toBe(200);
    identifier = res.json.identifier;
    expect(identifier).toMatch(/^SF-FAT-/);
    expect(fake.pdfRequests).toBe(1);
    const [row] = await withTenant(orgId, (tx) => tx.select().from(identifiers).where(eq(identifiers.identifier, identifier)));
    expect(row).toMatchObject({ status: "attached", externalSystem: "suafatura", externalRef: "FT A2026/63", counterparty: "Cliente Exemplo, Lda", counterpartyNif: "5000000000", currency: "AOA" });
    expect(row.amount).toBe("27800.00");
  });

  test("o mesmo aviso repetido, ou outro aviso do mesmo documento, não duplica", async () => {
    expect((await send(event("evt-1", "document.issued", ft))).json.identifier).toBe(identifier);
    const other = await send(event("evt-1b", "document.issued", ft));
    expect(other.json).toMatchObject({ identifier, duplicate: true });
    expect(fake.pdfRequests).toBe(1);
  });

  test("tipo sem categoria e ping: ignorados sem erro", async () => {
    await call("/integrations/suafatura", { method: "PUT", token: adminToken, json: { baseUrl: SF_URL, categoryMap: { FT: "FAT" } } });
    expect((await send(event("evt-gr", "document.issued", invoice("GR A2026/5", "GR")))).json.ignored).toBe("GR");
    expect((await send(event("evt-ping", "ping", {}))).json.pong).toBe(true);
  });

  test("falha a obter o PDF → 503 (o SuaFatura repete) e, na repetição, arquiva", async () => {
    fake.failPdf = true;
    const e = event("evt-2", "document.issued", invoice("FT A2026/64"));
    const first = await send(e);
    expect(first.status).toBe(503);
    const [ev] = await withTenant(orgId, (tx) => tx.select().from(integrationEvents).where(eq(integrationEvents.eventId, "evt-2")));
    expect(ev.status).toBe("failed");
    const conn = (await call("/integrations/suafatura", { token: adminToken })).json.data;
    expect(conn.lastError).toContain("PDF");
    fake.failPdf = false;
    const retry = await send({ ...e, headers: { ...e.headers, "suafatura-signature": signForTest(SECRET, e.raw) } });
    expect(retry.status).toBe(200);
    expect(retry.json.identifier).toMatch(/^SF-FAT-/);
    const after = (await call("/integrations/suafatura", { token: adminToken })).json.data;
    expect(after.lastError).toBeNull();
    expect(after.events.find((x: any) => x.documentCode === "FT A2026/64")).toMatchObject({ status: "archived", attempts: 2 });
  });

  test("documento anulado no SuaFatura → QR revogado", async () => {
    const res = await send(event("evt-3", "document.cancelled", { ...ft, status: "cancelled" }));
    expect(res.json).toMatchObject({ identifier, revoked: true });
    const [row] = await withTenant(orgId, (tx) => tx.select().from(identifiers).where(eq(identifiers.identifier, identifier)));
    expect(row.revokedAt).not.toBeNull();
    expect(row.revokedReason).toContain("anulado no SuaFatura");
  });

  test("desligar apaga a ligação; o webhook deixa de existir", async () => {
    expect((await call("/integrations/suafatura", { method: "DELETE", token: adminToken })).status).toBe(200);
    expect((await send(event("evt-4", "document.issued", invoice("FT A2026/65")))).status).toBe(404);
  });
});

test("assinatura e endereço", () => {
  const raw = '{"a":1}';
  const now = Math.floor(Date.now() / 1000);
  expect(verifySignature("whsec_x", raw, signForTest("whsec_x", raw, now), now)).toBe(true);
  expect(verifySignature("whsec_x", raw + " ", signForTest("whsec_x", raw, now), now)).toBe(false);
  expect(verifySignature("whsec_x", raw, signForTest("whsec_x", raw, now - 400), now)).toBe(false);
  expect(verifySignature("whsec_x", raw, null, now)).toBe(false);
  expect(normalizeBaseUrl("https://api.suafatura.ao/mcp")).toBe("https://api.suafatura.ao");
  expect(() => normalizeBaseUrl("ftp://x")).toThrow();
});
