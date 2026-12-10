import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Links de download assinados para os e-mails.
 *
 * O token liga um documento a um destinatário (utilizador) e a um tenant, com prazo.
 * Não dá acesso por si só: no download, o servidor volta a confirmar que o utilizador
 * está activo e continua a ter acesso ao documento (partilha revogada = link morto).
 */
export interface DownloadLinkClaims {
  t: string; // tenant_id
  d: string; // document_id
  u: string; // user_id do destinatário
  e: number; // expiração (segundos Unix)
}

function secret(): Buffer {
  const s = process.env.EMAIL_LINK_SECRET || process.env.JWT_SECRET;
  if (!s) throw new Error("EMAIL_LINK_SECRET (ou JWT_SECRET) é obrigatório para assinar links.");
  // Etiqueta de domínio: um token de link nunca serve como JWT nem vice-versa.
  return createHmac("sha256", s).update("docid:email-download-link:v1").digest();
}

function sign(body: string, key = secret()): string {
  return createHmac("sha256", key).update(body).digest("base64url");
}

export function linkTtlSeconds(): number {
  const hours = Number(process.env.EMAIL_LINK_TTL_HOURS);
  return (Number.isFinite(hours) && hours > 0 ? hours : 72) * 3600;
}

export function createDownloadToken(c: Omit<DownloadLinkClaims, "e">, nowSeconds = Math.floor(Date.now() / 1000)): string {
  const claims: DownloadLinkClaims = { ...c, e: nowSeconds + linkTtlSeconds() };
  const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return `${body}.${sign(body)}`;
}

export function verifyDownloadToken(token: string, nowSeconds = Math.floor(Date.now() / 1000)): DownloadLinkClaims | null {
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  const expected = Buffer.from(sign(body));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const c = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as DownloadLinkClaims;
    if (typeof c.t !== "string" || typeof c.d !== "string" || typeof c.u !== "string" || typeof c.e !== "number") return null;
    if (c.e < nowSeconds) return null;
    return c;
  } catch {
    return null;
  }
}

/* ───────────── Links de assinatura: ligam um pedido a um assinante ───────────── */

/**
 * O token de assinatura não dá poderes por si só: no formulário público o servidor confirma
 * que o utilizador está activo, que é assinante deste pedido e que o pedido continua aberto.
 */
export interface SignatureLinkClaims {
  t: string; // tenant_id
  r: string; // signature_request_id
  u: string; // user_id do assinante
  e: number; // expiração (segundos Unix)
}

function signatureSecret(): Buffer {
  const s = process.env.EMAIL_LINK_SECRET || process.env.JWT_SECRET;
  if (!s) throw new Error("EMAIL_LINK_SECRET (ou JWT_SECRET) é obrigatório para assinar links.");
  return createHmac("sha256", s).update("docid:email-signature-link:v1").digest();
}

export function createSignatureToken(c: Omit<SignatureLinkClaims, "e">, nowSeconds = Math.floor(Date.now() / 1000)): string {
  const claims: SignatureLinkClaims = { ...c, e: nowSeconds + linkTtlSeconds() };
  const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return `${body}.${sign(body, signatureSecret())}`;
}

export function verifySignatureToken(token: string, nowSeconds = Math.floor(Date.now() / 1000)): SignatureLinkClaims | null {
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  const expected = Buffer.from(sign(body, signatureSecret()));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const c = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as SignatureLinkClaims;
    if (typeof c.t !== "string" || typeof c.r !== "string" || typeof c.u !== "string" || typeof c.e !== "number") return null;
    if (c.e < nowSeconds) return null;
    return c;
  } catch {
    return null;
  }
}

/* ───────────── Links de aprovação: ligam um pedido de aprovação a quem decide ───────────── */

export interface ApprovalLinkClaims {
  t: string; // tenant_id
  a: string; // approval_id
  u: string; // user_id de quem decide (supervisor actual)
  e: number; // expiração (segundos Unix)
}

function approvalSecret(): Buffer {
  const s = process.env.EMAIL_LINK_SECRET || process.env.JWT_SECRET;
  if (!s) throw new Error("EMAIL_LINK_SECRET (ou JWT_SECRET) é obrigatório para assinar links.");
  return createHmac("sha256", s).update("docid:email-approval-link:v1").digest();
}

