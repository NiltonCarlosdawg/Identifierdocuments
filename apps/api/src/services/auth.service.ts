import { hashPassword, verifyPassword } from "../lib/password";
import { db } from "../db";
import { withTenant } from "../db/withTenant";
import { onPasswordChanged } from "./email/tenant-email.service";
import { users, organizations, userRoles, roles, passwordResetTokens, devices } from "../db/schema";
import { eq, and, gt, isNull, sql } from "drizzle-orm";
import { signToken, verifyRefreshableToken, getFreshRoles, sessionExpired, invalidateUserSession, signMfaToken, verifyMfaToken } from "../middleware/auth";
import { verifyMfaCode, MfaError } from "./mfa.service";
import type { AuthPayload } from "../middleware/auth";
import { upsertWebDevice, type WebDeviceInfo } from "./web-device.service";
import { enqueueResetPasswordEmail, enqueueLoginCodeEmail, enqueueEmailMfaCode } from "../jobs/queues";
import { randomBytes, createHash } from "node:crypto";

const RESET_TOKEN_TTL_MS = 15 * 60 * 1000;

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function generateResetToken(): string {
  return randomBytes(32).toString("base64url");
}

export async function login(email: string, password: string, organizationSlug?: string, webDevice?: WebDeviceInfo, ip?: string | null) {
  // Lookup por email via SECURITY DEFINER — o contexto de tenant ainda não existe.
  const emailRows = (await db.execute(sql`SELECT * FROM auth_find_user_by_email(${email})`)) as unknown as Array<{
    id: string; tenant_id: string; email: string; password_hash: string;
  }>;
  let matches = emailRows;

  if (organizationSlug) {
    const orgRows = (await db.execute(sql`SELECT * FROM auth_find_org_by_slug(${organizationSlug})`)) as unknown as Array<{ id: string }>;
    const org = orgRows[0];
    if (!org) throw new Error("Credenciais inválidas.");
    matches = matches.filter((u) => u.tenant_id === org.id);
  }

  // CORREÇÃO: users.email só é único por tenant (ver uniqueIndex composto no
  // schema), não globalmente. Sem organizationSlug, o findFirst anterior podia
  // devolver qualquer uma das contas com o mesmo email em tenants diferentes, de
  // forma não-determinística (a BD não garante ordem sem ORDER BY) — um risco real
  // de login entrar na conta errada quando duas organizações distintas têm
  // utilizadores com o mesmo email. Detectamos esse caso aqui e pedimos ao cliente
  // para especificar a organização, em vez de adivinhar.
  if (matches.length > 1) {
    throw new Error("Este email está associado a mais do que uma organização. Indique a organização para continuar.");
  }
  const rawUser = matches[0];
  if (!rawUser) throw new Error("Credenciais inválidas.");

  const user = await withTenant(rawUser.tenant_id, (tx) =>
    tx.query.users.findFirst({
      where: eq(users.id, rawUser.id),
      with: { organization: true, sector: true, userRoles: { with: { role: true } } },
    }),
  );

  if (!user || !user.isActive) {
    throw new Error("Credenciais inválidas.");
  }

  const valid = await verifyPassword(password, user.passwordHash);
  if (!valid) {
    throw new Error("Credenciais inválidas.");
  }

  // Verificação em dois passos: a palavra-passe estava certa, falta o código (/auth/login/mfa).
  if (user.totpEnabled || user.emailMfaEnabled) {
    if (user.emailMfaEnabled) {
      try { await requestEmailMfa(user.id, user.tenantId); } catch { /* não bloqueia o login */ }
    }
    return { mfaRequired: true as const, mfaToken: await signMfaToken({ userId: user.id, tenantId: user.tenantId, device: webDevice }) };
  }
  return issueSession(user, webDevice, ip);
}

