/** WhatsApp (migração 0043): consentimento, código, fila, worker, webhook e "PARAR", contra uma Graph API falsa. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { db } from "../db";
import { withTenant } from "../db/withTenant";
import { organizations, plans, roles, sectors, userRoles, users, whatsappMessages } from "../db/schema";
import {
  confirmPhone, enqueueWhatsApp, handleWebhook, maskPhone, normalizePhone, phoneStatus, removePhone, startPhoneVerification,
  verifySignature, wantsWhatsApp,
} from "../services/whatsapp.service";
import { runWhatsAppWorkerOnce } from "../jobs/whatsapp-worker";
import { whatsappWebhookModule } from "../modules/whatsapp.module";
import { onDocumentExpiring } from "../services/email/tenant-email.service";

/* Graph API falsa: guarda os pedidos e responde conforme `nextReply`. */
const received: any[] = [];
let nextReply: { status: number; body: unknown } | null = null;
let seq = 0;
const graph = Bun.serve({
  port: 0,
  async fetch(req) {
    const body = await req.json();
    received.push({ path: new URL(req.url).pathname, auth: req.headers.get("authorization"), body });
    const r = nextReply ?? { status: 200, body: { messages: [{ id: `wamid.${++seq}` }] } };
    nextReply = null;
    return Response.json(r.body, { status: r.status });
  },
});

