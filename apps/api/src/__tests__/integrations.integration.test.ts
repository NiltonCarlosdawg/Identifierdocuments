/** API de integração (0050): chaves de API, arquivar sem duplicar, consultar e revogar. */
import { beforeAll, describe, expect, test } from "bun:test";
import Elysia from "elysia";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "../db";
import { withTenant } from "../db/withTenant";
import { apiKeys, auditLogs, documentVersions, identifiers, organizations, plans, roles, sectors, userRoles, users } from "../db/schema";
import { authMiddleware } from "../middleware/auth";
import { tenantMiddleware } from "../middleware/tenant";
import { authModule } from "../modules/auth.module";
import { identifiersModule } from "../modules/identifiers.module";
import { integrationImportModule, integrationKeysModule, integrationsApiModule } from "../modules/integrations.module";
import { hashPassword } from "../lib/password";
import { hashApiKey } from "../services/api-key.service";
import { normalizeSystem } from "../services/integration.service";

const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const password = "testpass123";
const adminEmail = `int-a-${tag}@test.com`, userEmail = `int-u-${tag}@test.com`;
let orgId = "";
const app = new (Elysia as any)().use(authMiddleware).use(tenantMiddleware).use(authModule).use(identifiersModule)
  .use(integrationsApiModule).use(integrationKeysModule).use(integrationImportModule);

async function call(path: string, opts: { method?: string; token?: string; key?: string; xKey?: string; json?: unknown; form?: FormData } = {}) {
  const headers: Record<string, string> = {};
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts.key) headers.authorization = `Bearer ${opts.key}`;
  if (opts.xKey) headers["x-api-key"] = opts.xKey;
  let body: BodyInit | undefined;
  if (opts.json !== undefined) { headers["content-type"] = "application/json"; body = JSON.stringify(opts.json); }
  if (opts.form) body = opts.form;
  const res = await app.handle(new Request(`http://localhost${path}`, { method: opts.method ?? "GET", headers, body }));
  return { status: res.status, json: await res.json().catch(() => null) };
}
const login = async (email: string) => (await call("/auth/login", { method: "POST", json: { email, password } })).json.data.token as string;

function invoiceForm(ref: string, extra: Record<string, string> = {}) {
  const fd = new FormData();
  fd.append("file", new File([`%PDF-1.4\n% Factura ${ref}\n%%EOF`], `${ref.replace(/\W+/g, "_")}.pdf`, { type: "application/pdf" }));
  fd.append("categoryId", "FAT");
  fd.append("externalSystem", "SuaFatura");
  fd.append("externalRef", ref);
  fd.append("counterparty", "Cliente Exemplo, Lda");
  fd.append("counterpartyNif", "5000000000");
  fd.append("amount", "27800.00");
  for (const [k, v] of Object.entries(extra)) fd.set(k, v);
  return fd;
}

let adminToken = "", userToken = "", key = "", keyId = "", readKey = "";

beforeAll(async () => {
  const [plan] = await db.select().from(plans).where(eq(plans.isFree, true)).limit(1);
  const [org] = await db.insert(organizations).values({ name: `Integração ${tag}`, slug: `int-${tag}`, identifierPrefix: "IN", planId: plan.id }).returning();
  orgId = org.id;
  const hash = await hashPassword(password);
  const [adminRole] = await db.select().from(roles).where(and(eq(roles.name, "ORG_ADMIN"), isNull(roles.tenantId))).limit(1);
  await withTenant(orgId, async (tx) => {
    const [s] = await tx.insert(sectors).values({ tenantId: orgId, name: "Financeiro", code: "FIN" }).returning();
    const past = new Date(Date.now() - 60_000);
    const [a] = await tx.insert(users).values({ tenantId: orgId, sectorId: s.id, email: adminEmail, passwordHash: hash, fullName: "Admin Integração", tokensValidAfter: past }).returning();
    await tx.insert(users).values({ tenantId: orgId, sectorId: s.id, email: userEmail, passwordHash: hash, fullName: "Pessoa", tokensValidAfter: past });
    await tx.insert(userRoles).values({ userId: a.id, roleId: adminRole.id });
  });
  adminToken = await login(adminEmail);
  userToken = await login(userEmail);
});

