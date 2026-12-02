/** Verificação em dois passos (0049) e "os meus dispositivos" (terminar a sessão de um navegador meu). */
import { beforeAll, describe, expect, test } from "bun:test";
process.env.EMAIL_SECRETS_KEY ||= Buffer.alloc(32, 7).toString("base64"); // chave só de teste
import Elysia from "elysia";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "../db";
import { withTenant } from "../db/withTenant";
import { organizations, plans, roles, sectors, userRoles, users } from "../db/schema";
import { authMiddleware, verifyToken } from "../middleware/auth";
import { tenantMiddleware } from "../middleware/tenant";
import { authModule } from "../modules/auth.module";
import { devicesModule } from "../modules/devices.module";
import { usersModule } from "../modules/users.module";
import { hashPassword } from "../lib/password";
import { currentStep, hotp } from "../lib/totp";

const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const password = "testpass123";
let orgId = "", sectorId = "", userId = "";
const email = `mfa-u-${tag}@test.com`, adminEmail = `mfa-a-${tag}@test.com`;
const app = new (Elysia as any)().use(authMiddleware).use(authModule).use(tenantMiddleware).use(devicesModule).use(usersModule);
const req = async (path: string, method = "GET", body?: unknown, token?: string) => {
  const res = await app.handle(new Request(`http://localhost${path}`, { method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined }));
  return { status: res.status, json: await res.json() };
};
const login = (e: string, device?: { clientId: string; name: string }) => req("/auth/login", "POST", { email: e, password, ...(device ? { device } : {}) });
const code = (secret: string, offset = 0) => hotp(secret, currentStep() + offset);

beforeAll(async () => {
  const [plan] = await db.select().from(plans).where(eq(plans.isFree, true)).limit(1);
  const [org] = await db.insert(organizations).values({ name: `MFA ${tag}`, slug: `mfa-${tag}`, identifierPrefix: "MF", planId: plan.id }).returning();
  orgId = org.id;
  const hash = await hashPassword(password);
  const [adminRole] = await db.select().from(roles).where(and(eq(roles.name, "ORG_ADMIN"), isNull(roles.tenantId))).limit(1);
  await withTenant(orgId, async (tx) => {
    const [s] = await tx.insert(sectors).values({ tenantId: orgId, name: "A", code: "SA" }).returning();
    sectorId = s.id;
    const [u] = await tx.insert(users).values({ tenantId: orgId, sectorId, email, passwordHash: hash, fullName: "Pessoa MFA", tokensValidAfter: new Date(Date.now() - 60_000) }).returning();
    const [a] = await tx.insert(users).values({ tenantId: orgId, sectorId, email: adminEmail, passwordHash: hash, fullName: "Admin MFA", tokensValidAfter: new Date(Date.now() - 60_000) }).returning();
    userId = u.id;
    await tx.insert(userRoles).values({ userId: a.id, roleId: adminRole.id });
  });
});

describe("verificação em dois passos", () => {
  let secret = "", token = "", recovery: string[] = [];

  test("ativar: código errado recusado; certo liga e dá 10 códigos de recuperação", async () => {
    token = (await login(email)).json.data.token;
    expect((await req("/auth/mfa", "GET", undefined, token)).json.data).toMatchObject({ enabled: false, available: true });
    const setup = await req("/auth/mfa/setup", "POST", {}, token);
    secret = setup.json.data.secret;
    expect(setup.json.data.otpauthUrl).toContain(`secret=${secret}`);
    expect((await req("/auth/mfa/enable", "POST", { code: "000000" }, token)).status).toBe(400);
    const on = await req("/auth/mfa/enable", "POST", { code: code(secret) }, token);
    expect(on.status).toBe(200);
    recovery = on.json.data.recoveryCodes;
    expect(recovery).toHaveLength(10);
    // O segredo não fica legível na base de dados.
    const [row] = await withTenant(orgId, (tx) => tx.select({ s: users.totpSecret }).from(users).where(eq(users.id, userId)));
    expect(row.s).not.toContain(secret);
  });

  test("login pede o código; código errado ou reutilizado recusado; certo dá a sessão", async () => {
    const first = await login(email);
    expect(first.json.data).toMatchObject({ mfaRequired: true });
    expect(first.json.data.token).toBeUndefined();
    const mfaToken = first.json.data.mfaToken;
    expect((await req("/auth/login/mfa", "POST", { mfaToken, code: "123456" })).status).toBe(422); // não 401: a app leria "sessão terminou"
    const next = code(secret, 1); // o passo seguinte (o atual foi usado ao ativar)
    const ok = await req("/auth/login/mfa", "POST", { mfaToken, code: next });
    expect(ok.status).toBe(200);
    expect((await verifyToken(ok.json.data.token)).userId).toBe(userId);
    expect((await req("/auth/login/mfa", "POST", { mfaToken: (await login(email)).json.data.mfaToken, code: next })).status).toBe(422);
  });

  test("um código de recuperação serve uma vez; o token do 2.º passo não serve para a API", async () => {
    const mfaToken = (await login(email)).json.data.mfaToken;
    expect((await req("/auth/mfa", "GET", undefined, mfaToken)).status).toBe(401);
    const ok = await req("/auth/login/mfa", "POST", { mfaToken, code: recovery[0].toUpperCase() });
    expect(ok.json.data.usedRecoveryCode).toBe(true);
    expect((await req("/auth/login/mfa", "POST", { mfaToken: (await login(email)).json.data.mfaToken, code: recovery[0] })).status).toBe(422);
  });

  test("versão web: o navegador regista-se depois do código", async () => {
    const device = { clientId: `mfaBrowser_${tag}_xxxxxxx`, name: "Firefox · Linux" };
    const mfaToken = (await login(email, device)).json.data.mfaToken;
    const ok = await req("/auth/login/mfa", "POST", { mfaToken, code: recovery[1] });
    expect((await verifyToken(ok.json.data.token)).deviceId).toBeTruthy();
  });

  test("o administrador desliga a verificação de quem perdeu o telemóvel", async () => {
    const adminToken = (await login(adminEmail)).json.data.token;
    expect((await req(`/users/${userId}/mfa-reset`, "POST", {}, adminToken)).status).toBe(200);
    expect((await login(email)).json.data.token).toBeTruthy();
  });
});

describe("os meus dispositivos", () => {
  test("vejo os meus navegadores e termino a sessão de um; outra pessoa não o pode fazer", async () => {
    const device = { clientId: `mineBrowser_${tag}_xxxxxxx`, name: "Chrome · Windows" };
    const webToken = (await login(email, device)).json.data.token;
    const deviceId = (await verifyToken(webToken)).deviceId!;
    const mine = await req("/devices/mine", "GET", undefined, webToken);
    expect(mine.json.data.map((d: { id: string }) => d.id)).toContain(deviceId);
    const adminToken = (await login(adminEmail)).json.data.token;
    expect((await req(`/devices/${deviceId}/end-session`, "POST", {}, adminToken)).status).toBe(404);
    const other = (await login(email)).json.data.token;
    expect((await req(`/devices/${deviceId}/end-session`, "POST", {}, other)).status).toBe(200);
    expect((await req("/auth/mfa", "GET", undefined, webToken)).status).toBe(401); // a sessão desse navegador terminou
    expect((await req("/auth/mfa", "GET", undefined, other)).status).toBe(200);
  });
});