/** 2.º passo do login: o código da app (ou de recuperação) e depois a sessão normal. */
export async function completeMfaLogin(mfaToken: string, code: string, ip?: string | null) {
  let pending;
  try { pending = await verifyMfaToken(mfaToken); } catch { throw new Error("O pedido expirou. Entre de novo com a palavra-passe."); }
  const user = await withTenant(pending.tenantId, (tx) =>
    tx.query.users.findFirst({
      where: eq(users.id, pending.userId),
      with: { organization: true, sector: true, userRoles: { with: { role: true } } },
    }),
  );
  if (!user || !user.isActive) throw new Error("Credenciais inválidas.");

  let used: string;
  if (user.totpEnabled) {
    try {
      used = await withTenant(pending.tenantId, (tx) => verifyMfaCode(tx, pending.userId, code));
    } catch (err) {
      if (user.emailMfaEnabled) {
        await withTenant(pending.tenantId, (tx) => verifyEmailMfa(tx, pending.userId, pending.tenantId, code));
        used = "email";
      } else {
        throw err;
      }
    }
  } else if (user.emailMfaEnabled) {
    await withTenant(pending.tenantId, (tx) => verifyEmailMfa(tx, pending.userId, pending.tenantId, code));
    used = "email";
  } else {
    throw new Error("Verificação em dois passos não está ligada.");
  }

  const session = await issueSession(user, pending.device, ip);
  return { ...session, usedRecoveryCode: used === "recovery" };
}

type LoginUser = NonNullable<Awaited<ReturnType<typeof loadLoginUser>>>;
function loadLoginUser(tenantId: string, userId: string) {
  return withTenant(tenantId, (tx) => tx.query.users.findFirst({
    where: eq(users.id, userId),
    with: { organization: true, sector: true, userRoles: { with: { role: true } } },
  }));
}

/** Sessão depois de provar quem é: regista o navegador (versão web) e assina o token. */
async function issueSession(user: LoginUser, webDevice?: WebDeviceInfo, ip?: string | null) {
  const userRolesList = user.userRoles.map((ur) => ur.role.name);
  // Versão web: o navegador conta como dispositivo e o token fica ligado a ele.
  const deviceId = webDevice
    ? await withTenant(user.tenantId, (tx) => upsertWebDevice(tx, { tenantId: user.tenantId, userId: user.id, sectorId: user.sectorId, info: webDevice, ip }))
    : undefined;
  const payload: AuthPayload = {
    userId: user.id,
    tenantId: user.tenantId,
    sectorId: user.sectorId,
    roles: userRolesList,
    authTime: Math.floor(Date.now() / 1000),
    deviceId,
  };

  const token = await signToken(payload);

  return {
    token,
    user: {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      tenantId: user.tenantId,
      sectorId: user.sectorId,
      sectorName: user.sector?.name ?? null,
      roles: userRolesList,
      organization: user.organization?.name,
    },
  };
}

export async function getMe(auth: AuthPayload) {
  const user = await withTenant(auth.tenantId, (tx) =>
    tx.query.users.findFirst({
      where: eq(users.id, auth.userId),
      with: { organization: true, sector: true },
    }),
  );
  if (!user) return null;
  const roles = await getFreshRoles(auth.userId, auth.tenantId);
  return {
    id: user.id,
    email: user.email,
    fullName: user.fullName,
    isActive: user.isActive,
    tenantId: user.tenantId,
    sectorId: user.sectorId,
    sectorName: user.sector?.name ?? null,
    organization: user.organization?.name ?? null,
    organizationSlug: user.organization?.slug ?? null,
    notificationPreferences: user.notificationPreferences,
    language: user.language ?? "pt",
    roles,
    createdAt: user.createdAt,
  };
}

export async function updateLanguage(auth: AuthPayload, language: string) {
  if (language !== "pt" && language !== "en") throw new Error("Idioma não suportado.");
  return withTenant(auth.tenantId, async (tx) => {
    const [row] = await tx.update(users).set({ language }).where(eq(users.id, auth.userId)).returning({ id: users.id, language: users.language });
    return row;
  });
}

export async function changePassword(auth: AuthPayload, currentPassword: string, newPassword: string) {
  const user = await withTenant(auth.tenantId, (tx) =>
    tx.query.users.findFirst({ where: eq(users.id, auth.userId) }),
  );
  if (!user) throw new Error("Utilizador não encontrado.");

  const valid = await verifyPassword(currentPassword, user.passwordHash);
  if (!valid) throw new Error("Password actual incorrecta.");

  const newHash = await hashPassword(newPassword);
  // Termina todas as sessões existentes (incluindo um token roubado). Esta sessão
  // continua com o token novo devolvido abaixo, porque o utilizador acabou de provar a password.
  await withTenant(auth.tenantId, async (tx) => {
    await tx.update(users).set({ passwordHash: newHash, tokensValidAfter: new Date() }).where(eq(users.id, auth.userId));
    await onPasswordChanged(tx, { tenantId: auth.tenantId, userId: auth.userId, via: "change" });
  });
  invalidateUserSession(auth.userId); // depois do commit: os tokens antigos deixam de valer já
  const freshRoles = await getFreshRoles(auth.userId, auth.tenantId);
  const token = await signToken({
    userId: auth.userId,
    tenantId: auth.tenantId,
    sectorId: user.sectorId,
    roles: freshRoles,
    authTime: Math.floor(Date.now() / 1000),
  });
  return { message: "Password alterada com sucesso.", token };
}