describe("chaves de API", () => {
  test("só o administrador cria; a chave mostra-se uma vez e guarda-se só o hash", async () => {
    expect((await call("/integrations/keys", { method: "POST", token: userToken, json: { name: "X", scopes: ["documents:read"] } })).status).toBe(403);
    expect((await call("/integrations/keys", { method: "POST", token: adminToken, json: { name: "SuaFatura", scopes: ["documents:fly"] } })).status).toBe(422);

    const created = await call("/integrations/keys", { method: "POST", token: adminToken, json: { name: "SuaFatura", scopes: ["documents:write", "documents:read"] } });
    expect(created.status).toBe(201);
    key = created.json.data.key; keyId = created.json.data.id;
    expect(key).toMatch(/^did_[A-Za-z0-9_-]{43}$/);
    const [row] = await withTenant(orgId, (tx) => tx.select().from(apiKeys).where(eq(apiKeys.id, keyId)));
    expect(row.keyHash).toBe(hashApiKey(key));
    expect(JSON.stringify(row)).not.toContain(key);

    readKey = (await call("/integrations/keys", { method: "POST", token: adminToken, json: { name: "Relatórios", scopes: ["documents:read"] } })).json.data.key;
    const list = await call("/integrations/keys", { token: adminToken });
    expect(list.json.data.map((k: any) => k.name).sort()).toEqual(["Relatórios", "SuaFatura"]);
    expect(JSON.stringify(list.json)).not.toContain(key);
  });

  test("a chave abre só a API de integração", async () => {
    expect((await call("/integrations/v1", { key })).json.data).toMatchObject({ organization: `Integração ${tag}` });
    expect((await call("/integrations/v1", { xKey: key })).status).toBe(200);
    const other = await call("/identifiers", { key });
    expect(other.status).toBe(403);
    expect(other.json.error.code).toBe("API_KEY_SCOPE");
    // Sem chave (sessão normal) a API de integração recusa.
    expect((await call("/integrations/v1/categories", { token: adminToken })).status).toBe(401);
    expect((await call("/integrations/v1", { key: "did_" + "x".repeat(43) })).status).toBe(401);
  });
});

