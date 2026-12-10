import Elysia from "elysia";
import { Type as t } from "@sinclair/typebox";
import { login, getMe, changePassword, updateLanguage, refreshToken, forgotPassword, resetPassword, completeMfaLogin, requestLoginCode, verifyLoginCode, requestEmailMfa, enableEmailMfa, disableEmailMfa } from "../services/auth.service";
import { disableMfa, enableMfa, MfaError, mfaStatus, startMfaSetup } from "../services/mfa.service";
import { createHash } from "node:crypto";
import { WEB_CLIENT_ID_PATTERN } from "../services/web-device.service";
import { invalidateUserSession, requireAuth, revokeUserSessions } from "../middleware/auth";
import { checkRateLimit } from "../middleware/rateLimit";
import { users } from "../db/schema";
import { eq, sql } from "drizzle-orm";
import { withTenant } from "../db/withTenant";
import { safeError } from "../lib/errors";
import { getClientIp } from "../lib/ip";

/** Preferências de notificação que o utilizador pode ligar/desligar (desktop › Configurações › Notificações). */
export const NOTIFICATION_PREFERENCE_KEYS = [
  // Avisos na aplicação
  "approval_pending", "approval_resolved", "document_shared", "sync_complete", "sync_failed",
  "queue_enqueued", "write_enqueued", "watcher_detected",
  // E-mails (ver services/email/tenant-email.service.ts › wantsEmail)
  "email", "email_document_shared", "email_document_approved", "email_approval_requested",
  "email_access_requested", "email_document_rejected", "email_role_granted",
  "email_device_registered", "email_identifier_cancelled", "email_document_expiring",
  "email_signature_requested", "email_signature_completed", "email_signature_declined", "email_daily_digest",
  "email_delivery_alert",
  "email_document_commented",
  "email_mfa",
  // WhatsApp (0043): services/whatsapp.service.ts → wantsWhatsApp
  "whatsapp", "whatsapp_document_expiring", "whatsapp_approval_requested", "whatsapp_license_alert",
] as const;