export async function refreshToken(token: string) {
  // Renova-se até 48 horas depois de o token ter sido emitido (trabalho offline); depois, novo login.
  const payload = await verifyRefreshableToken(token);
  // Limite absoluto: sem novo login com password, a sessão acaba ao fim de SESSION_MAX_AGE_HOURS.
  if (sessionExpired(payload.authTime)) throw new Error("Sessão expirada.");
  const user = await withTenant(payload.tenantId, (tx) =>
    tx.query.users.findFirst({
      where: eq(users.id, payload.userId),
      with: { organization: true, sector: true, userRoles: { with: { role: true } } },
    }),
  );
  if (!user || !user.isActive) throw new Error("Utilizador não encontrado ou inactivo.");
  // Tokens emitidos antes da última mudança de password já não renovam.
  const validAfterSeconds = Math.floor(user.tokensValidAfter.getTime() / 1000);
  if (typeof payload.issuedAt !== "number" || payload.issuedAt < validAfterSeconds) {
    throw new Error("Sessão terminada.");
  }
  // Sessão web: o dispositivo tem de continuar ativo (desativar termina a sessão). Lido da BD, sem cache.
  if (payload.deviceId) {
    const device = await withTenant(payload.tenantId, (tx) => tx.query.devices.findFirst({
      where: eq(devices.id, payload.deviceId!), columns: { status: true, tokensValidAfter: true },
    }));
    if (!device || device.status !== "active" || payload.issuedAt < Math.floor(device.tokensValidAfter.getTime() / 1000)) {
      throw new Error("Sessão terminada.");
    }
    await withTenant(payload.tenantId, (tx) => tx.update(devices).set({ lastSeenAt: new Date() }).where(eq(devices.id, payload.deviceId!)));
  }

  const userRolesList = user.userRoles.map((ur) => ur.role.name);
  const newToken = await signToken({
    userId: user.id,
    tenantId: user.tenantId,
    sectorId: user.sectorId,
    roles: userRolesList,
    authTime: payload.authTime,
    deviceId: payload.deviceId,
  });

  return {
    token: newToken,
    user: {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      tenantId: user.tenantId,
      sectorId: user.sectorId,
      sectorName: user.sector?.name ?? null,
      roles: userRolesList,
      organization: user.organization?.name ?? null,
    },
  };
}

export async function forgotPassword(email: string, organizationSlug?: string) {
  let user: { id: string; tenant_id: string; email: string; is_active: boolean } | undefined;

  if (organizationSlug) {
    const orgRows = (await db.execute(sql`SELECT * FROM auth_find_org_by_slug(${organizationSlug})`)) as unknown as Array<{ id: string }>;
    const org = orgRows[0];
    if (!org) return { message: "Se o email existir, irá receber um código de redefinição." };
    const emailRows = (await db.execute(sql`SELECT * FROM auth_find_user_by_email(${email})`)) as unknown as Array<{
      id: string; tenant_id: string; email: string; is_active: boolean;
    }>;
    user = emailRows.find((u) => u.tenant_id === org.id);
  } else {
    const emailRows = (await db.execute(sql`SELECT * FROM auth_find_user_by_email(${email})`)) as unknown as Array<{
      id: string; tenant_id: string; email: string; is_active: boolean;
    }>;
    if (emailRows.length > 1) {
      // Resposta uniforme — não revelar ambiguidade de forma explorável
      return { message: "Se o email existir, irá receber um código de redefinição." };
    }
    user = emailRows[0];
  }

  // Resposta uniforme: não revela se o email existe.
  if (!user || !user.is_active) return { message: "Se o email existir, irá receber um código de redefinição." };

  const token = generateResetToken();
  await withTenant(user.tenant_id, async (tx) => {
    await tx.delete(passwordResetTokens)
      .where(and(eq(passwordResetTokens.userId, user!.id), isNull(passwordResetTokens.usedAt)));
    await tx.insert(passwordResetTokens).values({
      userId: user!.id,
      tokenHash: hashToken(token),
      expiresAt: new Date(Date.now() + RESET_TOKEN_TTL_MS),
    });
  });

  await enqueueResetPasswordEmail(user.email, token);

  return { message: "Se o email existir, irá receber um código de redefinição." };
}

