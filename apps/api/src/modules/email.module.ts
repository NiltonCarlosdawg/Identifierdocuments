import fs from "node:fs";
import Elysia from "elysia";
import { Type as t } from "@sinclair/typebox";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { withTenant } from "../db/withTenant";
import { approvals, auditLogs, EMAIL_EVENT_TYPES, emailLogs, organizations, signatureRequests, tenantEmailSettings, users } from "../db/schema";
import { getFreshRoles, requireRole, type AuthPayload } from "../middleware/auth";
import { checkRateLimit } from "../middleware/rateLimit";
import { getClientIp } from "../lib/ip";
import { safeError } from "../lib/errors";
import { encryptSecret, isSecretBoxConfigured } from "../lib/secret-box";
import { verifyApprovalToken, verifyDownloadToken, verifySignatureToken, verifyUnsubscribeToken } from "../lib/signed-link";
import { resolveSafeSmtpHost, SmtpHostError } from "../lib/smtp-guard";
import { downloadDocument } from "../services/attachment.service";
import { declineSignature, signSignature, signatureExpired } from "../services/signature.service";
import { resolveApproval } from "../services/approval.service";
import { fallbackMode, optOutEmail, resolveSender } from "../services/email/tenant-email.service";
import { addSuppression, listSuppressions, normalizeEmail, removeSuppression } from "../services/email/suppression.service";
import { checkEmailDomain, domainFromEmail, isDomain } from "../services/email/domain-check.service";
import { detectSmtp } from "../services/email/smtp-autodetect";
import { renderTestEmail } from "../services/email/templates";
import { cleanDisplayName, formatAddress, isValidEmail, sendEmail } from "../services/email/transport";

type Settings = typeof tenantEmailSettings.$inferSelect;

/** Nunca devolver o segredo: só se existe. */
function publicSettings(s: Settings | undefined) {
  if (!s) return null;
  const { secretEncrypted, ...rest } = s;
  return { ...rest, hasSecret: Boolean(secretEncrypted) };
}

const settingsBody = t.Object({
  provider: t.Union([t.Literal("smtp"), t.Literal("resend"), t.Literal("sendgrid")]),
  fromEmail: t.String({ maxLength: 254 }),
  fromName: t.Optional(t.Union([t.String({ maxLength: 100 }), t.Null()])),
  replyTo: t.Optional(t.Union([t.String({ maxLength: 254 }), t.Null()])),
  smtpHost: t.Optional(t.Union([t.String({ maxLength: 253 }), t.Null()])),
  smtpPort: t.Optional(t.Union([t.Integer(), t.Null()])),
  smtpSecurity: t.Optional(t.Union([t.Literal("ssl"), t.Literal("starttls"), t.Literal("none"), t.Null()])),
  smtpUser: t.Optional(t.Union([t.String({ maxLength: 254 }), t.Null()])),
  /** Password SMTP ou chave de API. Omitir para manter o segredo já guardado. */
  secret: t.Optional(t.String({ maxLength: 2048 })),
  enabled: t.Optional(t.Boolean()),
  /** Marca nos e-mails (0066). */
  logoUrl: t.Optional(t.Union([t.String({ maxLength: 500 }), t.Null()])),
  accentColor: t.Optional(t.Union([t.String({ maxLength: 7 }), t.Null()])),
  footerNote: t.Optional(t.Union([t.String({ maxLength: 200 }), t.Null()])),
});

const fail = (set: any, status: number, code: string, message: string) => {
  set.status = status;
  return { error: { code, message } };
};


async function saveSettings({ tenantId, auth, body, set, request }: any) {
  if (!isValidEmail(body.fromEmail)) return fail(set, 422, "VALIDATION_ERROR", "E-mail do remetente inválido.");
  if (body.replyTo && !isValidEmail(body.replyTo)) return fail(set, 422, "VALIDATION_ERROR", "E-mail de resposta inválido.");
  if (body.logoUrl) {
    try {
      const u = new URL(body.logoUrl);
      if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("protocolo");
    } catch {
      return fail(set, 422, "VALIDATION_ERROR", "O endereço do logótipo tem de começar por https:// ou http://.");
    }
  }
  if (body.accentColor && !/^#[0-9a-fA-F]{6}$/.test(body.accentColor)) {
    return fail(set, 422, "VALIDATION_ERROR", "A cor tem de ter o formato #RRGGBB.");
  }

  if (body.provider === "smtp") {
    if (!body.smtpHost || !body.smtpPort || !body.smtpSecurity) {
      return fail(set, 422, "VALIDATION_ERROR", "SMTP exige host, porta e segurança (ssl, starttls ou none).");
    }
    try {
      await resolveSafeSmtpHost(body.smtpHost, body.smtpPort);
    } catch (err: any) {
      return fail(set, 422, "SMTP_HOST_REJECTED", err instanceof SmtpHostError ? err.message : "Host SMTP inválido.");
    }
  }
  if (body.secret !== undefined && !isSecretBoxConfigured()) {
    return fail(set, 500, "SECRETS_KEY_MISSING", "O servidor não tem EMAIL_SECRETS_KEY configurada; não é possível guardar credenciais.");
  }

  try {
    return await withTenant(tenantId, async (tx) => {
      const existing = await tx.query.tenantEmailSettings.findFirst({ where: eq(tenantEmailSettings.tenantId, tenantId) });
      const providerChanged = existing && existing.provider !== body.provider;
      let secretEncrypted = existing?.secretEncrypted ?? null;
      if (body.secret !== undefined) {
        secretEncrypted = body.secret ? encryptSecret(body.secret, tenantId) : null;
      } else if (providerChanged) {
        // Não reaproveitar uma password SMTP como chave de API (ou vice-versa).
        secretEncrypted = null;
      }
      if (body.provider !== "smtp" && !secretEncrypted) {
        return fail(set, 422, "VALIDATION_ERROR", "Indique a chave de API do fornecedor.");
      }

      const values = {
        tenantId,
        provider: body.provider,
        fromEmail: body.fromEmail.trim(),
        fromName: body.fromName ? cleanDisplayName(body.fromName) : null,
        replyTo: body.replyTo?.trim() || null,
        smtpHost: body.provider === "smtp" ? body.smtpHost.trim() : null,
        smtpPort: body.provider === "smtp" ? body.smtpPort : null,
        smtpSecurity: body.provider === "smtp" ? body.smtpSecurity : null,
        smtpUser: body.provider === "smtp" ? (body.smtpUser?.trim() || null) : null,
        logoUrl: body.logoUrl?.trim() || null,
        accentColor: body.accentColor?.trim() || null,
        footerNote: body.footerNote?.trim().slice(0, 200) || null,
        secretEncrypted,
        enabled: body.enabled ?? existing?.enabled ?? true,
        verifiedAt: null, // qualquer alteração exige novo teste
        updatedBy: auth.userId,
        updatedAt: new Date(),
      };
      const [saved] = await tx.insert(tenantEmailSettings).values(values)
        .onConflictDoUpdate({ target: tenantEmailSettings.tenantId, set: values })
        .returning();

      await tx.insert(auditLogs).values({
        tenantId, userId: auth.userId, action: "EMAIL_SETTINGS_UPDATED", resource: "tenant_email_settings",
        resourceId: tenantId, ip: getClientIp(request),
        metadata: JSON.stringify({
          provider: body.provider, fromEmail: values.fromEmail, secretChanged: body.secret !== undefined,
          brandingChanged: Boolean(body.logoUrl !== undefined || body.accentColor !== undefined || body.footerNote !== undefined),
        }),
      });
      return { data: publicSettings(saved) };
    });
  } catch (err: any) {
    return fail(set, 400, "EMAIL_SETTINGS_ERROR", safeError(err));
  }
}

