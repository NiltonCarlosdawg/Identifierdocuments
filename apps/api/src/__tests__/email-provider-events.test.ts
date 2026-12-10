/** Avisos de entrega do fornecedor (0062): mapeamento dos eventos e protecção do webhook. */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import Elysia from "elysia";
import {
  emailProviderEventsModule,
} from "../modules/email-provider-events.module";
import { mapResendEvent, mapSendgridEvent, providerWebhookSecret } from "../services/email/provider-events.service";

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

afterAll(() => {
  if (oldSecret === undefined) delete process.env.EMAIL_PROVIDER_WEBHOOK_SECRET;
  else process.env.EMAIL_PROVIDER_WEBHOOK_SECRET = oldSecret;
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