export function createApprovalToken(c: Omit<ApprovalLinkClaims, "e">, nowSeconds = Math.floor(Date.now() / 1000)): string {
  const claims: ApprovalLinkClaims = { ...c, e: nowSeconds + linkTtlSeconds() };
  const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return `${body}.${sign(body, approvalSecret())}`;
}

export function verifyApprovalToken(token: string, nowSeconds = Math.floor(Date.now() / 1000)): ApprovalLinkClaims | null {
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  const expected = Buffer.from(sign(body, approvalSecret()));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const c = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as ApprovalLinkClaims;
    if (typeof c.t !== "string" || typeof c.a !== "string" || typeof c.u !== "string" || typeof c.e !== "number") return null;
    if (c.e < nowSeconds) return null;
    return c;
  } catch {
    return null;
  }
}

/* ───────────── Link para deixar de receber e-mails (List-Unsubscribe) ───────────── */

export interface UnsubscribeLinkClaims {
  t: string; // tenant_id
  u: string; // user_id
  e: number; // expiração (segundos Unix)
}

function unsubscribeSecret(): Buffer {
  const s = process.env.EMAIL_LINK_SECRET || process.env.JWT_SECRET;
  if (!s) throw new Error("EMAIL_LINK_SECRET (ou JWT_SECRET) é obrigatório para assinar links.");
  return createHmac("sha256", s).update("docid:email-unsubscribe-link:v1").digest();
}

export function unsubscribeTtlSeconds(): number {
  // Os clientes de e-mail guardam o link por muito tempo: 90 dias por defeito.
  const days = Number(process.env.EMAIL_UNSUBSCRIBE_TTL_DAYS);
  return (Number.isFinite(days) && days > 0 ? days : 90) * 86_400;
}

export function createUnsubscribeToken(c: Omit<UnsubscribeLinkClaims, "e">, nowSeconds = Math.floor(Date.now() / 1000)): string {
  const claims: UnsubscribeLinkClaims = { ...c, e: nowSeconds + unsubscribeTtlSeconds() };
  const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return `${body}.${sign(body, unsubscribeSecret())}`;
}

export function verifyUnsubscribeToken(token: string, nowSeconds = Math.floor(Date.now() / 1000)): UnsubscribeLinkClaims | null {
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  const expected = Buffer.from(sign(body, unsubscribeSecret()));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const c = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as UnsubscribeLinkClaims;
    if (typeof c.t !== "string" || typeof c.u !== "string" || typeof c.e !== "number") return null;
    if (c.e < nowSeconds) return null;
    return c;
  } catch {
    return null;
  }
}

/** URL pública da API usada nos links dos e-mails. */
export function publicApiUrl(): string {
  return (process.env.PUBLIC_API_URL || "https://didall.milvendas.ao").replace(/\/+$/, "");
}

export function buildDownloadUrl(c: Omit<DownloadLinkClaims, "e">): string {
  return `${publicApiUrl()}/email-links/download?token=${encodeURIComponent(createDownloadToken(c))}`;
}

export function buildSignatureUrl(c: Omit<SignatureLinkClaims, "e">): string {
  return `${publicApiUrl()}/email-links/sign?token=${encodeURIComponent(createSignatureToken(c))}`;
}

export function buildApprovalUrl(c: Omit<ApprovalLinkClaims, "e">): string {
  return `${publicApiUrl()}/email-links/approval?token=${encodeURIComponent(createApprovalToken(c))}`;
}

export function buildUnsubscribeUrl(c: Omit<UnsubscribeLinkClaims, "e">): string {
  return `${publicApiUrl()}/email-links/unsubscribe?token=${encodeURIComponent(createUnsubscribeToken(c))}`;
}

/** Cabeçalhos RFC 8058 (um clique) para o cliente de e-mail mostrar "Cancelar subscrição". */
export function unsubscribeHeaders(tenantId: string, userId: string): Record<string, string> {
  const url = buildUnsubscribeUrl({ t: tenantId, u: userId });
  return { "List-Unsubscribe": `<${url}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" };
}