export const authModule = new (Elysia as any)({ prefix: "/auth" })

  .post("/login", async (ctx: any) => {
    const { body, request, set } = ctx;
    const ip = getClientIp(request);
    const email = String(body.email).trim().toLowerCase();
    // Dois limites: por IP+email (uso normal) e por email em qualquer IP (ataque distribuído).
    const perIpOk = await checkRateLimit(`login:${ip}:${email}`);
    const perEmailOk = await checkRateLimit(`login-email:${email}`, 20, 15 * 60_000);
    if (!perIpOk || !perEmailOk) {
      set.status = 429;
      return { error: { code: "RATE_LIMITED", message: "Muitas tentativas. Tente novamente em 1 minuto." } };
    }
    try {
      const device = body.device && WEB_CLIENT_ID_PATTERN.test(body.device.clientId) ? body.device : undefined;
      if (body.device && !device) {
        set.status = 422;
        return { error: { code: "INVALID_DEVICE", message: "Identificação do navegador inválida." } };
      }
      const result = await login(body.email, body.password, body.organizationSlug, device, ip);
      return { data: result };
    } catch (err: any) {
      set.status = 401;
      return { error: { code: "INVALID_CREDENTIALS", message: err.message } };
    }
  }, {
    body: t.Object({
      email: t.String({ format: "email" }),
      password: t.String({ minLength: 6 }),
      organizationSlug: t.Optional(t.String()),
      // Versão web: o navegador conta como dispositivo (services/web-device.service.ts).
      device: t.Optional(t.Object({ clientId: t.String({ maxLength: 64 }), name: t.String({ maxLength: 80 }) })),
    }),
    detail: { summary: "Login", tags: ["Autenticação"] },
  })

  // 2.º passo do login (verificação em dois passos): o código da app ou um de recuperação.
  .post("/login/mfa", async (ctx: any) => {
    const { body, request, set } = ctx;
    const ip = getClientIp(request);
    const tokenKey = createHash("sha256").update(body.mfaToken).digest("hex").slice(0, 32);
    if (!(await checkRateLimit(`login-mfa:${tokenKey}`, 5, 5 * 60_000)) || !(await checkRateLimit(`login-mfa-ip:${ip}`, 20, 60_000))) {
      set.status = 429;
      return { error: { code: "RATE_LIMITED", message: "Demasiadas tentativas. Entre de novo com a palavra-passe daqui a uns minutos." } };
    }
    try {
      return { data: await completeMfaLogin(body.mfaToken, body.code, ip) };
    } catch (err: any) {
      set.status = err instanceof MfaError ? err.status : 401;
      return { error: { code: err instanceof MfaError ? err.code : "INVALID_CREDENTIALS", message: err.message } };
    }
  }, {
    body: t.Object({ mfaToken: t.String({ maxLength: 2000 }), code: t.String({ minLength: 6, maxLength: 20 }) }),
    detail: { summary: "Login: código da verificação em dois passos", tags: ["Autenticação"] },
  })

  // Código por e-mail para entrar (passwordless): pede o código.
  .post("/login/email-code", async (ctx: any) => {
    const { body, request, set } = ctx;
    const ip = getClientIp(request);
    const email = String(body.email).trim().toLowerCase();
    const rateOk = await checkRateLimit(`login-email-code:${ip}:${email}`, 5, 15 * 60_000);
    if (!rateOk) { set.status = 429; return { error: { code: "RATE_LIMITED", message: "Muitas tentativas. Tente novamente mais tarde." } }; }
    try {
      const result = await requestLoginCode(body.email, body.organizationSlug);
      return { data: result };
    } catch (err: any) {
      set.status = 400;
      return { error: { code: "INVALID_REQUEST", message: err.message } };
    }
  }, {
    body: t.Object({ email: t.String({ format: "email" }), organizationSlug: t.Optional(t.String()) }),
    detail: { summary: "Pedir código de entrada por e-mail", tags: ["Autenticação"] },
  })

  // Código por e-mail para entrar: verifica o código e devolve a sessão.
  .post("/login/email-code/verify", async (ctx: any) => {
    const { body, request, set } = ctx;
    const ip = getClientIp(request);
    const tokenKey = createHash("sha256").update(String(body.code)).digest("hex").slice(0, 32);
    if (!(await checkRateLimit(`login-email-code-verify:${tokenKey}`, 5, 5 * 60_000)) || !(await checkRateLimit(`login-email-code-verify-ip:${ip}`, 20, 60_000))) {
      set.status = 429; return { error: { code: "RATE_LIMITED", message: "Demasiadas tentativas." } };
    }
    try {
      const device = body.device && WEB_CLIENT_ID_PATTERN.test(body.device.clientId) ? body.device : undefined;
      const result = await verifyLoginCode(body.email, body.code, body.organizationSlug, device, ip);
      return { data: result };
    } catch (err: any) {
      set.status = 400;
      return { error: { code: "INVALID_CODE", message: err.message } };
    }
  }, {
    body: t.Object({
      email: t.String({ format: "email" }),
      code: t.String({ minLength: 6, maxLength: 10 }),
      organizationSlug: t.Optional(t.String()),
      device: t.Optional(t.Object({ clientId: t.String({ maxLength: 64 }), name: t.String({ maxLength: 80 }) })),
    }),
    detail: { summary: "Verificar código de entrada por e-mail", tags: ["Autenticação"] },
  })

  .post("/refresh", async (ctx: any) => {
    const { body, request, set } = ctx;
    const ip = getClientIp(request);
    const rateLimitKey = `refresh:${ip}`;
    if (!(await checkRateLimit(rateLimitKey, 10, 60000))) {
      set.status = 429;
      return { error: { code: "RATE_LIMITED", message: "Muitas tentativas. Tente novamente em 1 minuto." } };
    }
    try {
      const result = await refreshToken(body.token);
      return { data: result };
    } catch (err: any) {
      set.status = 401;
      return { error: { code: "TOKEN_EXPIRED", message: "Sessão expirada. Faça login novamente." } };
    }
  }, {
    body: t.Object({ token: t.String() }),
    detail: { summary: "Renovar token", tags: ["Autenticação"] },
  })

  .post("/forgot-password", async (ctx: any) => {
    const { body, request, set } = ctx;
    const ip = getClientIp(request);
    const rateLimitKey = `forgot-password:${ip}:${body.email}`;
    if (!(await checkRateLimit(rateLimitKey, 5, 15 * 60_000))) {
      set.status = 429;
      return { error: { code: "RATE_LIMITED", message: "Muitas tentativas. Tente novamente mais tarde." } };
    }
    try {
      const result = await forgotPassword(body.email, body.organizationSlug);
      return { data: result };
    } catch (err: any) {
      set.status = 500;
      return { error: { code: "INTERNAL_ERROR", message: "Ocorreu um erro ao processar o pedido." } };
    }
  }, {
    body: t.Object({
      email: t.String({ format: "email" }),
      organizationSlug: t.Optional(t.String()),
    }),
    detail: { summary: "Pedir código de redefinição de password", tags: ["Autenticação"] },
  })

  .post("/reset-password", async (ctx: any) => {
    const { body, set } = ctx;
    try {
      const result = await resetPassword(body.token, body.newPassword);
      return { data: result };
    } catch (err: any) {
      set.status = 400;
      return { error: { code: "INVALID_TOKEN", message: err.message } };
    }
  }, {
    body: t.Object({ token: t.String(), newPassword: t.String({ minLength: 6 }) }),
    detail: { summary: "Repor password com código", tags: ["Autenticação"] },
  })

  .use(requireAuth())
  // "Sair de todos os dispositivos": também esta sessão termina (o cliente volta ao login).
  // Verificação em dois passos da própria pessoa (Perfil).
  .get("/mfa", ({ auth }: any) => withTenant(auth.tenantId, async (tx) => ({ data: await mfaStatus(tx, auth.userId) })),
    { detail: { summary: "Estado da verificação em dois passos", tags: ["Autenticação"] } })
  .post("/mfa/setup", async ({ auth, set }: any) => {
    try { return { data: await withTenant(auth.tenantId, (tx) => startMfaSetup(tx, auth.userId)) }; }
    catch (err: any) { set.status = err instanceof MfaError ? err.status : 400; return { error: { code: err.code ?? "MFA_ERROR", message: err.message } }; }
  }, { detail: { summary: "Começar a ativar a verificação em dois passos", tags: ["Autenticação"] } })
  .post("/mfa/enable", async ({ auth, body, set, request }: any) => {
    try { return { data: await withTenant(auth.tenantId, (tx) => enableMfa(tx, auth.userId, auth.tenantId, body.code, getClientIp(request))) }; }
    catch (err: any) { set.status = err instanceof MfaError ? err.status : 400; return { error: { code: err.code ?? "MFA_ERROR", message: err.message } }; }
  }, { body: t.Object({ code: t.String({ minLength: 6, maxLength: 10 }) }), detail: { summary: "Ligar a verificação em dois passos", tags: ["Autenticação"] } })
  .post("/mfa/disable", async ({ auth, body, set, request }: any) => {
    if (!(await checkRateLimit(`mfa-disable:${auth.userId}`, 5, 15 * 60_000))) {
      set.status = 429; return { error: { code: "RATE_LIMITED", message: "Demasiadas tentativas. Tente mais tarde." } };
    }
    try { await withTenant(auth.tenantId, (tx) => disableMfa(tx, auth.userId, auth.tenantId, body.password, body.code, getClientIp(request))); return { data: { enabled: false } }; }
    catch (err: any) { set.status = err instanceof MfaError ? err.status : 400; return { error: { code: err.code ?? "MFA_ERROR", message: err.message } }; }
  }, { body: t.Object({ password: t.String({ minLength: 1 }), code: t.String({ minLength: 6, maxLength: 20 }) }), detail: { summary: "Desligar a verificação em dois passos", tags: ["Autenticação"] } })

  // MFA por e-mail: pede o código de verificação.
  .post("/mfa/email/enable", async ({ auth, set }: any) => {
    try {
      await requestEmailMfa(auth.userId, auth.tenantId);
      return { data: { sent: true } };
    } catch (err: any) { set.status = 400; return { error: { code: "MFA_ERROR", message: err.message } }; }
  }, { detail: { summary: "Pedir código para ligar a verificação por e-mail", tags: ["Autenticação"] } })

  .post("/mfa/email/verify", async ({ auth, body, set }: any) => {
    try {
      await enableEmailMfa(auth.userId, auth.tenantId, body.code);
      return { data: { enabled: true } };
    } catch (err: any) { set.status = err instanceof MfaError ? err.status : 400; return { error: { code: err.code ?? "MFA_ERROR", message: err.message } }; }
  }, { body: t.Object({ code: t.String({ minLength: 6, maxLength: 10 }) }), detail: { summary: "Ligar a verificação em dois passos por e-mail", tags: ["Autenticação"] } })

  .post("/mfa/email/disable", async ({ auth, body, set }: any) => {
    if (!(await checkRateLimit(`mfa-email-disable:${auth.userId}`, 5, 15 * 60_000))) {
      set.status = 429; return { error: { code: "RATE_LIMITED", message: "Demasiadas tentativas." } };
    }
    try {
      await disableEmailMfa(auth.userId, auth.tenantId, body.password);
      return { data: { enabled: false } };
    } catch (err: any) { set.status = 400; return { error: { code: "MFA_ERROR", message: err.message } }; }
  }, { body: t.Object({ password: t.String({ minLength: 1 }) }), detail: { summary: "Desligar a verificação por e-mail", tags: ["Autenticação"] } })

  .post("/logout-all", async (ctx: any) => {
    const auth = ctx.auth!;
    try {
      await withTenant(auth.tenantId, (tx) => revokeUserSessions(tx, auth.userId));
    } finally {
      invalidateUserSession(auth.userId);
    }
    return { data: { revoked: true } };
  }, { detail: { summary: "Terminar todas as sessões do próprio utilizador", tags: ["Auth"] } })

  .get("/me", (ctx: any) => getMe(ctx.auth!), {
    detail: { summary: "Perfil do utilizador", tags: ["Autenticação"] },
  })

  .use(requireAuth())
  .patch("/me", async (ctx: any) => {
    const { auth, body, set, tenantId } = ctx;
    return withTenant(tenantId, async (tx) => {
      try {
        const [updated] = await tx.update(users)
          .set({ fullName: body.fullName })
          .where(eq(users.id, auth!.userId))
          .returning({ id: users.id, fullName: users.fullName, email: users.email });
        return { data: updated };
      } catch (err: any) {
        set.status = 400;
        return { error: { code: "UPDATE_ERROR", message: err.message } };
      }
    });
  }, {
    body: t.Object({ fullName: t.String() }),
    detail: { summary: "Actualizar perfil", tags: ["Autenticação"] },
  })

  .use(requireAuth())
  .patch("/me/password", async (ctx: any) => {
    const { auth, body, set } = ctx;
    try {
      return await changePassword(auth!, body.currentPassword, body.newPassword);
    } catch (err: any) {
      set.status = 400;
      return { error: { code: "PASSWORD_ERROR", message: err.message } };
    }
  }, {
    body: t.Object({ currentPassword: t.String(), newPassword: t.String({ minLength: 6 }) }),
    detail: { summary: "Alterar password", tags: ["Autenticação"] },
  })

  .use(requireAuth())
  .patch("/me/notifications-preferences", async (ctx: any) => {
    const { auth, body, tenantId, set } = ctx;
    return withTenant(tenantId, async (tx) => {
      try {
        const [updated] = await tx.execute(sql`
          UPDATE ${users} SET notification_preferences = COALESCE(notification_preferences, '{}'::jsonb) || ${JSON.stringify(body)}::jsonb
          WHERE id = ${auth!.userId}
          RETURNING id, notification_preferences
        `);
        return { data: updated };
      } catch (err: any) {
        set.status = 400;
        return { error: { code: "UPDATE_ERROR", message: safeError(err) } };
      }
    });
  }, {
    // Só chaves conhecidas (as outras eram descartadas em silêncio e a escolha perdia-se).
    body: t.Object(Object.fromEntries(NOTIFICATION_PREFERENCE_KEYS.map((k) => [k, t.Optional(t.Boolean())]))),
    detail: { summary: "Actualizar preferências de notificação", tags: ["Autenticação"] },
  })

  .use(requireAuth())
  .patch("/me/language", async (ctx: any) => {
    const { auth, body, set } = ctx;
    try { return { data: await updateLanguage(auth!, body.language) }; }
    catch (err: any) { set.status = 400; return { error: { code: "LANGUAGE_ERROR", message: safeError(err) } }; }
  }, {
    body: t.Object({ language: t.String({ minLength: 2, maxLength: 5 }) }),
    detail: { summary: "Actualizar idioma dos e-mails", tags: ["Autenticação"] },
  });
