import { checkPlanFeature } from "./subscription.service";
/**
 * Avisos por WhatsApp (API oficial: WhatsApp Cloud API da Meta). Tudo pronto e desligado até
 * haver credenciais: sem WHATSAPP_ENABLED=true, token e número, nada é posto na fila nem enviado.
 * Activação passo a passo em docs/WHATSAPP.md.
 *
 * - Só mensagens de modelo (templates) aprovados pela Meta: o DocID é que inicia a conversa.
 * - Só para quem deu consentimento E confirmou o número com o código (exigência da Meta).
 * - "PARAR" (ou STOP, SAIR, CANCELAR) em resposta retira o consentimento.
 * - Fila em PostgreSQL (whatsapp_messages), como a dos e-mails: jobs/whatsapp-worker.ts.
 */
import { createHash, createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, type DB } from "../db";
import { users, whatsappMessages } from "../db/schema";

/* ───────────────────────────── configuração ───────────────────────────── */

export function whatsappConfig() {
  const token = process.env.WHATSAPP_TOKEN || "";
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID || "";
  return {
    enabled: process.env.WHATSAPP_ENABLED === "true" && !!token && !!phoneNumberId,
    token,
    phoneNumberId,
    apiBase: (process.env.WHATSAPP_API_BASE || "https://graph.facebook.com").replace(/\/+$/, ""),
    apiVersion: process.env.WHATSAPP_API_VERSION || "v21.0",
    appSecret: process.env.WHATSAPP_APP_SECRET || "",
    verifyToken: process.env.WHATSAPP_VERIFY_TOKEN || "",
    /** Língua dos modelos registados na Meta. */
    language: process.env.WHATSAPP_TEMPLATE_LANGUAGE || "pt_PT",
  };
}

/* ───────────────────────────── modelos ───────────────────────────── */

export type WhatsAppEvent = "verification_code" | "document_expiring" | "approval_requested" | "license_alert";

/**
 * Modelos a registar na Meta (Gestor do WhatsApp → Modelos de mensagem), com estes nomes e
 * textos. {{n}} são os parâmetros, pela ordem de `params`. O texto aqui é a referência para o
 * registo e para os testes; quem envia o texto final é a Meta.
 */
export const TEMPLATES: Record<WhatsAppEvent, { name: string; category: "AUTHENTICATION" | "UTILITY"; body: string; params: string[] }> = {
  verification_code: {
    name: "docid_codigo", category: "AUTHENTICATION",
    body: "{{1}} é o seu código de verificação. Por segurança, não o partilhe.",
    params: ["código"],
  },
  document_expiring: {
    name: "docid_documento_a_expirar", category: "UTILITY",
    body: "Olá {{1}}, o documento {{2}} ({{3}}) {{4}}. Abra o DocID para o renovar ou actualizar a validade.",
    params: ["nome", "identificador", "tipo", "\"expira a 31/03/2027\" ou \"expirou a 31/03/2027\""],
  },
  approval_requested: {
    name: "docid_aprovacao_pendente", category: "UTILITY",
    body: "Olá {{1}}, {{2}} pede a sua aprovação para o documento {{3}}. Abra o DocID para decidir.",
    params: ["nome", "quem pede", "identificador"],
  },
  license_alert: {
    name: "docid_licenca", category: "UTILITY",
    body: "Olá {{1}}, a licença do DocID da {{2}} {{3}}. Contacte a Mil Vendas para renovar.",
    params: ["nome", "organização", "\"termina a 08/12/2026\" ou \"está em só consulta\""],
  },
};

/** Preferência de cada aviso (users.notification_preferences): whatsapp_<evento>. */
export const WHATSAPP_PREF_KEYS = ["whatsapp", "whatsapp_document_expiring", "whatsapp_approval_requested", "whatsapp_license_alert"] as const;

/* ───────────────────────────── números ───────────────────────────── */