describe("arquivar documentos", () => {
  let identifier = "";

  test("gera o identificador, guarda os dados e arquiva o ficheiro", async () => {
    const cats = await call("/integrations/v1/categories", { key });
    expect(cats.json.data.some((c: any) => c.id === "FAT")).toBe(true);

    const res = await call("/integrations/v1/documents", { method: "POST", key, form: invoiceForm("FT A2026/63") });
    expect(res.status).toBe(201);
    expect(res.json.duplicate).toBe(false);
    const d = res.json.data;
    identifier = d.identifier;
    expect(identifier).toMatch(/^IN-FAT-/);
    expect(d).toMatchObject({ status: "attached", externalSystem: "suafatura", externalRef: "FT A2026/63", counterparty: "Cliente Exemplo, Lda", counterpartyNif: "5000000000", amount: "27800.00", currency: "AOA", issuedTo: "Cliente Exemplo, Lda" });
    expect(d.documentId).toBeTruthy();
    const [v] = await withTenant(orgId, (tx) => tx.select().from(documentVersions).where(eq(documentVersions.documentId, d.documentId)));
    expect(v.uploadSource).toBe("integration");
    const audit = await withTenant(orgId, (tx) => tx.select().from(auditLogs).where(and(eq(auditLogs.tenantId, orgId), eq(auditLogs.action, "INTEGRATION_ARCHIVE"))));
    expect(audit[0].metadata).toContain(keyId);
  });

  test("o mesmo documento enviado outra vez não duplica", async () => {
    const again = await call("/integrations/v1/documents", { method: "POST", key, form: invoiceForm("FT  A2026/63") });
    expect(again.status).toBe(200);
    expect(again.json.duplicate).toBe(true);
    expect(again.json.data.identifier).toBe(identifier);
    // Em paralelo: um só identificador.
    const [a, b] = await Promise.all([
      call("/integrations/v1/documents", { method: "POST", key, form: invoiceForm("FT A2026/64") }),
      call("/integrations/v1/documents", { method: "POST", key, form: invoiceForm("FT A2026/64") }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect(a.json.data.identifier).toBe(b.json.data.identifier);
    const rows = await withTenant(orgId, (tx) => tx.select().from(identifiers).where(and(eq(identifiers.tenantId, orgId), eq(identifiers.externalRef, "FT A2026/64"))));
    expect(rows).toHaveLength(1);
  });

  test("consultar pela referência externa e pelo identificador", async () => {
    const byRef = await call(`/integrations/v1/documents?externalSystem=SuaFatura&externalRef=${encodeURIComponent("FT A2026/63")}`, { key: readKey });
    expect(byRef.json.data.identifier).toBe(identifier);
    expect((await call(`/integrations/v1/documents/${identifier}`, { key: readKey })).json.data.externalRef).toBe("FT A2026/63");
    expect((await call(`/integrations/v1/documents?externalRef=nao-existe`, { key: readKey })).status).toBe(404);
  });

  test("validação e permissões da chave", async () => {
    const ro = await call("/integrations/v1/documents", { method: "POST", key: readKey, form: invoiceForm("FT A2026/70") });
    expect(ro.status).toBe(403);
    expect(ro.json.error.code).toBe("MISSING_SCOPE");
    const nif = await call("/integrations/v1/documents", { method: "POST", key, form: invoiceForm("FT A2026/71", { counterpartyNif: "12" }) });
    expect(nif.status).toBe(422);
    expect(nif.json.error.code).toBe("INVALID_NIF");
    const noFile = new FormData(); noFile.append("categoryId", "FAT");
    expect((await call("/integrations/v1/documents", { method: "POST", key, form: noFile })).status).toBe(422);
    // A validação falhada não deixou identificador para trás.
    const left = await withTenant(orgId, (tx) => tx.select().from(identifiers).where(and(eq(identifiers.tenantId, orgId), eq(identifiers.externalRef, "FT A2026/71"))));
    expect(left).toHaveLength(0);
  });

  test("revogar corta a chave logo", async () => {
    expect((await call(`/integrations/keys/${keyId}`, { method: "DELETE", token: adminToken })).status).toBe(200);
    expect((await call("/integrations/v1", { key })).status).toBe(401);
    expect((await call(`/integrations/keys/${keyId}`, { method: "DELETE", token: adminToken })).status).toBe(404);
  });
});

describe("importar de uma pasta vigiada (sessão da app)", () => {
  test("arquiva no sector de quem importa e não duplica o mesmo ficheiro", async () => {
    const form = () => {
      const fd = invoiceForm("FA 2026-0042");
      fd.set("externalSystem", "Primavera");
      return fd;
    };
    const first = await call("/integrations/import", { method: "POST", token: userToken, form: form() });
    expect(first.status).toBe(201);
    expect(first.json.data).toMatchObject({ externalSystem: "primavera", externalRef: "FA 2026-0042", status: "attached" });
    const again = await call("/integrations/import", { method: "POST", token: userToken, form: form() });
    expect(again.status).toBe(200);
    expect(again.json.duplicate).toBe(true);
    expect(again.json.data.identifier).toBe(first.json.data.identifier);
    // Sem sessão: recusado. Uma chave de API não abre esta rota.
    expect((await call("/integrations/import", { method: "POST", form: form() })).status).toBe(401);
    expect((await call("/integrations/import", { method: "POST", key: readKey, form: form() })).status).toBe(403);
  });
});

test("nome do sistema normalizado", () => {
  expect(normalizeSystem("SuaFatura")).toBe("suafatura");
  expect(normalizeSystem(" Primavera v10 ")).toBe("primavera-v10");
  expect(normalizeSystem("Gestão Comercial")).toBe("gestao-comercial");
  expect(normalizeSystem("")).toBe("api");
});