async function sendTestEmail({ tenantId, auth, body, set }: any) {
  if (!isValidEmail(body.to)) return fail(set, 422, "VALIDATION_ERROR", "Destinatário inválido.");
  if (!(await checkRateLimit(`email-test:${tenantId}`, 5, 10 * 60_000))) {
    return fail(set, 429, "RATE_LIMITED", "Demasiados testes. Tente novamente dentro de alguns minutos.");
  }
  const prep = await withTenant(tenantId, async (tx) => {
    const org = await tx.query.organizations.findFirst({ where: eq(organizations.id, tenantId) });
    const cfg = await tx.query.tenantEmailSettings.findFirst({
      where: eq(tenantEmailSettings.tenantId, tenantId),
      columns: { logoUrl: true, accentColor: true, footerNote: true },
    });
    return { resolution: await resolveSender(tx, tenantId), tenantName: org?.name ?? "DocID", branding: cfg ?? null };
  });
  const res0 = prep.resolution;
  if (res0.ok === false) return fail(set, 422, res0.reason, res0.message);
  const sender = res0.sender;
  const senderLabel = formatAddress(sender.fromName, sender.fromEmail);
  const rendered = renderTestEmail({ tenantName: prep.tenantName, sender: senderLabel, branding: prep.branding });

  let error: string | null = null;
  let messageId: string | null = null;
  try {
    messageId = await sendEmail(sender, { ...rendered, to: body.to });
  } catch (err: any) {
    error = String(err?.message ?? err).slice(0, 1000);
  }

  await withTenant(tenantId, async (tx) => {
    const now = new Date();
    await tx.insert(emailLogs).values({
      tenantId, eventType: "test", recipientEmail: body.to, recipientUserId: auth.userId,
      subject: rendered.subject, status: error ? "failed" : "sent", attempts: 1,
      provider: `${sender.source}:${sender.provider}`, sender: senderLabel, messageId,
      lastError: error, sentAt: error ? null : now,
    });
    if (sender.source === "tenant") {
      await tx.update(tenantEmailSettings).set({
        lastTestAt: now, lastTestError: error, ...(error ? {} : { verifiedAt: now }),
      }).where(eq(tenantEmailSettings.tenantId, tenantId));
    }
  });

  if (error) return fail(set, 502, "EMAIL_TEST_FAILED", error);
  return { data: { sent: true, sender: senderLabel, source: sender.source } };
}

/* ─────────────── Configuração e histórico (só ORG_ADMIN do próprio tenant) ─────────────── */