/** "923 456 789" → "+244923456789" (Angola por omissão); "+351 912…" mantém o indicativo. */
export function normalizePhone(raw: string): string | null {
  const s = raw.trim().replace(/[\s().\-]/g, "");
  let digits: string;
  if (s.startsWith("+")) digits = s.slice(1);
  else if (s.startsWith("00")) digits = s.slice(2);
  else if (/^9\d{8}$/.test(s)) digits = `244${s}`; // telemóvel angolano sem indicativo
  else digits = s;
  if (!/^\d{8,15}$/.test(digits)) return null;
  if (digits.startsWith("244") && !/^2449\d{8}$/.test(digits)) return null; // em Angola, só telemóveis
  return `+${digits}`;
}

/** "+244923456789" → "+244 9•• ••• 789" (para mostrar sem expor o número todo). */
export function maskPhone(p: string): string {
  return p.length < 8 ? p : `${p.slice(0, 5)}•• ••• ${p.slice(-3)}`;
}

/* ───────────────────────────── envio (Graph API) ───────────────────────────── */

export class WhatsAppSendError extends Error {
  constructor(message: string, readonly permanent: boolean, readonly code?: number) { super(message); }
}

/** Erros da Meta que não passam com nova tentativa (número inválido, modelo inexistente, sem consentimento…). */
const PERMANENT_CODES = new Set([100, 131008, 131009, 131026, 131047, 131051, 132000, 132001, 132005, 132007, 132012, 132015, 132016, 133010]);

