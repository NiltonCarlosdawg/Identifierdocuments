/** Avisos de entrega do fornecedor (0062): mapeamento dos eventos e protecção do webhook. */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import Elysia from "elysia";
import { and, eq } from "drizzle-orm";
import { db } from "../db";
import { withTenant } from "../db/withTenant";
import { emailLogs, emailSuppressions, organizations, plans, users } from "../db/schema";
import {
  emailProviderEventsModule,
} from "../modules/email-provider-events.module";
import { applyProviderEvent, mapResendEvent, mapSendgridEvent, providerWebhookSecret } from "../services/email/provider-events.service";

const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
let orgId = "";
const messageId = `msg-${tag}@resend`;

const app = new (Elysia as any)().use(emailProviderEventsModule);
const SECRET = "segredo-de-teste-com-32-caracteres!!";
const oldSecret = process.env.EMAIL_PROVIDER_WEBHOOK_SECRET;

const post = (path: string, body: unknown, secret?: string) =>
  app.handle(new Request(`http://localhost/webhooks/email-events/${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(secret ? { "x-docid-email-secret": secret } : {}),
    },
    body: JSON.stringify(body),
  }));

beforeEach(() => {
  process.env.EMAIL_PROVIDER_WEBHOOK_SECRET = SECRET;
});

afterAll(async () => {
  if (oldSecret === undefined) delete process.env.EMAIL_PROVIDER_WEBHOOK_SECRET;
  else process.env.EMAIL_PROVIDER_WEBHOOK_SECRET = oldSecret;
  if (orgId) {
    await withTenant(orgId, async (tx) => {
      await tx.delete(emailSuppressions).where(eq(emailSuppressions.tenantId, orgId));
      await tx.delete(emailLogs).where(eq(emailLogs.tenantId, orgId));
      await tx.delete(users).where(eq(users.tenantId, orgId));
    });
    await db.delete(organizations).where(eq(organizations.id, orgId));
  }
});

describe("mapeamento dos eventos do fornecedor", () => {
  test("Resend: entregue, devolvido e spam mudam o estado; o resto é ignorado", () => {
    expect(mapResendEvent("email.delivered")).toBe("delivered");
    expect(mapResendEvent("email.bounced")).toBe("bounced");
    expect(mapResendEvent("email.complained")).toBe("complained");
    expect(mapResendEvent("email.opened")).toBeNull();
    expect(mapResendEvent("email.sent")).toBeNull();
  });

  test("SendGrid: delivered, bounce/dropped e spamreport", () => {
    expect(mapSendgridEvent("delivered")).toBe("delivered");
    expect(mapSendgridEvent("bounce")).toBe("bounced");
    expect(mapSendgridEvent("dropped")).toBe("bounced");
    expect(mapSendgridEvent("spamreport")).toBe("complained");
    expect(mapSendgridEvent("open")).toBeNull();
  });

  test("segredo curto não conta como configurado", () => {
    process.env.EMAIL_PROVIDER_WEBHOOK_SECRET = "curto";
    expect(providerWebhookSecret()).toBeNull();
  });
});

describe("actualização do estado (base de dados)", () => {
  test("prepara o tenant de teste", async () => {
    const [plan] = await db.select().from(plans).limit(1);
    const [org] = await db.insert(organizations).values({
      name: `Avisos ${tag}`, slug: `ev-${tag}`, identifierPrefix: "EV", planId: plan.id,
    }).returning();
    orgId = org.id;
    await withTenant(orgId, async (tx) => {
      const [u] = await tx.insert(users).values({
        tenantId: orgId, email: `ev-${tag}@test.com`, passwordHash: "x", fullName: "Pessoa EV",
      }).returning();
      await tx.insert(emailLogs).values({
        tenantId: orgId, eventType: "test", recipientEmail: u.email, subject: "Teste",
        status: "sent", attempts: 1, provider: "tenant:resend", messageId, sentAt: new Date(),
      });
    });
  }, 20_000);

  test("entregue actualiza a linha; devolvido bloqueia o endereço; um entregue atrasado não desfaz", async () => {
    expect(await applyProviderEvent({ provider: "resend", messageId, kind: "delivered" })).toBe(1);
    const status = async () => (await withTenant(orgId, (tx) => tx.query.emailLogs.findFirst({
      where: eq(emailLogs.messageId, messageId), columns: { status: true },
    })))?.status;
    expect(await status()).toBe("delivered");

    expect(await applyProviderEvent({ provider: "resend", messageId, kind: "bounced", reason: "caixa cheia" })).toBe(1);
    expect(await status()).toBe("bounced");
    const blocked = await withTenant(orgId, (tx) => tx.query.emailSuppressions.findFirst({
      where: and(eq(emailSuppressions.tenantId, orgId), eq(emailSuppressions.email, `ev-${tag}@test.com`)),
      columns: { reason: true, detail: true },
    }));
    expect(blocked?.reason).toBe("bounced");
    expect(blocked?.detail).toBe("caixa cheia");

    expect(await applyProviderEvent({ provider: "resend", messageId, kind: "delivered" })).toBe(0);
    expect(await status()).toBe("bounced");
  }, 20_000);
});

describe("webhook público", () => {
  test("sem segredo configurado responde 503", async () => {
    delete process.env.EMAIL_PROVIDER_WEBHOOK_SECRET;
    const res = await post("resend", { type: "email.delivered", data: { email_id: "x" } });
    expect(res.status).toBe(503);
  });

  test("segredo errado responde 401", async () => {
    const res = await post("resend", { type: "email.delivered", data: { email_id: "x" } }, "outro-segredo-qualquer-123456");
    expect(res.status).toBe(401);
  });

  test("evento sem interesse responde 200 sem tocar na base", async () => {
    const res = await post("resend", { type: "email.opened", data: { email_id: "x" } }, SECRET);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { updated: 0, ignored: true } });
  });

  test("lote vazio do SendGrid responde 200", async () => {
    const res = await post("sendgrid", [], SECRET);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { updated: 0 } });
  });
});