export async function resetPassword(token: string, newPassword: string) {
  const tokenHash = hashToken(token);
  const rows = (await db.execute(sql`SELECT * FROM auth_find_reset_token_by_hash(${tokenHash})`)) as unknown as Array<{
    id: string; user_id: string; tenant_id: string;
  }>;
  const rec = rows[0];

  if (!rec) throw new Error("Código inválido ou expirado.");

  const newHash = await hashPassword(newPassword);

  await withTenant(rec.tenant_id, async (tx) => {
    await tx.update(users).set({ passwordHash: newHash, tokensValidAfter: new Date() }).where(eq(users.id, rec.user_id));
    await onPasswordChanged(tx, { tenantId: rec.tenant_id, userId: rec.user_id, via: "reset" });
    await tx.update(passwordResetTokens)
      .set({ usedAt: new Date() })
      .where(eq(passwordResetTokens.id, rec.id));
    await tx.delete(passwordResetTokens)
      .where(and(eq(passwordResetTokens.userId, rec.user_id), isNull(passwordResetTokens.usedAt)));
  });
  invalidateUserSession(rec.user_id);

  return { message: "Password reposta com sucesso." };
}

const LOGIN_CODE_TTL_MS = 10 * 60 * 1000;
const MFA_CODE_TTL_MS = 10 * 60 * 1000;

function generateLoginCode(): string {
  // 6 dígitos, sem revelar informação sobre a conta.
  const n = Math.floor(Math.random() * 1000000);
  return String(n).padStart(6, "0");
}

function normalizeEmailInput(email: string): string {
  return String(email).trim().toLowerCase();
}

export async function requestLoginCode(email: string, organizationSlug?: string): Promise<{ message: string }> {
  const e = normalizeEmailInput(email);
  const msg = "Se o email existir, irá receber um código de entrada.";

  let user: { id: string; tenant_id: string; email: string; is_active: boolean } | undefined;

  if (organizationSlug) {
    const orgRows = (await db.execute(sql`SELECT * FROM auth_find_org_by_slug(${organizationSlug})`)) as unknown as Array<{ id: string }>;
    const org = orgRows[0];
    if (!org) return { message: msg };
    const emailRows = (await db.execute(sql`SELECT * FROM auth_find_user_by_email(${e})`)) as unknown as Array<{ id: string; tenant_id: string; email: string; is_active: boolean }>;
    user = emailRows.find((u) => u.tenant_id === org.id);
  } else {
    const emailRows = (await db.execute(sql`SELECT * FROM auth_find_user_by_email(${e})`)) as unknown as Array<{ id: string; tenant_id: string; email: string; is_active: boolean }>;
    if (emailRows.length > 1) return { message: msg };
    user = emailRows[0];
  }

  if (!user || !user.is_active) return { message: msg };

  const code = generateLoginCode();
  await withTenant(user.tenant_id, async (tx) => {
    await tx.delete(passwordResetTokens)
      .where(and(eq(passwordResetTokens.userId, user!.id), eq(passwordResetTokens.purpose, "login"), isNull(passwordResetTokens.usedAt)));
    await tx.insert(passwordResetTokens).values({
      userId: user!.id,
      tokenHash: hashToken(code),
      expiresAt: new Date(Date.now() + LOGIN_CODE_TTL_MS),
      purpose: "login",
    });
  });

  await enqueueLoginCodeEmail(user.email, code);
  return { message: msg };
}

