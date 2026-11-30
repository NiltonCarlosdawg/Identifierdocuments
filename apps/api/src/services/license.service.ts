import { and, eq, sql } from "drizzle-orm";
import type { DB } from "../db";
import { withTenant } from "../db/withTenant";
import { db } from "../db";
import { auditLogs, organizations, users } from "../db/schema";
import { normalizeLicenseNumber } from "../lib/license-check";
import { onLicenseSuspended } from "./email/tenant-email.service";

/**
 * Licença de uma organização: a única fonte de verdade são os campos `license_*` de
 * `organizations` (número, validade, limite de utilizadores, estado). A base de dados
 * protege-os: só mudam com `app.license_admin = 'on'` (trigger LIC02) e o limite de
 * utilizadores é imposto por trigger (LIC01). O plano (preço, quotas) vem de `plan_id`.
 *
 * Regras (configuráveis por variáveis de ambiente, ver docs/LICENCAS.md):
 *   - organizações novas: teste de LICENSE_TRIAL_DAYS (14) dias e LICENSE_TRIAL_MAX_USERS (5)
 *     utilizadores activos;
 *   - até LICENSE_GRACE_DAYS (7) dias depois do fim tudo funciona, com aviso;
 *   - depois disso, ou com a licença suspensa, a organização fica em "só consulta": entra, vê
 *     e descarrega, mas não cria nada novo (licenseGuard).
 *
 * A tabela `licenses` e os campos `subscription_*` são de uma versão anterior e já não são
 * lidos nem escritos (migração 0033).
 */
export type LicenseState = "active" | "grace" | "expired" | "suspended";

export interface LicenseInfo {
  licenseNumber: string;
  plan: string;
  /** Plano gratuito com prazo = período de teste. */
  isTrial: boolean;
  state: LicenseState;
  /** false = só consulta. */
  canWrite: boolean;
  validUntil: string | null;
  graceUntil: string | null;
  /** Dias até ao fim da licença (negativo se já passou). null = sem prazo. */
  daysLeft: number | null;
  maxUsers: number | null;
  activeUsers: number;
}

const DAY = 24 * 3600 * 1000;

function envInt(name: string, fallback: number): number {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v >= 0 ? Math.floor(v) : fallback;
}

export const licenseConfig = {
  trialDays: () => envInt("LICENSE_TRIAL_DAYS", 14),
  trialMaxUsers: () => envInt("LICENSE_TRIAL_MAX_USERS", 5),
  graceDays: () => envInt("LICENSE_GRACE_DAYS", 7),
};

/** Valores para uma organização nova (período de teste). */
export function trialLicenseValues(now = new Date()) {
  const maxUsers = licenseConfig.trialMaxUsers();
  return {
    licenseValidUntil: new Date(now.getTime() + licenseConfig.trialDays() * DAY),
    licenseMaxUsers: maxUsers > 0 ? maxUsers : null,
    licenseStatus: "active" as const,
  };
}

/** Regra pura: calcula o estado a partir dos campos da licença. */
export function computeLicenseState(
  l: { licenseValidUntil: Date | null; licenseStatus: string },
  now = new Date(),
  graceDays = licenseConfig.graceDays(),
): { state: LicenseState; canWrite: boolean; graceUntil: Date | null; daysLeft: number | null } {
  const validUntil = l.licenseValidUntil;
  const graceUntil = validUntil ? new Date(validUntil.getTime() + graceDays * DAY) : null;
  const daysLeft = validUntil ? Math.ceil((validUntil.getTime() - now.getTime()) / DAY) : null;
  if (l.licenseStatus === "suspended") return { state: "suspended", canWrite: false, graceUntil, daysLeft };
  if (!validUntil || now <= validUntil) return { state: "active", canWrite: true, graceUntil, daysLeft };
  if (graceUntil && now <= graceUntil) return { state: "grace", canWrite: true, graceUntil, daysLeft };
  return { state: "expired", canWrite: false, graceUntil, daysLeft };
}

/** Nomes de estado do formato antigo (painel da provedora, GET /tenants/me/license). */
export type LegacyLicenseState = "trial" | "active" | "grace" | "read_only" | "suspended";