export const emailModule = new (Elysia as any)({ prefix: "/email" })
  .use(requireRole("ORG_ADMIN"))

  .get("/settings", async ({ tenantId }: any) => {
    const row = await withTenant(tenantId, (tx) =>
      tx.query.tenantEmailSettings.findFirst({ where: eq(tenantEmailSettings.tenantId, tenantId) }));
    return {
      data: {
        settings: publicSettings(row),
        fallbackMode: fallbackMode(),
        platformFallbackAvailable: Boolean(process.env.SMTP_HOST),
      },
    };
  }, { detail: { summary: "Configuração de e-mail da organização", tags: ["E-mail"] } })

  .put("/settings", ({ tenantId, auth, body, set, request }: any) => saveSettings({ tenantId, auth, body, set, request }), { body: settingsBody, detail: { summary: "Guardar configuração de e-mail", tags: ["E-mail"] } })

  /**
   * Configuração rápida: só e-mail + palavra-passe. Descobre o servidor SMTP, confirma o
   * login, guarda (encriptado) e envia um e-mail de teste para o administrador.
   */
  .post("/settings/quick", async ({ tenantId, auth, body, set, request }: any) => {
    const email = body.email.trim().toLowerCase();
    if (!isValidEmail(email)) return fail(set, 422, "VALIDATION_ERROR", "E-mail inválido.");
    if (!isSecretBoxConfigured()) {
      return fail(set, 500, "SECRETS_KEY_MISSING", "O servidor não tem EMAIL_SECRETS_KEY configurada; não é possível guardar credenciais.");
    }
    // Cada pedido pode fazer logins noutro servidor: limite apertado contra abuso.
    if (!(await checkRateLimit(`email-quick:${tenantId}`, 5, 10 * 60_000))) {
      return fail(set, 429, "RATE_LIMITED", "Demasiadas tentativas. Tente novamente dentro de alguns minutos.");
    }

    const found = await detectSmtp(email, body.password);
    if (found.ok === false) return fail(set, 422, found.reason, found.hint ? `${found.message} ${found.hint}` : found.message);

    const ctx = await withTenant(tenantId, async (tx) => ({
      org: await tx.query.organizations.findFirst({ where: eq(organizations.id, tenantId), columns: { name: true } }),
      me: await tx.query.users.findFirst({ where: eq(users.id, auth.userId), columns: { email: true } }),
    }));
    const saved: any = await saveSettings({
      tenantId, auth, set, request,
      body: {
        provider: "smtp", fromEmail: email, fromName: body.fromName?.trim() || ctx.org?.name || null, replyTo: null,
        smtpHost: found.host, smtpPort: found.port, smtpSecurity: found.security, smtpUser: email,
        secret: body.password, enabled: true,
      },
    });
    if (saved?.error) return saved;

    const to = ctx.me?.email && isValidEmail(ctx.me.email) ? ctx.me.email : email;
    const test: any = await sendTestEmail({ tenantId, auth, set, body: { to } });
    set.status = 200; // o login já foi confirmado: uma falha no teste não desfaz a configuração
    return {
      data: {
        settings: saved.data,
        detected: { host: found.host, port: found.port, security: found.security, provider: found.provider },
        testSentTo: test?.error ? null : to,
        testError: test?.error?.message ?? null,
      },
    };
  }, {
    body: t.Object({
      email: t.String({ maxLength: 254 }),
      password: t.String({ minLength: 1, maxLength: 512 }),
      fromName: t.Optional(t.String({ maxLength: 100 })),
    }),
    detail: { summary: "Configurar o e-mail só com e-mail e palavra-passe", tags: ["E-mail"] },
  })

  .delete("/settings", async ({ tenantId, auth, request }: any) => {
    await withTenant(tenantId, async (tx) => {
      await tx.delete(tenantEmailSettings).where(eq(tenantEmailSettings.tenantId, tenantId));
      await tx.insert(auditLogs).values({
        tenantId, userId: auth.userId, action: "EMAIL_SETTINGS_DELETED", resource: "tenant_email_settings",
        resourceId: tenantId, ip: getClientIp(request),
      });
    });
    return { data: { deleted: true, fallbackMode: fallbackMode() } };
  }, { detail: { summary: "Remover configuração (volta ao e-mail da plataforma)", tags: ["E-mail"] } })

  .post("/settings/test", ({ tenantId, auth, body, set }: any) => sendTestEmail({ tenantId, auth, body, set }), {
    body: t.Object({ to: t.String({ maxLength: 254 }) }),
    detail: { summary: "Enviar e-mail de teste com a configuração actual", tags: ["E-mail"] },
  })

  /** SPF, DKIM e DMARC do domínio do remetente (só leitura de DNS). */
  .post("/domain-check", async ({ tenantId, body, set }: any) => {
    if (!(await checkRateLimit(`email-domain:${tenantId}`, 10, 10 * 60_000))) {
      return fail(set, 429, "RATE_LIMITED", "Demasiados pedidos. Tente novamente dentro de alguns minutos.");
    }
    let domain: string | null = body?.domain?.trim() || null;
    if (domain && !isDomain(domain)) return fail(set, 422, "VALIDATION_ERROR", "Domínio inválido.");
    if (!domain) {
      const cfg = await withTenant(tenantId, (tx) => tx.query.tenantEmailSettings.findFirst({
        where: eq(tenantEmailSettings.tenantId, tenantId), columns: { fromEmail: true },
      }));
      domain = cfg?.fromEmail ? domainFromEmail(cfg.fromEmail) : null;
    }
    if (!domain) return fail(set, 422, "VALIDATION_ERROR", "Indique o domínio a verificar (ex.: empresa.ao).");
    try {
      return { data: await checkEmailDomain(domain) };
    } catch (err: any) {
      return fail(set, 422, "VALIDATION_ERROR", safeError(err));
    }
  }, {
    body: t.Optional(t.Object({ domain: t.Optional(t.String({ maxLength: 253 })) })),
    detail: { summary: "Verificar SPF, DKIM e DMARC do domínio", tags: ["E-mail"] },
  })

  .get("/logs", async ({ tenantId, query }: any) => {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    return withTenant(tenantId, async (tx) => {
      const conds = [eq(emailLogs.tenantId, tenantId)];
      if (query.status) conds.push(eq(emailLogs.status, query.status));
      if (query.eventType) conds.push(eq(emailLogs.eventType, query.eventType));
      const where = and(...conds);
      // template_data fica de fora: o histórico não precisa do conteúdo dos e-mails.
      const rows = await tx.select({
        id: emailLogs.id, eventType: emailLogs.eventType, recipientEmail: emailLogs.recipientEmail,
        recipientUserId: emailLogs.recipientUserId, documentId: emailLogs.documentId, subject: emailLogs.subject,
        status: emailLogs.status, attempts: emailLogs.attempts, maxAttempts: emailLogs.maxAttempts,
        nextAttemptAt: emailLogs.nextAttemptAt, provider: emailLogs.provider, sender: emailLogs.sender,
        lastError: emailLogs.lastError, createdAt: emailLogs.createdAt, sentAt: emailLogs.sentAt,
      }).from(emailLogs).where(where).orderBy(desc(emailLogs.createdAt)).limit(limit).offset((page - 1) * limit);
      const [{ total }] = await tx.select({ total: sql<number>`count(*)::int` }).from(emailLogs).where(where);
      return { data: rows, meta: { total, page, limit } };
    });
  }, {
    query: t.Object({
      page: t.Optional(t.String()), limit: t.Optional(t.String()),
      status: t.Optional(t.Union([
        t.Literal("queued"), t.Literal("sending"), t.Literal("sent"), t.Literal("failed"), t.Literal("skipped"),
        t.Literal("delivered"), t.Literal("bounced"), t.Literal("complained"),
      ])), 
      eventType: t.Optional(t.Union(EMAIL_EVENT_TYPES.map((e) => t.Literal(e)))),
    }),
    detail: { summary: "Histórico de envios de e-mail", tags: ["E-mail"] },
  })

  .post("/logs/:id/retry", async ({ tenantId, params, set }: any) => {
    const [row] = await withTenant(tenantId, (tx) => tx.update(emailLogs)
      .set({ status: "queued", attempts: 0, nextAttemptAt: new Date(), lastError: null, updatedAt: new Date() })
      .where(and(eq(emailLogs.id, params.id), eq(emailLogs.tenantId, tenantId),
        inArray(emailLogs.status, ["failed", "skipped"]), sql`${emailLogs.eventType} <> 'test'`))
      .returning({ id: emailLogs.id }));
    if (!row) return fail(set, 404, "NOT_FOUND", "E-mail não encontrado ou não pode ser reenviado.");
    return { data: { id: row.id, status: "queued" } };
  }, {
    params: t.Object({ id: t.String({ format: "uuid" }) }),
    detail: { summary: "Voltar a pôr na fila um e-mail falhado", tags: ["E-mail"] },
  })

  /** Lista de bloqueio: endereços devolvidos, marcados como spam ou bloqueados à mão. */
  .get("/suppressions", async ({ tenantId }: any) =>
    withTenant(tenantId, async (tx) => ({ data: await listSuppressions(tx, tenantId) })),
    { detail: { summary: "Endereços bloqueados", tags: ["E-mail"] } })

  .post("/suppressions", async ({ tenantId, body, set }: any) => {
    if (!isValidEmail(body.email)) return fail(set, 422, "VALIDATION_ERROR", "E-mail inválido.");
    await withTenant(tenantId, (tx) => addSuppression(tx, tenantId, normalizeEmail(body.email), "manual", body.detail));
    return { data: { email: normalizeEmail(body.email), reason: "manual" } };
  }, {
    body: t.Object({ email: t.String({ maxLength: 254 }), detail: t.Optional(t.String({ maxLength: 500 })) }),
    detail: { summary: "Bloquear um endereço à mão", tags: ["E-mail"] },
  })

  .delete("/suppressions/:id", async ({ tenantId, params, set }: any) => {
    const removed = await withTenant(tenantId, (tx) => removeSuppression(tx, tenantId, params.id));
    if (!removed) return fail(set, 404, "NOT_FOUND", "Endereço não encontrado na lista.");
    return { data: { removed: true } };
  }, {
    params: t.Object({ id: t.String({ format: "uuid" }) }),
    detail: { summary: "Retirar um endereço da lista de bloqueio", tags: ["E-mail"] },
  });