export async function verifyLoginCode(email: string, code: string, organizationSlug?: string, webDevice?: any, ip?: string | null) {
  const e = normalizeEmailInput(email);
  const tokenHash = hashToken(String(code).trim());
  const rows = (await db.execute(sql`SELECT * FROM auth_find_reset_token_by_hash(${tokenHash})`)) as unknown as Array<{ id: string; user_id: string; tenant_id: string; purpose: string }>;
  const rec = rows[0];
  if (!rec || rec.purpose !== "login") throw new Error("Código inválido ou expirado.");

  // Garante que o código corresponde ao email indicado.
  const userRow = await withTenant(rec.tenant_id, (tx) => tx.query.users.findFirst({ where: eq(users.id, rec.user_id) }));
  if (!userRow || userRow.email.toLowerCase() !== e) throw new Error("Código inválido ou expirado.");
  if (organizationSlug) {
    const orgRows = (await db.execute(sql`SELECT * FROM auth_find_org_by_slug(${organizationSlug})`)) as unknown as Array<{ id: string }>;
    const org = orgRows[0];
    if (!org || org.id !== rec.tenant_id) throw new Error("Código inválido ou expirado.");
  }

  const fullUser = await withTenant(rec.tenant_id, (tx) => tx.query.users.findFirst({
    where: eq(users.id, rec.user_id),
    with: { organization: true, sector: true, userRoles: { with: { role: true } } },
  }));
  if (!fullUser || !fullUser.isActive) throw new Error("Credenciais inválidas.");

  await withTenant(rec.tenant_id, async (tx) => {
    await tx.update(passwordResetTokens).set({ usedAt: new Date() }).where(eq(passwordResetTokens.id, rec.id));
    await tx.delete(passwordResetTokens).where(and(eq(passwordResetTokens.userId, rec.user_id), eq(passwordResetTokens.purpose, "login"), isNull(passwordResetTokens.usedAt)));
  });

  return issueSession(fullUser as any, webDevice, ip);
}

export async function requestEmailMfa(userId: string, tenantId: string): Promise<void> {
  const user = await withTenant(tenantId, (tx) => tx.query.users.findFirst({ where: eq(users.id, userId) }));
  if (!user) throw new Error("Utilizador não encontrado.");
  const code = generateLoginCode();
  await withTenant(tenantId, async (tx) => {
    await tx.delete(passwordResetTokens)
      .where(and(eq(passwordResetTokens.userId, userId), eq(passwordResetTokens.purpose, "mfa"), isNull(passwordResetTokens.usedAt)));
    await tx.insert(passwordResetTokens).values({
      userId,
      tokenHash: hashToken(code),
      expiresAt: new Date(Date.now() + MFA_CODE_TTL_MS),
      purpose: "mfa",
    });
  });
  await enqueueEmailMfaCode(user.email, code);
}

export async function verifyEmailMfa(tx: any, userId: string, tenantId: string, code: string): Promise<"email"> {
  const tokenHash = hashToken(String(code).trim());
  const rows = (await db.execute(sql`SELECT * FROM auth_find_reset_token_by_hash(${tokenHash})`)) as unknown as Array<{ id: string; user_id: string; tenant_id: string; purpose: string }>;
  const rec = rows[0];
  if (!rec || rec.user_id !== userId || rec.tenant_id !== tenantId || rec.purpose !== "mfa") {
    throw new MfaError("INVALID_CODE", "Código errado ou expirado.", 422);
  }
  await tx.update(passwordResetTokens).set({ usedAt: new Date() }).where(eq(passwordResetTokens.id, rec.id));
  await tx.delete(passwordResetTokens).where(and(eq(passwordResetTokens.userId, userId), eq(passwordResetTokens.purpose, "mfa"), isNull(passwordResetTokens.usedAt)));
  return "email";
}

export async function enableEmailMfa(userId: string, tenantId: string, code: string): Promise<void> {
  await withTenant(tenantId, async (tx) => {
    await verifyEmailMfa(tx, userId, tenantId, code);
    await tx.update(users).set({ emailMfaEnabled: true }).where(eq(users.id, userId));
  });
}

export async function disableEmailMfa(userId: string, tenantId: string, password: string): Promise<void> {
  const user = await withTenant(tenantId, (tx) => tx.query.users.findFirst({ where: eq(users.id, userId) }));
  if (!user) throw new Error("Utilizador não encontrado.");
  const valid = await verifyPassword(password, user.passwordHash);
  if (!valid) throw new Error("Password actual incorrecta.");
  await withTenant(tenantId, (tx) => tx.update(users).set({ emailMfaEnabled: false }).where(eq(users.id, userId)));
}