export function legacyLicenseState(info: Pick<LicenseInfo, "state" | "isTrial">): LegacyLicenseState {
  if (info.state === "suspended") return "suspended";
  if (info.state === "expired") return "read_only";
  if (info.state === "grace") return "grace";
  return info.isTrial ? "trial" : "active";
}

/* ───────── Cache curta por tenant (evita uma consulta à BD em cada pedido de escrita) ───────── */

/** LICENSE_CACHE_MS=0 desliga a cache (testes que alteram a BD noutro processo). */
const cacheMs = () => envInt("LICENSE_CACHE_MS", 30_000);
const cache = new Map<string, { at: number; info: LicenseInfo }>();

export function invalidateLicenseCache(tenantId?: string) {
  if (tenantId) cache.delete(tenantId); else cache.clear();
}

export async function getTenantLicense(tenantId: string, opts: { fresh?: boolean; executor?: DB } = {}): Promise<LicenseInfo | null> {
  const hit = cache.get(tenantId);
  if (!opts.fresh && !opts.executor && hit && Date.now() - hit.at < cacheMs()) return hit.info;

  const read = async (tx: DB) => {
    const org = await tx.query.organizations.findFirst({
      where: eq(organizations.id, tenantId),
      columns: { licenseNumber: true, planId: true, licenseValidUntil: true, licenseMaxUsers: true, licenseStatus: true },
      with: { plan: true },
    });
    if (!org) return null;
    const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(users)
      .where(and(eq(users.tenantId, tenantId), eq(users.isActive, true)));
    return { org, activeUsers: n };
  };
  const row = opts.executor ? await read(opts.executor) : await withTenant(tenantId, read);
  if (!row) return null;

  const s = computeLicenseState(row.org);
  const info: LicenseInfo = {
    licenseNumber: row.org.licenseNumber ?? "",
    plan: row.org.plan?.name ?? "",
    isTrial: Boolean(row.org.plan?.isFree && row.org.licenseValidUntil),
    state: s.state,
    canWrite: s.canWrite,
    validUntil: row.org.licenseValidUntil?.toISOString() ?? null,
    graceUntil: s.graceUntil?.toISOString() ?? null,
    daysLeft: s.daysLeft,
    maxUsers: row.org.licenseMaxUsers,
    activeUsers: row.activeUsers,
  };
  if (!opts.executor) cache.set(tenantId, { at: Date.now(), info });
  return info;
}

/**
 * Organização dona de um número de licença. Aceita o número actual (organizations) e, para
 * quem o tenha guardado, o número antigo da tabela licenses (funções SECURITY DEFINER).
 */
export async function findOrgByLicense(raw: string): Promise<string | null> {
  const n = normalizeLicenseNumber(raw);
  if (n) {
    const [row] = (await db.execute(sql`SELECT platform_find_org_by_license(${n}) AS org_id`)) as unknown as Array<{ org_id: string | null }>;
    if (row?.org_id) return row.org_id;
  }
  const [legacy] = (await db.execute(sql`SELECT platform_find_org_by_legacy_license(${raw}) AS org_id`)) as unknown as Array<{ org_id: string | null }>;
  return legacy?.org_id ?? null;
}

/* ───────────── Alterar a licença (plataforma, painel da provedora, pedidos aprovados) ───────────── */

export interface LicenseChanges {
  planId?: string;
  /** null = sem limite. */
  maxUsers?: number | null;
  /** null = sem prazo. */
  validUntil?: Date | null;
  /** Prolonga a partir do fim actual, ou de hoje se a licença já tiver terminado. */
  extendDays?: number;
  status?: "active" | "suspended";
}

export class LicenseUpdateError extends Error {}

/**
 * Único caminho para alterar uma licença. Deve correr dentro do tenant (withTenant).
 * Grava os campos, regista LICENSE_UPDATED na auditoria (antes e depois), avisa os
 * administradores na passagem para suspensa e limpa a cache do licenseGuard.
 */
