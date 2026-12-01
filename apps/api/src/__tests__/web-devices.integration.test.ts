/** Versão web: cada navegador + utilizador é um dispositivo, e desativá-lo termina essa sessão (0046). */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import Elysia from "elysia";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { db } from "../db";
import { withTenant } from "../db/withTenant";
import { devices, organizations, plans, userRoles, roles, users } from "../db/schema";
import { authMiddleware, isDeviceSessionRevoked, verifyToken } from "../middleware/auth";
import { tenantMiddleware } from "../middleware/tenant";
import { authModule } from "../modules/auth.module";
import { devicesModule } from "../modules/devices.module";
import { hashPassword } from "../lib/password";

const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const password = "testpass123";
let orgId = "";
const emails = { admin: `wd-a-${tag}@test.com`, other: `wd-b-${tag}@test.com` };

const app = new (Elysia as any)()
  .use(authMiddleware)
  .get("/whoami", ({ auth, set }: any) => {
    if (!auth) { set.status = 401; return { error: "UNAUTHORIZED" }; }
    return { userId: auth.userId };
  })
  .use(authModule)
  .use(tenantMiddleware) // como no index.ts: dá o tenantId às rotas de /devices
  .use(devicesModule);

const json = (path: string, method: string, body?: unknown, token?: string) => app.handle(new Request(`http://localhost${path}`, {
  method,
  headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body),
}));
const login = async (email: string, device?: { clientId: string; name: string }) => {
  const res = await json("/auth/login", "POST", { email, password, ...(device ? { device } : {}) });
  expect(res.status).toBe(200);
  return (await res.json()).data.token as string;
};
const whoami = async (token: string) => (await json("/whoami", "GET", undefined, token)).status;
const nextSecond = () => Bun.sleep(1100 - (Date.now() % 1000)); // o iat do JWT é em segundos
const webDevices = () => withTenant(orgId, (tx) => tx.select().from(devices).where(and(eq(devices.tenantId, orgId), eq(devices.kind, "web"))));

beforeAll(async () => {
  const [plan] = await db.select().from(plans).where(eq(plans.isFree, true)).limit(1);
  const [org] = await db.insert(organizations).values({ name: `WD ${tag}`, slug: `wd-${tag}`, identifierPrefix: "WD", planId: plan.id }).returning();
  orgId = org.id;
  const hash = await hashPassword(password);
  const [admin] = await db.select().from(roles).where(and(eq(roles.name, "ORG_ADMIN"), isNull(roles.tenantId))).limit(1);
  await withTenant(orgId, async (tx) => {
    const [a] = await tx.insert(users).values({ tenantId: orgId, email: emails.admin, passwordHash: hash, fullName: "Admin WD", tokensValidAfter: new Date(Date.now() - 60_000) }).returning();
    await tx.insert(users).values({ tenantId: orgId, email: emails.other, passwordHash: hash, fullName: "Outra WD", tokensValidAfter: new Date(Date.now() - 60_000) });
    await tx.insert(userRoles).values({ userId: a.id, roleId: admin.id });
  });
});

afterAll(async () => {
  // Os utilizadores e a organização ficam: a auditoria (imutável) refere-os.
  await withTenant(orgId, async (tx) => {
    await tx.delete(devices).where(eq(devices.tenantId, orgId));
    const ids = (await tx.select({ id: users.id }).from(users).where(eq(users.tenantId, orgId))).map(u => u.id);
    if (ids.length) await tx.delete(userRoles).where(inArray(userRoles.userId, ids));
  });
});

describe("isDeviceSessionRevoked", () => {
  test("só tokens com dispositivo; inativo ou emitido antes do corte deixa de valer", () => {
    expect(isDeviceSessionRevoked({ issuedAt: 1 }, null)).toBe(false); // token do desktop (sem did)
    expect(isDeviceSessionRevoked({ issuedAt: 100, deviceId: "d" }, { isActive: true, validAfterSeconds: 100 })).toBe(false);
    expect(isDeviceSessionRevoked({ issuedAt: 99, deviceId: "d" }, { isActive: true, validAfterSeconds: 100 })).toBe(true);
    expect(isDeviceSessionRevoked({ issuedAt: 200, deviceId: "d" }, { isActive: false, validAfterSeconds: 100 })).toBe(true);
    expect(isDeviceSessionRevoked({ issuedAt: 200, deviceId: "d" }, null)).toBe(true);
  });
});

describe("login da versão web", () => {
  const browserA = { clientId: `browserA_${tag}_xxxxxxxx`, name: "Chrome · Windows" };
  const browserB = { clientId: `browserB_${tag}_xxxxxxxx`, name: "Firefox · Windows" };

  test("o navegador conta como dispositivo e o token fica ligado a ele", async () => {
    const token = await login(emails.admin, browserA);
    const payload = await verifyToken(token);
    const list = await webDevices();
    expect(list).toHaveLength(1);
    expect(payload.deviceId).toBe(list[0].id);
    expect(list[0]).toMatchObject({ kind: "web", name: "Chrome · Windows", status: "active", clientId: browserA.clientId });
  });

  test("o mesmo navegador e utilizador reaproveitam o dispositivo; outro utilizador ou navegador é outro", async () => {
    await login(emails.admin, browserA);
    expect(await webDevices()).toHaveLength(1);
    await login(emails.other, browserA); // mesma máquina/navegador, outra pessoa: outra sessão
    await login(emails.admin, browserB);
    expect(await webDevices()).toHaveLength(3);
  });

  test("login sem dispositivo (desktop) não cria dispositivo web nem leva did", async () => {
    const token = await login(emails.admin);
    expect((await verifyToken(token)).deviceId).toBeUndefined();
    expect(await webDevices()).toHaveLength(3);
  });

  test("id do navegador inválido é recusado", async () => {
    const res = await json("/auth/login", "POST", { email: emails.admin, password, device: { clientId: "curto", name: "x" } });
    expect(res.status).toBe(422);
  });

  test("desativar o dispositivo termina só essa sessão; um novo login no mesmo navegador volta a funcionar", async () => {
    const desktop = await login(emails.admin);
    const sessionA = await login(emails.admin, browserA);
    const sessionB = await login(emails.admin, browserB);
    expect(await whoami(sessionA)).toBe(200);

    const deviceA = (await verifyToken(sessionA)).deviceId!;
    const res = await json(`/devices/${deviceA}/deactivate`, "PATCH", undefined, desktop);
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);

    expect(await whoami(sessionA)).toBe(401);
    expect((await json("/auth/refresh", "POST", { token: sessionA })).status).toBe(401);
    expect(await whoami(sessionB)).toBe(200); // outro navegador continua
    expect(await whoami(desktop)).toBe(200); // a app desktop continua

    await nextSecond(); await nextSecond(); // passa o +1 s do corte
    const again = await login(emails.admin, browserA);
    expect((await verifyToken(again)).deviceId).toBe(deviceA); // o mesmo dispositivo, reativado
    expect(await whoami(again)).toBe(200);
    expect(await whoami(sessionA)).toBe(401); // o token antigo continua sem valer
    const refreshed = await json("/auth/refresh", "POST", { token: again });
    expect(refreshed.status).toBe(200);
    expect((await verifyToken((await refreshed.json()).data.token)).deviceId).toBe(deviceA);
  });
});