/* ─────────────────────── Link de download dos e-mails (público, assinado) ─────────────────────── */

/** Página pública: sem cache (o link é pessoal) e sem indexação. */
function publicPage(set: any) {
  return (status: number, title: string, message: string) => {
    set.status = status;
    set.headers["Content-Type"] = "text/html; charset=utf-8";
    set.headers["Cache-Control"] = "no-store";
    set.headers["Referrer-Policy"] = "no-referrer";
    set.headers["X-Robots-Tag"] = "noindex";
    return htmlPage(title, message);
  };
}

function htmlPage(title: string, message: string): string {
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
  return `<!doctype html><html lang="pt"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title></head>
<body style="font-family:Segoe UI,Roboto,Arial,sans-serif;background:#f3f4f6;margin:0;padding:48px 16px;">
<div style="max-width:480px;margin:0 auto;background:#fff;border:1px solid #e5e7eb;border-radius:10px;padding:28px;">
<h1 style="font-size:18px;margin:0 0 12px;color:#1f2937;">${esc(title)}</h1><p style="margin:0;color:#4b5563;line-height:1.6;">${esc(message)}</p></div></body></html>`;
}

function signFormPage(d: {
  token: string; tenantName: string; requestTitle: string; documentIdentifier: string;
  expiresAt: string; consent: string; signerName: string;
}): string {
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
  const until = new Intl.DateTimeFormat("pt-PT", { timeZone: process.env.EMAIL_TIMEZONE || "Africa/Luanda", day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date(d.expiresAt));
  const label = "display:block;font-size:13px;font-weight:600;color:#374151;margin:16px 0 6px;";
  const field = "width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid #d1d5db;border-radius:6px;font-size:15px;color:#1f2937;";
  return `<!doctype html><html lang="pt"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Assinar documento</title></head>
<body style="font-family:Segoe UI,Roboto,Arial,sans-serif;background:#f3f4f6;margin:0;padding:32px 16px;">
<div style="max-width:560px;margin:0 auto;background:#fff;border:1px solid #e5e7eb;border-radius:10px;padding:28px;">
<p style="margin:0 0 4px;color:#6b7280;font-size:13px;font-weight:600;">${esc(d.tenantName)}</p>
<h1 style="font-size:20px;margin:0 0 6px;color:#1f2937;">Assinar documento</h1>
<p style="margin:0 0 16px;color:#4b5563;font-size:14px;line-height:1.6;">Pedido: <strong>${esc(d.requestTitle)}</strong>${d.documentIdentifier ? ` · ${esc(d.documentIdentifier)}` : ""}<br>Prazo: ${esc(until)}</p>
<form method="post" action="/email-links/sign">
<input type="hidden" name="token" value="${esc(d.token)}">
<p style="margin:0 0 8px;padding:12px 14px;border-left:3px solid #1d4ed8;background:#eff6ff;color:#1f2937;font-size:13px;line-height:1.6;">${esc(d.consent)}</p>
<label style="${label}" for="name">Escreva o seu nome completo, igual ao do perfil (${esc(d.signerName)})</label>
<input id="name" name="name" required maxlength="200" autocomplete="name" style="${field}">
<label style="display:flex;gap:8px;align-items:flex-start;margin:16px 0;font-size:14px;color:#1f2937;line-height:1.5;">
<input type="checkbox" name="consent" value="sim" required style="margin-top:3px;"> Confirme que leu o documento e aceita o texto de consentimento acima.
</label>
<button type="submit" name="action" value="sign" style="display:inline-block;padding:12px 22px;font-size:15px;font-weight:600;color:#fff;background:#1d4ed8;border:0;border-radius:6px;cursor:pointer;">Assinar</button>
<label style="${label}" for="reason">Se não puder assinar, escreva o motivo e recuse</label>
<textarea id="reason" name="reason" maxlength="500" rows="3" style="${field}"></textarea>
<button type="submit" name="action" value="decline" style="display:inline-block;margin-top:12px;padding:10px 18px;font-size:14px;font-weight:600;color:#b91c1c;background:#fef2f2;border:1px solid #fca5a5;border-radius:6px;cursor:pointer;">Recusar assinatura</button>
</form>
<p style="margin:20px 0 0;color:#6b7280;font-size:12px;line-height:1.5;">O link é pessoal. Não o reencaminhe. A assinatura guarda o seu nome, a hora e o endereço IP.</p>
</div></body></html>`;
}

function approvalFormPage(d: {
  token: string; tenantName: string; kind: string; documentIdentifier: string; documentTitle: string;
  requesterName: string; sectorName: string | null; requestedAt: string;
}): string {
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
  const when = new Intl.DateTimeFormat("pt-PT", {
    timeZone: process.env.EMAIL_TIMEZONE || "Africa/Luanda", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit",
  }).format(new Date(d.requestedAt));
  const label = "display:block;font-size:13px;font-weight:600;color:#374151;margin:16px 0 6px;";
  return `<!doctype html><html lang="pt"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Decidir pedido</title></head>
<body style="font-family:Segoe UI,Roboto,Arial,sans-serif;background:#f3f4f6;margin:0;padding:32px 16px;">
<div style="max-width:560px;margin:0 auto;background:#fff;border:1px solid #e5e7eb;border-radius:10px;padding:28px;">
<p style="margin:0 0 4px;color:#6b7280;font-size:13px;font-weight:600;">${esc(d.tenantName)}</p>
<h1 style="font-size:20px;margin:0 0 6px;color:#1f2937;">${esc(d.kind)}</h1>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="border-top:1px solid #e5e7eb;border-bottom:1px solid #e5e7eb;margin:12px 0;">
<tr><td style="padding:8px 0;color:#6b7280;font-size:14px;width:38%;">Documento</td><td style="padding:8px 0;color:#1f2937;font-size:14px;font-weight:600;">${esc(d.documentTitle)}</td></tr>
${d.documentIdentifier ? `<tr><td style="padding:8px 0;color:#6b7280;font-size:14px;">Identificador</td><td style="padding:8px 0;color:#1f2937;font-size:14px;font-weight:600;">${esc(d.documentIdentifier)}</td></tr>` : ""}
<tr><td style="padding:8px 0;color:#6b7280;font-size:14px;">Pedido por</td><td style="padding:8px 0;color:#1f2937;font-size:14px;font-weight:600;">${esc(d.requesterName)}</td></tr>
${d.sectorName ? `<tr><td style="padding:8px 0;color:#6b7280;font-size:14px;">Sector</td><td style="padding:8px 0;color:#1f2937;font-size:14px;font-weight:600;">${esc(d.sectorName)}</td></tr>` : ""}
<tr><td style="padding:8px 0;color:#6b7280;font-size:14px;">Pedido em</td><td style="padding:8px 0;color:#1f2937;font-size:14px;font-weight:600;">${esc(when)}</td></tr>
</table>
<form method="post" action="/email-links/approval">
<input type="hidden" name="token" value="${esc(d.token)}">
<label style="${label}" for="notes">Observações (opcional; o motivo é enviado a quem pediu)</label>
<textarea id="notes" name="notes" maxlength="500" rows="3" style="width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid #d1d5db;border-radius:6px;font-size:15px;color:#1f2937;"></textarea>
<button type="submit" name="action" value="approve" style="display:inline-block;margin-top:16px;padding:12px 22px;font-size:15px;font-weight:600;color:#fff;background:#047857;border:0;border-radius:6px;cursor:pointer;">Aprovar</button>
<button type="submit" name="action" value="reject" style="display:inline-block;margin-top:16px;margin-left:8px;padding:10px 18px;font-size:14px;font-weight:600;color:#b91c1c;background:#fef2f2;border:1px solid #fca5a5;border-radius:6px;cursor:pointer;">Recusar</button>
</form>
<p style="margin:20px 0 0;color:#6b7280;font-size:12px;line-height:1.5;">O link é pessoal. Se este pedido passar para outra pessoa, este link deixa de funcionar.</p>
</div></body></html>`;
}

export const emailLinksModule = new (Elysia as any)({ prefix: "/email-links" })
  .get("/download", async ({ query, set, request }: any) => {
    const ip = getClientIp(request);
    const page = publicPage(set);
    if (!(await checkRateLimit(`email-link:${ip}`, 30, 60_000))) {
      return page(429, "Demasiados pedidos", "Aguarde um minuto e tente novamente.");
    }
    const claims = typeof query.token === "string" ? verifyDownloadToken(query.token) : null;
    if (!claims) return page(410, "Link inválido ou expirado", "Peça ao remetente para voltar a partilhar o documento, ou abra-o na aplicação DocID.");

    try {
      const result = await withTenant(claims.t, async (tx) => {
        const user = await tx.query.users.findFirst({ where: and(eq(users.id, claims.u), eq(users.tenantId, claims.t)) });
        if (!user || !user.isActive) return { error: "USER" as const };
        // O acesso é verificado de novo agora: se a partilha foi revogada, o link deixa de funcionar.
        const auth: AuthPayload = {
          userId: user.id, tenantId: claims.t, sectorId: user.sectorId,
          roles: await getFreshRoles(user.id, claims.t, tx),
        };
        const r = await downloadDocument(tx, auth, claims.d);
        if (!("error" in r)) {
          await tx.insert(auditLogs).values({
            tenantId: claims.t, userId: user.id, action: "DOWNLOAD_EMAIL_LINK", resource: "documents",
            resourceId: claims.d, ip,
          });
        }
        return r;
      });
      if ("error" in result) {
        return page(403, "Sem acesso a este documento", "O link já não é válido para a sua conta. Abra a aplicação DocID ou peça acesso ao responsável.");
      }
      const asciiName = result.fileName.replace(/[^\x20-\x7E]/g, "_").replace(/"/g, "");
      set.headers["Content-Disposition"] = `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(result.fileName)}`;
      set.headers["Content-Type"] = "application/octet-stream";
      set.headers["Cache-Control"] = "no-store";
      set.headers["Referrer-Policy"] = "no-referrer";
      return fs.readFileSync(result.filePath);
    } catch (err) {
      return page(500, "Erro", "Não foi possível obter o documento. Tente mais tarde.");
    }
  }, {
    query: t.Object({ token: t.Optional(t.String({ maxLength: 2048 })) }),
    detail: { summary: "Download por link assinado enviado por e-mail", tags: ["E-mail"] },
  })

  /**
   * Página pública para assinar ou recusar um pedido de assinatura, a partir do e-mail.
   * O token liga o pedido ao assinante; cada pedido volta a ser confirmado no servidor.
   */
  .get("/sign", async ({ query, set, request }: any) => {
    const ip = getClientIp(request);
    const send = publicPage(set);
    if (!(await checkRateLimit(`email-sign:${ip}`, 30, 60_000))) {
      return send(429, "Demasiados pedidos", "Aguarde um minuto e tente novamente.");
    }
    const claims = typeof query.token === "string" ? verifySignatureToken(query.token) : null;
    if (!claims) return send(410, "Link inválido ou expirado", "Peça a quem enviou o pedido para o voltar a enviar, ou abra a aplicação DocID.");

    const view = await withTenant(claims.t, async (tx) => {
      const user = await tx.query.users.findFirst({ where: and(eq(users.id, claims.u), eq(users.tenantId, claims.t)) });
      if (!user || !user.isActive) return { error: "USER" as const };
      const req = await tx.query.signatureRequests.findFirst({
        where: and(eq(signatureRequests.id, claims.r), eq(signatureRequests.tenantId, claims.t)),
        with: { signers: { orderBy: (s: any) => [asc(s.orderIndex)] }, document: { with: { identifier: true } } },
      });
      if (!req) return { error: "REQUEST" as const };
      const mine = req.signers.find((s: any) => s.userId === user.id);
      if (!mine) return { error: "SIGNER" as const };
      const missing = req.signers.filter((s: any) => s.orderIndex < mine.orderIndex && s.status !== "signed");
      return { user, req, mine, missing };
    });

    if ("error" in view) {
      const msg = view.error === "USER"
        ? "A conta deste link não está activa. Peça ajuda a um administrador da organização."
        : view.error === "REQUEST"
          ? "O pedido já não existe. Abra a aplicação DocID para ver os pedidos à sua espera."
          : "Este pedido não é para a sua conta. Abra a aplicação DocID, em Assinaturas.";
      return send(403, "Sem acesso a este pedido", msg);
    }
    const { req, mine, missing } = view;
    if (req.status !== "pending") return send(409, "Pedido fechado", "Este pedido já não está aberto. Pode ver o estado na aplicação DocID.");
    if (signatureExpired(req.expiresAt)) return send(409, "Pedido expirado", "O prazo deste pedido já passou. Peça a quem o criou para enviar outro.");
    if (mine.status !== "pending") return send(409, "Já respondeu", "Já assinou ou recusou este pedido. Não é necessário fazer mais nada.");
    if (missing.length > 0) {
      const names = missing.map((s: any) => s.name).join(", ");
      return send(409, "Ainda não é a sua vez", `Falta a assinatura de: ${names}. Receberá um e-mail quando for a sua vez.`);
    }

    set.headers["Content-Type"] = "text/html; charset=utf-8";
    set.headers["Cache-Control"] = "no-store";
    set.headers["Referrer-Policy"] = "no-referrer";
    set.headers["X-Robots-Tag"] = "noindex";
    const org = await withTenant(claims.t, (tx) => tx.query.organizations.findFirst({ where: eq(organizations.id, claims.t), columns: { name: true } }));
    return signFormPage({
      token: String(query.token),
      tenantName: org?.name ?? "DocID",
      requestTitle: req.title,
      documentIdentifier: req.document?.identifier?.identifier ?? "",
      expiresAt: req.expiresAt.toISOString(),
      consent: mine.consentText,
      signerName: mine.name,
    });
  }, {
    query: t.Object({ token: t.Optional(t.String({ maxLength: 2048 })) }),
    detail: { summary: "Formulário público para assinar por link de e-mail", tags: ["E-mail"] },
  })

  .post("/sign", async ({ body, set, request }: any) => {
    const ip = getClientIp(request);
    const ua = request?.headers?.get?.("user-agent") ?? null;
    const send = publicPage(set);
    if (!(await checkRateLimit(`email-sign-post:${ip}`, 20, 60_000))) {
      return send(429, "Demasiados pedidos", "Aguarde um minuto e tente novamente.");
    }
    const claims = verifySignatureToken(body.token);
    if (!claims) return send(410, "Link inválido ou expirado", "Peça a quem enviou o pedido para o voltar a enviar.");

    const result = await withTenant(claims.t, async (tx) => {
      const user = await tx.query.users.findFirst({ where: and(eq(users.id, claims.u), eq(users.tenantId, claims.t)) });
      if (!user || !user.isActive) return { error: { code: "USER_INACTIVE", message: "A conta deste link não está activa." }, httpStatus: 403 };
      const auth: AuthPayload = {
        userId: user.id, tenantId: claims.t, sectorId: user.sectorId,
        roles: await getFreshRoles(user.id, claims.t, tx),
      };
      if (body.action === "decline") {
        return declineSignature(tx, auth, claims.t, claims.r, body.reason, ip);
      }
      const consent = body.consent === "on" || body.consent === "sim" || body.consent === "true";
      return signSignature(tx, auth, claims.t, claims.r, {
        kind: "typed", signatureData: (body.name ?? "").trim(), consent,
      }, ip, ua);
    });

    if ("error" in result) {
      return send((result as any).httpStatus ?? 400, "Não foi possível concluir", (result as any).error?.message ?? "Tente novamente.");
    }
    if (body.action === "decline") {
      return send(200, "Recusa registada", "O pedido foi fechado e quem o criou foi avisado. Não é necessário fazer mais nada.");
    }
    const done = (result as any).completed === true;
    return send(200, "Assinatura registada", done
      ? "Assinou este documento e o pedido ficou concluído. Todos os participantes foram avisados; o certificado está na aplicação DocID."
      : "Assinou este documento. A pessoa seguinte foi avisada por e-mail.");
  }, {
    body: t.Object({
      token: t.String({ maxLength: 2048 }),
      action: t.Union([t.Literal("sign"), t.Literal("decline")]),
      name: t.Optional(t.String({ maxLength: 200 })),
      reason: t.Optional(t.String({ maxLength: 500 })),
      consent: t.Optional(t.String({ maxLength: 10 })),
    }),
    detail: { summary: "Assinar ou recusar por link de e-mail", tags: ["E-mail"] },
  })

  /** Página pública para aprovar ou recusar um pedido de aprovação, a partir do e-mail. */
  .get("/approval", async ({ query, set, request }: any) => {
    const ip = getClientIp(request);
    const send = publicPage(set);
    if (!(await checkRateLimit(`email-approval:${ip}`, 30, 60_000))) {
      return send(429, "Demasiados pedidos", "Aguarde um minuto e tente novamente.");
    }
    const claims = typeof query.token === "string" ? verifyApprovalToken(query.token) : null;
    if (!claims) return send(410, "Link inválido ou expirado", "Abra a aplicação DocID, em Aprovações, para decidir este pedido.");

    const view = await withTenant(claims.t, async (tx) => {
      const user = await tx.query.users.findFirst({ where: and(eq(users.id, claims.u), eq(users.tenantId, claims.t)) });
      if (!user || !user.isActive) return { error: "USER" as const };
      const approval = await tx.query.approvals.findFirst({
        where: and(eq(approvals.id, claims.a), eq(approvals.tenantId, claims.t)),
        with: { document: { with: { identifier: true } }, sector: true },
      });
      if (!approval) return { error: "APPROVAL" as const };
      if (approval.supervisorId !== user.id) return { error: "SUPERVISOR" as const };
      const requester = await tx.query.users.findFirst({ where: eq(users.id, approval.requesterId), columns: { fullName: true } });
      return { user, approval, requester };
    });

    if ("error" in view) {
      const msg = view.error === "USER"
        ? "A conta deste link não está activa. Peça ajuda a um administrador da organização."
        : view.error === "APPROVAL"
          ? "O pedido já não existe. Abra a aplicação DocID, em Aprovações."
          : "Este pedido foi encaminhado para outra pessoa decidir. Abra a aplicação DocID, em Aprovações.";
      return send(403, "Sem acesso a este pedido", msg);
    }
    const { approval, requester } = view;
    if (approval.status !== "pending") return send(409, "Pedido já decidido", "Este pedido já foi aprovado ou recusado. Pode ver o resultado na aplicação DocID.");

    const org = await withTenant(claims.t, (tx) => tx.query.organizations.findFirst({ where: eq(organizations.id, claims.t), columns: { name: true } }));
    set.headers["Content-Type"] = "text/html; charset=utf-8";
    set.headers["Cache-Control"] = "no-store";
    set.headers["Referrer-Policy"] = "no-referrer";
    set.headers["X-Robots-Tag"] = "noindex";
    return approvalFormPage({
      token: String(query.token),
      tenantName: org?.name ?? "DocID",
      kind: approval.type === "access_request" ? "Pedido de acesso" : "Partilha para outro sector",
      documentIdentifier: approval.document?.identifier?.identifier ?? "",
      documentTitle: approval.document?.label?.trim() || approval.document?.identifier?.identifier || "Documento",
      requesterName: requester?.fullName ?? "Um colega",
      sectorName: approval.sector?.name ?? null,
      requestedAt: approval.requestedAt.toISOString(),
    });
  }, {
    query: t.Object({ token: t.Optional(t.String({ maxLength: 2048 })) }),
    detail: { summary: "Formulário público para aprovar por link de e-mail", tags: ["E-mail"] },
  })

  .post("/approval", async ({ body, set, request }: any) => {
    const ip = getClientIp(request);
    const send = publicPage(set);
    if (!(await checkRateLimit(`email-approval-post:${ip}`, 20, 60_000))) {
      return send(429, "Demasiados pedidos", "Aguarde um minuto e tente novamente.");
    }
    const claims = verifyApprovalToken(body.token);
    if (!claims) return send(410, "Link inválido ou expirado", "Abra a aplicação DocID, em Aprovações, para decidir este pedido.");

    const result = await withTenant(claims.t, async (tx) => {
      const user = await tx.query.users.findFirst({ where: and(eq(users.id, claims.u), eq(users.tenantId, claims.t)) });
      if (!user || !user.isActive) return { httpStatus: 403, error: { code: "USER_INACTIVE", message: "A conta deste link não está activa." } };
      const approval = await tx.query.approvals.findFirst({ where: and(eq(approvals.id, claims.a), eq(approvals.tenantId, claims.t)) });
      if (!approval) return { httpStatus: 404, error: { code: "NOT_FOUND", message: "O pedido já não existe." } };
      if (approval.supervisorId !== user.id) return { httpStatus: 403, error: { code: "FORWARDED", message: "Este pedido foi encaminhado para outra pessoa." } };
      const auth: AuthPayload = {
        userId: user.id, tenantId: claims.t, sectorId: user.sectorId,
        roles: await getFreshRoles(user.id, claims.t, tx),
      };
      return resolveApproval(tx, auth, claims.t, claims.a, body.action === "reject" ? "rejected" : "approved", body.notes?.trim() || undefined, ip);
    });

    if ("error" in result) {
      return send(result.httpStatus ?? 400, "Não foi possível decidir", result.error.message);
    }
    const approved = body.action !== "reject";
    return send(200, approved ? "Pedido aprovado" : "Pedido recusado", approved
      ? "A partilha ou o acesso ficou activo e os interessados foram avisados por e-mail."
      : "O pedido foi recusado e quem pediu foi avisado por e-mail.");
  }, {
    body: t.Object({
      token: t.String({ maxLength: 2048 }),
      action: t.Union([t.Literal("approve"), t.Literal("reject")]),
      notes: t.Optional(t.String({ maxLength: 500 })),
    }),
    detail: { summary: "Aprovar ou recusar por link de e-mail", tags: ["E-mail"] },
  })

  /** Cancelar a subscrição com um clique (List-Unsubscribe, RFC 8058). */
  .get("/unsubscribe", async ({ query, set, request }: any) => {
    const ip = getClientIp(request);
    const send = publicPage(set);
    if (!(await checkRateLimit(`email-unsub:${ip}`, 30, 60_000))) {
      return send(429, "Demasiados pedidos", "Aguarde um minuto e tente novamente.");
    }
    const claims = typeof query.token === "string" ? verifyUnsubscribeToken(query.token) : null;
    if (!claims) return send(410, "Link inválido ou expirado", "Pode desligar os e-mails na aplicação DocID, em Configurações › Notificações.");

    const user = await withTenant(claims.t, (tx) => tx.query.users.findFirst({
      where: and(eq(users.id, claims.u), eq(users.tenantId, claims.t), eq(users.isActive, true)),
      columns: { fullName: true },
    }));
    if (!user) return send(403, "Sem acesso", "A conta deste link não está activa.");

    set.headers["Content-Type"] = "text/html; charset=utf-8";
    set.headers["Cache-Control"] = "no-store";
    set.headers["Referrer-Policy"] = "no-referrer";
    set.headers["X-Robots-Tag"] = "noindex";
    return `<!doctype html><html lang="pt"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Deixar de receber e-mails</title></head>
<body style="font-family:Segoe UI,Roboto,Arial,sans-serif;background:#f3f4f6;margin:0;padding:32px 16px;">
<div style="max-width:520px;margin:0 auto;background:#fff;border:1px solid #e5e7eb;border-radius:10px;padding:28px;">
<h1 style="font-size:20px;margin:0 0 12px;color:#1f2937;">Deixar de receber e-mails</h1>
<p style="margin:0 0 16px;color:#4b5563;font-size:14px;line-height:1.6;">Olá ${String(user.fullName).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!))}. Vai deixar de receber avisos por e-mail desta organização. Os avisos de segurança obrigatórios (password alterada e licença) continuam a chegar.</p>
<form method="post" action="/email-links/unsubscribe">
<input type="hidden" name="token" value="${String(query.token).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!))}">
<button type="submit" style="display:inline-block;padding:12px 22px;font-size:15px;font-weight:600;color:#fff;background:#1d4ed8;border:0;border-radius:6px;cursor:pointer;">Deixar de receber</button>
</form>
<p style="margin:20px 0 0;color:#6b7280;font-size:12px;">Pode voltar a ligar os avisos na aplicação DocID, em Configurações › Notificações.</p>
</div></body></html>`;
  }, {
    query: t.Object({ token: t.Optional(t.String({ maxLength: 2048 })) }),
    detail: { summary: "Página pública para cancelar a subscrição", tags: ["E-mail"] },
  })

  .post("/unsubscribe", async ({ body, query, set, request }: any) => {
    const ip = getClientIp(request);
    const send = publicPage(set);
    if (!(await checkRateLimit(`email-unsub-post:${ip}`, 30, 60_000))) {
      return send(429, "Demasiados pedidos", "Aguarde um minuto e tente novamente.");
    }
    const raw = typeof body?.token === "string" ? body.token : typeof query?.token === "string" ? query.token : "";
    const claims = raw ? verifyUnsubscribeToken(raw) : null;
    if (!claims) return send(410, "Link inválido ou expirado", "Pode desligar os e-mails na aplicação DocID, em Configurações › Notificações.");
    const done = await withTenant(claims.t, async (tx) => {
      const ok = await optOutEmail(tx, claims.t, claims.u);
      if (ok) {
        await tx.insert(auditLogs).values({
          tenantId: claims.t, userId: claims.u, action: "EMAIL_UNSUBSCRIBED", resource: "users",
          resourceId: claims.u, ip,
        });
      }
      return ok;
    });
    if (!done) return send(403, "Sem acesso", "A conta deste link não está activa.");
    return send(200, "Subscrição cancelada", "Deixou de receber avisos por e-mail desta organização. Pode voltar a ligar na aplicação DocID, em Configurações › Notificações.");
  }, {
    body: t.Optional(t.Object({
      token: t.Optional(t.String({ maxLength: 2048 })),
    })),
    detail: { summary: "Cancelar a subscrição com um clique", tags: ["E-mail"] },
  });