export async function updateLicense(
  tx: DB,
  tenantId: string,
  changes: LicenseChanges,
  audit: { by: Record<string, unknown>; ip?: string | null },
  now = new Date(),
) {
  if (changes.validUntil !== undefined && changes.extendDays !== undefined) {
    throw new LicenseUpdateError("Use validUntil OU extendDays, não os dois.");
  }
  const current = await tx.query.organizations.findFirst({ where: eq(organizations.id, tenantId) });
  if (!current) throw new LicenseUpdateError("Organização não encontrada.");

  const set: Partial<typeof organizations.$inferInsert> = {};
  if (changes.planId !== undefined) set.planId = changes.planId;
  if (changes.maxUsers !== undefined) set.licenseMaxUsers = changes.maxUsers;
  if (changes.status !== undefined) set.licenseStatus = changes.status;
  if (changes.validUntil !== undefined) set.licenseValidUntil = changes.validUntil;
  if (changes.extendDays !== undefined) {
    const base = current.licenseValidUntil && current.licenseValidUntil > now ? current.licenseValidUntil : now;
    set.licenseValidUntil = new Date(base.getTime() + changes.extendDays * DAY);
  }
  if (Object.keys(set).length === 0) throw new LicenseUpdateError("Nada para alterar.");
  set.licenseUpdatedAt = now;

  await tx.execute(sql`SELECT set_config('app.license_admin', 'on', true)`);
  const [after] = await tx.update(organizations).set(set).where(eq(organizations.id, tenantId)).returning();

  // Só na passagem para suspensa (gravar outra vez "suspended" não repete o aviso).
  if (changes.status === "suspended" && current.licenseStatus !== "suspended") {
    await onLicenseSuspended(tx, { tenantId });
  }

  const snapshot = (o: typeof current) => ({
    planId: o.planId, validUntil: o.licenseValidUntil, maxUsers: o.licenseMaxUsers, status: o.licenseStatus,
  });
  await tx.insert(auditLogs).values({
    tenantId, userId: null, action: "LICENSE_UPDATED", resource: "organizations", resourceId: tenantId,
    ip: audit.ip ?? null,
    metadata: JSON.stringify({ ...audit.by, before: snapshot(current), after: snapshot(after) }),
  });
  invalidateLicenseCache(tenantId);
  return { before: current, after };
}

/* ───────────── Que pedidos continuam permitidos em "só consulta" ───────────── */

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Escritas permitidas mesmo com a licença expirada/suspensa:
 *  - conta do próprio utilizador (login, refresh, password, preferências);
 *  - marcar notificações como lidas;
 *  - registo de dispositivos;
 *  - terminar as sessões de um utilizador (segurança);
 *  - sincronizar identificadores fiscais JÁ emitidos offline e devolver números não usados
 *    (recusá-los deixava faturas emitidas por registar e buracos na numeração legal);
 *  - endpoints da plataforma (autenticação própria).
 */
const READ_ONLY_ALLOWED: RegExp[] = [
  /^\/auth\//,
  /^\/notifications\/[^/]+\/read$/,
  /^\/devices(?:\/[^/]+)*$/,
  /^\/users\/[^/]+\/revoke-sessions$/, // cortar um computador perdido não pode esperar pela renovação
  /^\/identifiers\/[^/]+\/revoke$/, // revogar um documento (ex.: fraude) também não
  /^\/identifiers\/(register-offline|register-offline-loose|release|force-release)$/,
  /^\/me\/whatsapp(?:\/verify)?$/, // ligar/desligar os avisos (e retirar o consentimento) não espera pela renovação
  /^\/assistant\/ask$/, // é uma leitura (POST só para levar a pergunta no corpo)
  /^\/platform\//,
];

export function isBlockedWhenReadOnly(method: string, path: string): boolean {
  if (!WRITE_METHODS.has(method.toUpperCase())) return false;
  const p = path.replace(/\/+$/, "") || "/";
  return !READ_ONLY_ALLOWED.some((re) => re.test(p));
}

export function readOnlyMessage(info: Pick<LicenseInfo, "licenseNumber" | "state">): string {
  const motivo = info.state === "suspended" ? "está suspensa" : "expirou";
  const contacto = process.env.LICENSE_SUPPORT_CONTACT || "o suporte DocID";
  return `A licença ${info.licenseNumber} ${motivo}. A organização está em modo só consulta: pode ver e descarregar documentos, mas não criar, carregar ou partilhar. Contacte ${contacto} para renovar.`;
}
