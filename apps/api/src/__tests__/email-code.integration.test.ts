/** Fluxos de código por e-mail (task 13): entrada sem password e verificação em dois passos por e-mail. */
import { beforeAll, describe, expect, test } from "bun:test";
process.env.EMAIL_SECRETS_KEY ||= Buffer.alloc(32, 7).toString("base64");
// Mock do mailer para capturar os códigos enviados (em vez de os perder no log).
const realMailer = await import("../services/mailer.service");
let captured: string | null = null;
const { mock } = await import("bun:test");
mock.module("../services/mailer.service", () => ({
  ...realMailer,
  sendLoginCodeEmail: async (to: string, code: string) => { captured = code; },
  sendEmailMfaCode: async (to: string, code: string) => { captured = code; },
}));
import Elysia from "elysia";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "../db";
import { withTenant } from "../db/withTenant";
import { organizations, plans, roles, sectors, userRoles, users } from "../db/schema";
import { authMiddleware, verifyToken } from "../middleware/auth";
import { tenantMiddleware } from "../middleware/tenant";
import { authModule } from "../modules/auth.module";
import { hashPassword } from "../lib/password";

const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const password = "testpass123";
let orgId = "", sectorId = "", userId = "";
const email = `ecode-u-${tag}@test.com`, adminEmail = `ecode-a-${tag}@test.com`;
const app = new (Elysia as any)().use(authMiddleware).use(authModule).use(tenantMiddleware);
const req = async (path: string, method = "GET", body?: unknown, token?: string) => {
  const res = await app.handle(new Request(`http://localhost${path}`, { method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined }));
  return { status: res.status, json: await res.json() };
};
const login = (e: string) => req("/auth/login", "POST", { email: e, password });

beforeAll(async () => {
  const [plan] = await db.select().from(plans).where(eq(plans.isFree, true)).limit(1);
  const [org] = await db.insert(organizations).values({ name: `ECODE ${tag}`, slug: `ecode-${tag}`, identifierPrefix: "EC", planId: plan.id }).returning();
  orgId = org.id;
  const hash = await hashPassword(password);
  const [adminRole] = await db.select().from(roles).where(and(eq(roles.name, "ORG_ADMIN"), isNull(roles.tenantId))).limit(1);
  await withTenant(orgId, async (tx) => {
    const [s] = await tx.insert(sectors).values({ tenantId: orgId, name: "A", code: "SA" }).returning();
    sectorId = s.id;
    const [u] = await tx.insert(users).values({ tenantId: orgId, sectorId, email, passwordHash: hash, fullName: "Pessoa ECode", tokensValidAfter: new Date(Date.now() - 60_000) }).returning();
    const [a] = await tx.insert(users).values({ tenantId: orgId, sectorId, email: adminEmail, passwordHash: hash, fullName: "Admin ECode", tokensValidAfter: new Date(Date.now() - 60_000) }).returning();
    userId = u.id;
    await tx.insert(userRoles).values({ userId: a.id, roleId: adminRole.id });
  });
});

describe("entrada por código de e-mail (passwordless)", () => {
  test("pedir código devolve mensagem uniforme e cria uma linha activa", async () => {
    captured = null;
    const r = await req("/auth/login/email-code", "POST", { email });
    expect(r.status).toBe(200);
    expect(r.json.data.message).toContain("código");
    // código foi enviado (capturado pelo mock)
    expect(captured).not.toBeNull();
    expect(typeof captured).toBe("string");
  });

  test("código errado é recusado; o certo dá sessão e só serve uma vez", async () => {
    captured = null;
    await req("/auth/login/email-code", "POST", { email });
    const code = captured!;
    // errado
    const wrong = await req("/auth/login/email-code/verify", "POST", { email, code: "000000" });
    expect(wrong.status).toBe(400);
    // certo
    const ok = await req("/auth/login/email-code/verify", "POST", { email, code });
    expect(ok.status).toBe(200);
    expect((await verifyToken(ok.json.data.token)).userId).toBe(userId);
    // reutilizado falha
    const replay = await req("/auth/login/email-code/verify", "POST", { email, code });
    expect(replay.status).toBe(400);
  });

  test("e-mail inexistente responde igual (sem revelar)", async () => {
    captured = null;
    const r = await req("/auth/login/email-code", "POST", { email: `nope-${tag}@test.com` });
    expect(r.status).toBe(200);
    expect(captured).toBeNull();
  });

  test("código não pode ser usado para outro e-mail", async () => {
    captured = null;
    await req("/auth/login/email-code", "POST", { email });
    const code = captured!;
    const r = await req("/auth/login/email-code/verify", "POST", { email: adminEmail, code });
    expect(r.status).toBe(400);
  });
});

describe("verificação em dois passos por e-mail (MFA)", () => {
  test("ligar: pede código, código errado recusado, certo liga", async () => {
    const token = (await login(email)).json.data.token;
    captured = null;
    const r1 = await req("/auth/mfa/email/enable", "POST", {}, token);
    expect(r1.status).toBe(200);
    expect(captured).not.toBeNull();
    const code = captured!;
    // errado
    const wrong = await req("/auth/mfa/email/verify", "POST", { code: "000000" }, token);
    expect(wrong.status).toBeGreaterThanOrEqual(400);
    // certo
    const ok = await req("/auth/mfa/email/verify", "POST", { code }, token);
    expect(ok.status).toBe(200);
    // estado
    const st = await req("/auth/mfa", "GET", undefined, token);
    expect(st.json.data.emailEnabled).toBe(true);
  });

  test("login pede o 2.º passo e o código por e-mail dá a sessão", async () => {
    // email MFA já ligado no teste anterior
    captured = null;
    const first = await login(email);
    expect(first.json.data.mfaRequired).toBe(true);
    const code = captured!; // código enviado no login
    expect(typeof code).toBe("string");
    const mfaToken = first.json.data.mfaToken;
    const ok = await req("/auth/login/mfa", "POST", { mfaToken, code });
    expect(ok.status).toBe(200);
    expect((await verifyToken(ok.json.data.token)).userId).toBe(userId);
  });

  test("código errado no 2.º passo é recusado", async () => {
    const first = await login(email);
    const mfaToken = first.json.data.mfaToken;
    const r = await req("/auth/login/mfa", "POST", { mfaToken, code: "000000" });
    expect(r.status).toBeGreaterThanOrEqual(400);
  });

  test("desligar com password errada falha; com a certa desliga", async () => {
    const token = (await login(email)).json.data.token; // login directo? email MFA ligado -> mfaRequired; need verify. Use token from previous? simpler: disable via admin? Use password login with mfa code.
    // obter token válido
    void token;
    // Fazer login completo com código de e-mail
    captured = null;
    const first = await login(email);
    const code = captured!;
    const ok = await req("/auth/login/mfa", "POST", { mfaToken: first.json.data.mfaToken, code });
    const t = ok.json.data.token;
    // password errada
    const bad = await req("/auth/mfa/email/disable", "POST", { password: "wrong" }, t);
    expect(bad.status).toBeGreaterThanOrEqual(400);
    // password certa
    const good = await req("/auth/mfa/email/disable", "POST", { password }, t);
    expect(good.status).toBe(200);
    const st = await req("/auth/mfa", "GET", undefined, t);
    expect(st.json.data.emailEnabled).toBe(false);
  });
});