const ENV = {
  WHATSAPP_ENABLED: "true", WHATSAPP_TOKEN: "test-token", WHATSAPP_PHONE_NUMBER_ID: "1234567890",
  WHATSAPP_API_BASE: `http://127.0.0.1:${graph.port}`, WHATSAPP_APP_SECRET: "app-secret-de-teste", WHATSAPP_VERIFY_TOKEN: "verifica-me",
};
const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
let orgId = "";
let ana: { userId: string; tenantId: string }, bruno: { userId: string; tenantId: string };
const phoneAna = `+2449${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;
const lastCode = () => received.filter((r) => r.body?.template?.name === "docid_codigo").at(-1)?.body.template.components[0].parameters[0].text as string;
const msgs = () => withTenant(orgId, (tx) => tx.select().from(whatsappMessages).where(eq(whatsappMessages.tenantId, orgId)).orderBy(whatsappMessages.createdAt));

beforeAll(async () => {
  Object.assign(process.env, ENV);
  const [plan] = await db.select().from(plans).where(eq(plans.isFree, true)).limit(1);
  const [org] = await db.insert(organizations).values({ name: `WA ${tag}`, slug: `wa-${tag}`, identifierPrefix: "WA", planId: plan.id }).returning();
  orgId = org.id;
  await withTenant(orgId, async (tx) => {
    const [sec] = await tx.insert(sectors).values({ tenantId: orgId, name: "Jurídico", code: "JUR" }).returning();
    const [a] = await tx.insert(users).values({ tenantId: orgId, sectorId: sec.id, email: `wa-a-${tag}@test.com`, passwordHash: "x", fullName: "Ana Silva" }).returning();
    const [b] = await tx.insert(users).values({ tenantId: orgId, sectorId: sec.id, email: `wa-b-${tag}@test.com`, passwordHash: "x", fullName: "Bruno Costa" }).returning();
    ana = { userId: a.id, tenantId: orgId };
    bruno = { userId: b.id, tenantId: orgId };
  });
});

afterAll(async () => {
  await withTenant(orgId, async (tx) => {
    await tx.delete(whatsappMessages).where(eq(whatsappMessages.tenantId, orgId));
    await tx.execute(sql`DELETE FROM email_logs WHERE tenant_id = ${orgId}`);
    await tx.delete(userRoles).where(sql`${userRoles.userId} IN (SELECT id FROM ${users} WHERE ${users.tenantId} = ${orgId})`);
    await tx.delete(roles).where(eq(roles.tenantId, orgId));
    await tx.delete(users).where(eq(users.tenantId, orgId));
    await tx.delete(sectors).where(eq(sectors.tenantId, orgId));
  });
  await db.delete(organizations).where(eq(organizations.id, orgId));
  graph.stop(true);
  for (const k of Object.keys(ENV)) delete process.env[k];
});

describe("regras puras", () => {
  test("números, máscara, preferências e assinatura", () => {
    expect(normalizePhone("923 456 789")).toBe("+244923456789");
    expect(normalizePhone("+244 923-456-789")).toBe("+244923456789");
    expect(normalizePhone("00351 912 345 678")).toBe("+351912345678");
    expect(normalizePhone("+244 222 123 456")).toBeNull(); // fixo angolano: não tem WhatsApp
    expect(normalizePhone("12")).toBeNull();
    expect(maskPhone("+244923456789")).toBe("+2449•• ••• 789");
    expect(wantsWhatsApp({ whatsapp: false }, "document_expiring")).toBe(false);
    expect(wantsWhatsApp({ whatsapp_document_expiring: false }, "document_expiring")).toBe(false);
    expect(wantsWhatsApp({ whatsapp: false }, "verification_code")).toBe(true);
    const sig = "sha256=" + createHmac("sha256", "s").update("{}").digest("hex");
    expect(verifySignature("{}", sig, "s")).toBe(true);
    expect(verifySignature("{ }", sig, "s")).toBe(false);
    expect(verifySignature("{}", sig, "")).toBe(false);
  });
});

describe("com a base de dados e a Graph API falsa", () => {
  test("desligado: nada entra na fila", async () => {
    process.env.WHATSAPP_ENABLED = "false";
    expect(await withTenant(orgId, (tx) => startPhoneVerification(tx, ana, phoneAna, true))).toEqual({ error: "DISABLED" });
    expect(await withTenant(orgId, (tx) => enqueueWhatsApp(tx, { tenantId: orgId, userIds: [ana.userId], event: "document_expiring", params: [], dedupe: "x" }))).toBe(0);
    process.env.WHATSAPP_ENABLED = "true";
  });

  test("número: consentimento obrigatório, código por WhatsApp, tentativas e confirmação", async () => {
    expect(await withTenant(orgId, (tx) => startPhoneVerification(tx, ana, phoneAna, false))).toEqual({ error: "CONSENT_REQUIRED" });
    expect(await withTenant(orgId, (tx) => startPhoneVerification(tx, ana, "222 123", true))).toEqual({ error: "INVALID_PHONE" });
    expect(await withTenant(orgId, (tx) => startPhoneVerification(tx, ana, phoneAna, true))).toEqual({ ok: true, phone: phoneAna });
    // Sem confirmar, os avisos não saem.
    expect(await withTenant(orgId, (tx) => enqueueWhatsApp(tx, { tenantId: orgId, userIds: [ana.userId], event: "document_expiring", params: ["{nome}"], dedupe: "antes" }))).toBe(0);

    expect(await runWhatsAppWorkerOnce()).toBeGreaterThanOrEqual(1);
    const req = received.at(-1);
    expect(req.path).toBe("/v21.0/1234567890/messages");
    expect(req.auth).toBe("Bearer test-token");
    expect(req.body).toMatchObject({ messaging_product: "whatsapp", to: phoneAna.slice(1), type: "template", template: { name: "docid_codigo", language: { code: "pt_PT" } } });
    const code = lastCode();
    expect(code).toMatch(/^\d{6}$/);

    const wrong = code === "000000" ? "111111" : "000000";
    expect(await withTenant(orgId, (tx) => confirmPhone(tx, ana, wrong))).toEqual({ error: "CODE_INVALID" });
    expect(await withTenant(orgId, (tx) => confirmPhone(tx, ana, code))).toEqual({ ok: true });
    expect(await withTenant(orgId, (tx) => phoneStatus(tx, ana))).toMatchObject({ enabled: true, verified: true, phone: maskPhone(phoneAna) });
    expect(await withTenant(orgId, (tx) => confirmPhone(tx, ana, code))).toEqual({ error: "NO_CODE" }); // o código só serve uma vez
  });

  test("avisos: só a quem confirmou, com o primeiro nome, uma vez, e respeitando a preferência", async () => {
    const n = await withTenant(orgId, (tx) => onDocumentExpiring(tx, {
      tenantId: orgId, identifier: "WA-CPS-2026-1130-001", validUntil: "2026-12-07", daysLeft: 7, stage: 2,
      categoryName: "Contrato de Prestação de Serviços", recipientIds: [ana.userId, bruno.userId],
    }));
    expect(n).toBeGreaterThanOrEqual(0); // e-mails (podem estar desligados no ambiente de teste)
    let wa = (await msgs()).filter((m) => m.eventType === "document_expiring");
    expect(wa.map((m) => m.userId)).toEqual([ana.userId]); // o Bruno não tem número
    expect(wa[0].params).toEqual(["Ana", "WA-CPS-2026-1130-001", "Contrato de Prestação de Serviços", "expira daqui a 7 dias (07/12/2026)"]);
    // Repetir o mesmo aviso não duplica.
    await withTenant(orgId, (tx) => onDocumentExpiring(tx, { tenantId: orgId, identifier: "WA-CPS-2026-1130-001", validUntil: "2026-12-07", daysLeft: 7, stage: 2, recipientIds: [ana.userId] }));
    expect((await msgs()).filter((m) => m.eventType === "document_expiring")).toHaveLength(1);
    // Preferência desligada.
    await withTenant(orgId, (tx) => tx.update(users).set({ notificationPreferences: { whatsapp_license_alert: false } }).where(eq(users.id, ana.userId)));
    expect(await withTenant(orgId, (tx) => enqueueWhatsApp(tx, { tenantId: orgId, userIds: [ana.userId], event: "license_alert", params: [], dedupe: "lic" }))).toBe(0);
    await withTenant(orgId, (tx) => tx.update(users).set({ notificationPreferences: {} }).where(eq(users.id, ana.userId)));
  });

  test("worker: enviado, falha definitiva e falha temporária", async () => {
    await runWhatsAppWorkerOnce();
    let wa = (await msgs()).find((m) => m.eventType === "document_expiring")!;
    expect(wa).toMatchObject({ status: "sent" });
    expect(wa.waMessageId).toMatch(/^wamid\./);

    await withTenant(orgId, (tx) => enqueueWhatsApp(tx, { tenantId: orgId, userIds: [ana.userId], event: "approval_requested", params: ["{nome}", "Bruno", "WA-X"], dedupe: "perm" }));
    nextReply = { status: 400, body: { error: { message: "Template name does not exist", code: 132001 } } };
    await runWhatsAppWorkerOnce();
    wa = (await msgs()).find((m) => m.dedupeKey === `perm:${ana.userId}`)!;
    expect(wa.status).toBe("failed");
    expect(wa.lastError).toContain("132001");

    await withTenant(orgId, (tx) => enqueueWhatsApp(tx, { tenantId: orgId, userIds: [ana.userId], event: "approval_requested", params: ["{nome}", "Bruno", "WA-Y"], dedupe: "temp" }));
    nextReply = { status: 503, body: { error: { message: "Service unavailable", code: 2 } } };
    await runWhatsAppWorkerOnce();
    wa = (await msgs()).find((m) => m.dedupeKey === `temp:${ana.userId}`)!;
    expect(wa.status).toBe("queued");
    expect(wa.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 30_000); // espera antes de tentar outra vez
  });

  test("webhook: assinatura, estados que nunca recuam e PARAR", async () => {
    const sent = (await msgs()).find((m) => m.status === "sent")!;
    const statuses = (s: string) => ({ entry: [{ changes: [{ value: { statuses: [{ id: sent.waMessageId, status: s, timestamp: String(Math.floor(Date.now() / 1000)) }] } }] }] });
    const post = (payload: unknown, secret = ENV.WHATSAPP_APP_SECRET) => {
      const raw = JSON.stringify(payload);
      return whatsappWebhookModule.handle(new Request("http://localhost/webhooks/whatsapp", {
        method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": "sha256=" + createHmac("sha256", secret).update(raw).digest("hex") }, body: raw,
      }));
    };
    expect((await post(statuses("read"), "outro-segredo")).status).toBe(401);
    expect((await post(statuses("read"))).status).toBe(200);
    expect(await handleWebhook(statuses("delivered"))).toEqual({ statuses: 1, optOuts: 0 }); // chega atrasado
    const after = (await msgs()).find((m) => m.id === sent.id)!;
    expect(after.status).toBe("read");
    expect(after.readAt).not.toBeNull();

    const verify = await whatsappWebhookModule.handle(new Request("http://localhost/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=verifica-me&hub.challenge=42"));
    expect(await verify.text()).toBe("42");
    expect((await whatsappWebhookModule.handle(new Request("http://localhost/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=errado&hub.challenge=42"))).status).toBe(403);

    const stop = { entry: [{ changes: [{ value: { messages: [{ from: phoneAna.slice(1), type: "text", text: { body: "PARAR" } }] } }] }] };
    expect((await post(stop)).status).toBe(200);
    expect(await withTenant(orgId, (tx) => phoneStatus(tx, ana))).toMatchObject({ verified: false, optedOut: true });
    expect(await withTenant(orgId, (tx) => enqueueWhatsApp(tx, { tenantId: orgId, userIds: [ana.userId], event: "document_expiring", params: [], dedupe: "depois" }))).toBe(0);
  });

  test("desligar no perfil apaga o número", async () => {
    await withTenant(orgId, (tx) => removePhone(tx, ana));
    const [u] = await withTenant(orgId, (tx) => tx.select({ p: users.whatsappPhone, o: users.whatsappOptOutAt }).from(users).where(and(eq(users.id, ana.userId))));
    expect(u.p).toBeNull();
    expect(u.o).not.toBeNull();
  });
});
