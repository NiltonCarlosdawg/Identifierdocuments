import { timingSafeEqual } from "node:crypto";
import Elysia from "elysia";
import { Type as t } from "@sinclair/typebox";
import { checkRateLimit } from "../middleware/rateLimit";
import { getClientIp } from "../lib/ip";
import {
  applyProviderEvent, mapResendEvent, mapSendgridEvent, providerWebhookSecret,
} from "../services/email/provider-events.service";

/**
 * Avisos de entrega do fornecedor de e-mail (Resend e SendGrid).
 *
 * Público, autenticado por um segredo partilhado (`EMAIL_PROVIDER_WEBHOOK_SECRET`), enviado no
 * cabeçalho `x-docid-email-secret` ou em `?token=`. Sem segredo configurado, o endpoint responde
 * 503: nunca fica aberto por esquecimento.
 */
function sameSecret(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function authorized(request: any): "ok" | "disabled" | "unauthorized" {
  const secret = providerWebhookSecret();
  if (!secret) return "disabled";
  const url = new URL(request.url);
  const given = request.headers.get("x-docid-email-secret") ?? url.searchParams.get("token") ?? "";
  return given && sameSecret(given, secret) ? "ok" : "unauthorized";
}

export const emailProviderEventsModule = new (Elysia as any)({ prefix: "/webhooks/email-events" })

  .post("/resend", async ({ body, request, set }: any) => {
    const ip = getClientIp(request);
    if (!(await checkRateLimit(`email-events:${ip}`, 120, 60_000))) {
      set.status = 429;
      return { error: { code: "RATE_LIMITED", message: "Demasiados avisos seguidos." } };
    }
    const auth = authorized(request);
    if (auth === "disabled") {
      set.status = 503;
      return { error: { code: "WEBHOOK_DISABLED", message: "Avisos de entrega não estão configurados." } };
    }
    if (auth === "unauthorized") {
      set.status = 401;
      return { error: { code: "UNAUTHORIZED", message: "Segredo inválido." } };
    }

    const kind = mapResendEvent(String(body?.type ?? ""));
    const messageId = String(body?.data?.email_id ?? "");
    if (!kind || !messageId) return { data: { updated: 0, ignored: true } };
    const updated = await applyProviderEvent({
      provider: "resend", messageId, kind,
      reason: typeof body?.data?.bounce?.message === "string" ? body.data.bounce.message : null,
      at: body?.created_at ? new Date(body.created_at) : undefined,
    });
    return { data: { updated, ignored: false } };
  }, {
    body: t.Object({
      type: t.String({ maxLength: 120 }),
      created_at: t.Optional(t.String({ maxLength: 40 })),
      data: t.Object({
        email_id: t.String({ maxLength: 300 }),
        bounce: t.Optional(t.Object({ message: t.Optional(t.String({ maxLength: 1000 })) })),
      }),
    }),
    detail: { summary: "Avisos de entrega do Resend", tags: ["Público"] },
  })

  .post("/sendgrid", async ({ body, request, set }: any) => {
    const ip = getClientIp(request);
    if (!(await checkRateLimit(`email-events:${ip}`, 120, 60_000))) {
      set.status = 429;
      return { error: { code: "RATE_LIMITED", message: "Demasiados avisos seguidos." } };
    }
    const auth = authorized(request);
    if (auth === "disabled") {
      set.status = 503;
      return { error: { code: "WEBHOOK_DISABLED", message: "Avisos de entrega não estão configurados." } };
    }
    if (auth === "unauthorized") {
      set.status = 401;
      return { error: { code: "UNAUTHORIZED", message: "Segredo inválido." } };
    }

    let updated = 0;
    for (const ev of (Array.isArray(body) ? body : [body]).slice(0, 500)) {
      const kind = mapSendgridEvent(String(ev?.event ?? ""));
      const messageId = String(ev?.sg_message_id ?? "");
      if (!kind || !messageId) continue;
      const seconds = Number(ev?.timestamp);
      updated += await applyProviderEvent({
        provider: "sendgrid", messageId, kind,
        reason: typeof ev?.reason === "string" ? ev.reason : null,
        at: Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000) : undefined,
      });
    }
    return { data: { updated } };
  }, {
    body: t.Union([
      t.Array(t.Object({
        event: t.String({ maxLength: 60 }),
        sg_message_id: t.String({ maxLength: 400 }),
        reason: t.Optional(t.String({ maxLength: 1000 })),
        timestamp: t.Optional(t.Integer()),
      }), { maxItems: 500 }),
      t.Object({
        event: t.String({ maxLength: 60 }),
        sg_message_id: t.String({ maxLength: 400 }),
        reason: t.Optional(t.String({ maxLength: 1000 })),
        timestamp: t.Optional(t.Integer()),
      }),
    ]),
    detail: { summary: "Avisos de entrega do SendGrid", tags: ["Público"] },
  });
