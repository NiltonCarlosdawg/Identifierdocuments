import { eq } from "drizzle-orm";
import type { DB } from "../db";
import { auditLogs, users } from "../db/schema";
import { decryptSecret, encryptSecret, isSecretBoxConfigured } from "../lib/secret-box";
import { generateRecoveryCodes, generateTotpSecret, otpauthUrl, recoveryHash, verifyTotp } from "../lib/totp";
import { verifyPassword } from "../lib/password";

/**
 * Verificação em dois passos (TOTP), opcional por pessoa. O segredo fica cifrado com o id da
 * pessoa como contexto (um segredo copiado para outra pessoa não se decifra); os códigos de
 * recuperação só como hash, e cada um serve uma vez.
 */
export class MfaError extends Error {
  constructor(public code: string, message: string, public status = 400) { super(message); }
}

const ctx = (userId: string) => `totp:${userId}`;

type UserRow = typeof users.$inferSelect;
async function loadUser(tx: DB, userId: string): Promise<UserRow> {
  const [u] = await tx.select().from(users).where(eq(users.id, userId));
  if (!u) throw new MfaError("NOT_FOUND", "Utilizador não encontrado.", 404);
  return u;
}

/** 1.º passo da ativação: segredo novo (ainda desligado) e o endereço para o QR. */
export async function startMfaSetup(tx: DB, userId: string) {
  if (!isSecretBoxConfigured()) throw new MfaError("NOT_CONFIGURED", "A verificação em dois passos não está disponível neste servidor.", 503);
  const u = await loadUser(tx, userId);
  if (u.totpEnabled) throw new MfaError("ALREADY_ENABLED", "A verificação em dois passos já está ligada.", 409);
  const secret = generateTotpSecret();
  await tx.update(users).set({ totpSecret: encryptSecret(secret, ctx(userId)), totpLastStep: null }).where(eq(users.id, userId));
  return { secret, otpauthUrl: otpauthUrl(secret, u.email) };
}

/** 2.º passo: o código da app confirma que o telemóvel ficou configurado. Devolve os códigos de recuperação (só agora). */
export async function enableMfa(tx: DB, userId: string, tenantId: string, code: string, ip: string | null) {
  const u = await loadUser(tx, userId);
  if (u.totpEnabled) throw new MfaError("ALREADY_ENABLED", "A verificação em dois passos já está ligada.", 409);
  if (!u.totpSecret) throw new MfaError("NO_SETUP", "Comece a ativação primeiro.");
  const step = verifyTotp(decryptSecret(u.totpSecret, ctx(userId)), code);
  if (step === null) throw new MfaError("INVALID_CODE", "Código errado. Confirme a hora do telemóvel e use o código que aparece agora.");
  const codes = generateRecoveryCodes();
  await tx.update(users).set({
    totpEnabled: true, totpEnabledAt: new Date(), totpLastStep: step, totpRecoveryHashes: JSON.stringify(codes.map(recoveryHash)),
  }).where(eq(users.id, userId));
  await tx.insert(auditLogs).values({ tenantId, userId, action: "MFA_ENABLED", resource: "users", resourceId: userId, ip });
  return { recoveryCodes: codes };
}

/**
 * Verifica o código no login: TOTP (cada código só uma vez) ou um código de recuperação (que
 * fica gasto). Devolve "totp" | "recovery", ou lança INVALID_CODE.
 */
export async function verifyMfaCode(tx: DB, userId: string, code: string, now = Date.now()): Promise<"totp" | "recovery"> {
  const u = await loadUser(tx, userId);
  if (!u.totpEnabled || !u.totpSecret) throw new MfaError("NOT_ENABLED", "A verificação em dois passos não está ligada.");
  const clean = code.trim();
  if (/^\d{6}$/.test(clean.replace(/\s/g, ""))) {
    const step = verifyTotp(decryptSecret(u.totpSecret, ctx(userId)), clean, now, u.totpLastStep ?? null);
    if (step === null) throw new MfaError("INVALID_CODE", "Código errado ou já usado.", 422);
    await tx.update(users).set({ totpLastStep: step }).where(eq(users.id, userId));
    return "totp";
  }
  const hashes: string[] = u.totpRecoveryHashes ? JSON.parse(u.totpRecoveryHashes) : [];
  const h = recoveryHash(clean);
  if (!hashes.includes(h)) throw new MfaError("INVALID_CODE", "Código errado ou já usado.", 422);
  await tx.update(users).set({ totpRecoveryHashes: JSON.stringify(hashes.filter((x) => x !== h)) }).where(eq(users.id, userId));
  return "recovery";
}

/** Desligar: com a palavra-passe e um código (TOTP ou recuperação). */
export async function disableMfa(tx: DB, userId: string, tenantId: string, password: string, code: string, ip: string | null) {
  const u = await loadUser(tx, userId);
  if (!u.totpEnabled) throw new MfaError("NOT_ENABLED", "A verificação em dois passos não está ligada.");
  if (!(await verifyPassword(password, u.passwordHash))) throw new MfaError("INVALID_PASSWORD", "Palavra-passe errada.", 422);
  await verifyMfaCode(tx, userId, code);
  await clearMfa(tx, userId);
  await tx.insert(auditLogs).values({ tenantId, userId, action: "MFA_DISABLED", resource: "users", resourceId: userId, ip });
}

/** O administrador desliga a verificação de alguém que perdeu o telemóvel e os códigos. */
export async function resetMfaByAdmin(tx: DB, adminId: string, tenantId: string, targetUserId: string, ip: string | null) {
  const u = await loadUser(tx, targetUserId);
  if (u.tenantId !== tenantId) throw new MfaError("NOT_FOUND", "Utilizador não encontrado.", 404);
  await clearMfa(tx, targetUserId);
  await tx.insert(auditLogs).values({ tenantId, userId: adminId, action: "MFA_RESET", resource: "users", resourceId: targetUserId, ip });
}

async function clearMfa(tx: DB, userId: string) {
  await tx.update(users).set({ totpSecret: null, totpEnabled: false, totpEnabledAt: null, totpLastStep: null, totpRecoveryHashes: null }).where(eq(users.id, userId));
}

/** Estado para o Perfil. */
export async function mfaStatus(tx: DB, userId: string) {
  const u = await loadUser(tx, userId);
  const left = u.totpRecoveryHashes ? (JSON.parse(u.totpRecoveryHashes) as string[]).length : 0;
  return { enabled: u.totpEnabled, enabledAt: u.totpEnabledAt, recoveryCodesLeft: u.totpEnabled ? left : 0, available: isSecretBoxConfigured(), emailEnabled: u.emailMfaEnabled };
}