export async function sendTemplate(to: string, template: string, params: string[]): Promise<string> {
  const c = whatsappConfig();
  if (!c.enabled) throw new WhatsAppSendError("WhatsApp desligado", true);
  const isAuth = template === TEMPLATES.verification_code.name;
  const res = await fetch(`${c.apiBase}/${c.apiVersion}/${c.phoneNumberId}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${c.token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      to: to.replace(/^\+/, ""),
      type: "template",
      template: {
        name: template,
        language: { code: c.language },
        components: [
          { type: "body", parameters: params.map((text) => ({ type: "text", text: text.slice(0, 1000) })) },
          // Modelos de autenticação têm o botão "copiar código" com o mesmo código.
          ...(isAuth ? [{ type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: params[0] }] }] : []),
        ],
      },
    }),
    signal: AbortSignal.timeout(20_000),
  }).catch((err) => { throw new WhatsAppSendError(`Rede: ${err?.message ?? err}`, false); });
  const body: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    const code = Number(body?.error?.code) || undefined;
    const msg = body?.error?.message || `HTTP ${res.status}`;
    const permanent = res.status !== 429 && res.status < 500 && (code === undefined || PERMANENT_CODES.has(code) || res.status === 400);
    throw new WhatsAppSendError(`${msg}${code ? ` (${code})` : ""}`, permanent, code);
  }
  const id = body?.messages?.[0]?.id;
  if (!id) throw new WhatsAppSendError("Resposta sem identificação da mensagem", false);
  return id;
}

/* ───────────────────────────── fila ───────────────────────────── */

type Prefs = Record<string, unknown> | null;
export function wantsWhatsApp(prefs: Prefs, event: WhatsAppEvent): boolean {
  if (event === "verification_code") return true;
  if (!prefs || typeof prefs !== "object") return true;
  if (prefs.whatsapp === false) return false;
  return prefs[`whatsapp_${event}`] !== false;
}

type Listener = () => void;
const listeners: Listener[] = [];
export const onWhatsAppEnqueued = (l: Listener) => { listeners.push(l); };

/**
 * Põe avisos na fila para estas pessoas: só as que confirmaram o número, não retiraram o
 * consentimento e não desligaram este aviso. Devolve quantos ficaram na fila.
 */
export async function enqueueWhatsApp(tx: DB, e: {
  tenantId: string; userIds: Array<string | null | undefined>; event: WhatsAppEvent;
  /** Parâmetros do modelo; o primeiro "{nome}" é trocado pelo nome de cada pessoa. */
  params: string[]; dedupe: string;
}): Promise<number> {
  if (!whatsappConfig().enabled) return 0;
  const ids = [...new Set(e.userIds.filter((x): x is string => !!x))];
  if (!ids.length) return 0;
  if (await checkPlanFeature(e.tenantId, "whatsapp", tx)) return 0; // o plano não inclui o WhatsApp
  const rows = await tx.select({
    id: users.id, name: users.fullName, phone: users.whatsappPhone, verified: users.whatsappVerifiedAt,
    optOut: users.whatsappOptOutAt, active: users.isActive, prefs: users.notificationPreferences,
  }).from(users).where(and(eq(users.tenantId, e.tenantId), inArray(users.id, ids)));
  const tpl = TEMPLATES[e.event];
  let n = 0;
  for (const u of rows) {
    if (!u.active || !u.phone || !u.verified || u.optOut || !wantsWhatsApp(u.prefs as Prefs, e.event)) continue;
    const params = e.params.map((p) => (p === "{nome}" ? (u.name || "").split(" ")[0] || "colega" : p));
    const inserted = await tx.insert(whatsappMessages).values({
      tenantId: e.tenantId, userId: u.id, toPhone: u.phone, eventType: e.event, template: tpl.name, params,
      dedupeKey: `${e.dedupe}:${u.id}`,
    }).onConflictDoNothing().returning({ id: whatsappMessages.id });
    n += inserted.length;
  }
  if (n) listeners.forEach((l) => l());
  return n;
}

/* ───────────────────────────── número e código ───────────────────────────── */

export const CODE_TTL_MIN = 10;
export const CODE_MAX_ATTEMPTS = 5;
const hashCode = (userId: string, code: string) => createHash("sha256").update(`${userId}:${code}`).digest("hex");

export type PhoneError = "DISABLED" | "INVALID_PHONE" | "CONSENT_REQUIRED" | "NO_CODE" | "CODE_EXPIRED" | "CODE_INVALID" | "TOO_MANY_ATTEMPTS";

/**
 * Regista o número com consentimento e envia o código de confirmação (fila, prioridade normal).
 * Mudar de número volta a pedir confirmação.
 */
export async function startPhoneVerification(tx: DB, auth: { userId: string; tenantId: string }, rawPhone: string, consent: boolean)
  : Promise<{ ok: true; phone: string } | { error: PhoneError }> {
  if (!whatsappConfig().enabled) return { error: "DISABLED" };
  if (!consent) return { error: "CONSENT_REQUIRED" };
  const phone = normalizePhone(rawPhone);
  if (!phone) return { error: "INVALID_PHONE" };
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  await tx.update(users).set({
    whatsappPhone: phone, whatsappOptInAt: new Date(), whatsappVerifiedAt: null, whatsappOptOutAt: null,
    whatsappCodeHash: hashCode(auth.userId, code), whatsappCodeExpiresAt: new Date(Date.now() + CODE_TTL_MIN * 60_000), whatsappCodeAttempts: 0,
  }).where(and(eq(users.id, auth.userId), eq(users.tenantId, auth.tenantId)));
  await tx.insert(whatsappMessages).values({
    tenantId: auth.tenantId, userId: auth.userId, toPhone: phone, eventType: "verification_code",
    template: TEMPLATES.verification_code.name, params: [code], maxAttempts: 2,
  });
  listeners.forEach((l) => l());
  return { ok: true, phone };
}

export async function confirmPhone(tx: DB, auth: { userId: string; tenantId: string }, code: string)
  : Promise<{ ok: true } | { error: PhoneError }> {
  const [u] = await tx.select().from(users).where(and(eq(users.id, auth.userId), eq(users.tenantId, auth.tenantId)));
  if (!u?.whatsappCodeHash || !u.whatsappCodeExpiresAt) return { error: "NO_CODE" };
  if (u.whatsappCodeAttempts >= CODE_MAX_ATTEMPTS) return { error: "TOO_MANY_ATTEMPTS" };
  if (u.whatsappCodeExpiresAt.getTime() < Date.now()) return { error: "CODE_EXPIRED" };
  const ok = timingSafeEqual(Buffer.from(hashCode(auth.userId, code.trim())), Buffer.from(u.whatsappCodeHash));
  if (!ok) {
    await tx.update(users).set({ whatsappCodeAttempts: u.whatsappCodeAttempts + 1 }).where(eq(users.id, u.id));
    return { error: "CODE_INVALID" };
  }
  await tx.update(users).set({ whatsappVerifiedAt: new Date(), whatsappCodeHash: null, whatsappCodeExpiresAt: null, whatsappCodeAttempts: 0 }).where(eq(users.id, u.id));
  return { ok: true };
}

/** Desligar: apaga o número e regista a retirada do consentimento. */
export async function removePhone(tx: DB, auth: { userId: string; tenantId: string }) {
  await tx.update(users).set({
    whatsappPhone: null, whatsappVerifiedAt: null, whatsappOptOutAt: new Date(), whatsappCodeHash: null, whatsappCodeExpiresAt: null,
  }).where(and(eq(users.id, auth.userId), eq(users.tenantId, auth.tenantId)));
}

export async function phoneStatus(tx: DB, auth: { userId: string; tenantId: string }) {
  const [u] = await tx.select({ phone: users.whatsappPhone, verified: users.whatsappVerifiedAt, optOut: users.whatsappOptOutAt, prefs: users.notificationPreferences })
    .from(users).where(and(eq(users.id, auth.userId), eq(users.tenantId, auth.tenantId)));
  return {
    enabled: whatsappConfig().enabled,
    phone: u?.phone ? maskPhone(u.phone) : null,
    verified: !!u?.verified && !u?.optOut,
    pending: !!u?.phone && !u?.verified,
    optedOut: !!u?.optOut,
  };
}

/* ───────────────────────────── webhook ───────────────────────────── */

/** X-Hub-Signature-256: "sha256=" + HMAC-SHA256(corpo em bruto, app secret). */
export function verifySignature(rawBody: string, header: string | null | undefined, appSecret: string): boolean {
  if (!appSecret || !header?.startsWith("sha256=")) return false;
  const expected = createHmac("sha256", appSecret).update(rawBody, "utf8").digest("hex");
  const got = header.slice(7);
  return got.length === expected.length && timingSafeEqual(Buffer.from(got), Buffer.from(expected));
}

const STOP_WORDS = /^\s*(parar|stop|sair|cancelar|unsubscribe)\s*[.!]*\s*$/i;

/** Processa o que a Meta envia: estados das mensagens e respostas "PARAR". */
export async function handleWebhook(payload: any): Promise<{ statuses: number; optOuts: number }> {
  let statuses = 0, optOuts = 0;
  for (const entry of payload?.entry ?? []) {
    for (const change of entry?.changes ?? []) {
      const v = change?.value ?? {};
      for (const s of v.statuses ?? []) {
        if (typeof s?.id !== "string" || typeof s?.status !== "string") continue;
        const at = s.timestamp ? new Date(Number(s.timestamp) * 1000) : new Date();
        const err = s.errors?.[0] ? `${s.errors[0].title ?? ""} (${s.errors[0].code ?? "?"})` : null;
        const r = await db.execute(sql`SELECT whatsapp_status_update(${s.id}, ${s.status}, ${err}, ${at.toISOString()}::timestamptz) AS n`) as any;
        statuses += Number((r.rows ?? r)[0]?.n ?? 0);
      }
      for (const m of v.messages ?? []) {
        const text = m?.text?.body ?? m?.button?.text ?? "";
        if (typeof m?.from === "string" && STOP_WORDS.test(text)) {
          const phone = normalizePhone(`+${m.from}`);
          if (!phone) continue;
          const r = await db.execute(sql`SELECT whatsapp_opt_out(${phone}) AS n`) as any;
          optOuts += Number((r.rows ?? r)[0]?.n ?? 0);
        }
      }
    }
  }
  return { statuses, optOuts };
}
