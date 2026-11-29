/**
 * QR de autenticidade (Plano 2027, Fase 1; desenho técnico "DocID — QR de autenticidade").
 *
 *   texto do QR = "DID1:" + base45( zlib( COSE_Sign1( CBOR(campos) ) ) )
 *
 * O desenho é o do certificado digital da UE: assinatura ES256 com uma chave da plataforma,
 * verificável sem rede com as chaves públicas de GET /public/keys. O QR leva só o identificador,
 * a organização, o tipo e as datas: nunca o conteúdo, o ficheiro nem utilizadores.
 */
import { createHash, createPrivateKey, createPublicKey, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync, inflateSync } from "node:zlib";
import { and, isNull, ne } from "drizzle-orm";
import { db, type DB } from "../db";
import { signingKeys } from "../db/schema";
import { decodeBase45, encodeBase45 } from "../lib/base45";
import { decodeCbor, encodeCbor, type CborValue } from "../lib/cbor";
import { parseSign1, signSign1, verifySign1 } from "../lib/cose";

export const QR_PREFIX = "DID1:";
/** O QR comprimido tem ~200 bytes; descomprimido, muito menos de 4 KB. Mais do que isto é abuso. */
const MAX_INFLATED = 4096;
const MAX_TEXT = 1200;
const DAY = 86_400_000;

/* ───────────────────────────── Campos ───────────────────────────── */

export interface QrClaims {
  identifier: string;
  /** UUID da organização; no QR vão só os 8 primeiros bytes. */
  orgId: string;
  orgName: string;
  category: string;
  /** Data de emissão do documento, AAAA-MM-DD. */
  issueDate: string;
  /** Momento em que este QR foi emitido (distingue reemissões do mesmo identificador). */
  issuedAt: Date;
  /** Só nas categorias em que a organização o ligou (decisão 3 do desenho). */
  title?: string;
}

export interface DecodedClaims extends Omit<QrClaims, "orgId"> {
  /** Hex dos 8 bytes do UUID da organização que vão no QR. */
  orgShortId: string;
}

const C = { identifier: 1, org: 2, orgName: 3, category: 4, issueDate: 5, issuedAt: 6, title: 7 } as const;

export const orgShortId = (uuid: string) => uuid.replace(/-/g, "").slice(0, 16).toLowerCase();

function toCbor(c: QrClaims): Uint8Array {
  const days = Date.parse(`${c.issueDate}T00:00:00Z`) / DAY;
  if (!Number.isInteger(days)) throw new Error("QR: issueDate inválida (use AAAA-MM-DD)");
  const m = new Map<CborValue, CborValue>([
    [C.identifier, c.identifier],
    [C.org, Uint8Array.from(Buffer.from(orgShortId(c.orgId), "hex"))],
    [C.orgName, c.orgName],
    [C.category, c.category],
    [C.issueDate, days],
    [C.issuedAt, Math.floor(c.issuedAt.getTime() / 1000)],
  ]);
  if (c.title) m.set(C.title, c.title);
  return encodeCbor(m);
}

function fromCbor(bytes: Uint8Array): DecodedClaims {
  const m = decodeCbor(bytes);
  if (!(m instanceof Map)) throw new Error("campos não são um mapa");
  const str = (k: number) => { const v = m.get(k); if (typeof v !== "string" || !v || v.length > 300) throw new Error(`campo ${k} inválido`); return v; };
  const int = (k: number) => { const v = m.get(k); if (typeof v !== "number" || !Number.isSafeInteger(v)) throw new Error(`campo ${k} inválido`); return v; };
  const org = m.get(C.org);
  if (!(org instanceof Uint8Array) || org.length !== 8) throw new Error("campo 2 inválido");
  const title = m.get(C.title);
  return {
    identifier: str(C.identifier),
    orgShortId: Buffer.from(org).toString("hex"),
    orgName: str(C.orgName),
    category: str(C.category),
    issueDate: new Date(int(C.issueDate) * DAY).toISOString().slice(0, 10),
    issuedAt: new Date(int(C.issuedAt) * 1000),
    ...(typeof title === "string" && title ? { title } : {}),
  };
}

/* ───────────────────────────── Chaves ───────────────────────────── */

export interface SigningKey { kid: string; kidBytes: Uint8Array; privateKey: KeyObject; publicKey: KeyObject }

/** kid = base64url dos 8 primeiros bytes do SHA-256 da chave pública (SPKI), como no certificado da UE. */
export function kidOf(publicKey: KeyObject): Uint8Array {
  return createHash("sha256").update(publicKey.export({ type: "spki", format: "der" })).digest().subarray(0, 8);
}
const b64url = (b: Uint8Array) => Buffer.from(b).toString("base64url");

export function signingKeyFromPem(pem: string, passphrase?: string): SigningKey {
  const privateKey = createPrivateKey({ key: pem, format: "pem", ...(passphrase ? { passphrase } : {}) });
  if (privateKey.asymmetricKeyType !== "ec" || privateKey.asymmetricKeyDetails?.namedCurve !== "prime256v1") {
    throw new Error("A chave do QR tem de ser ECDSA P-256");
  }
  // A partir da JWK privada (os tipos recentes do Node já não aceitam o KeyObject privado aqui).
  const publicKey = createPublicKey({ key: privateKey.export({ format: "jwk" }), format: "jwk" });
  const kidBytes = kidOf(publicKey);
  return { kid: b64url(kidBytes), kidBytes, privateKey, publicKey };
}

let cached: SigningKey | null | undefined;

/** Chave actual (QR_SIGNING_KEY_FILE, encriptada com QR_SIGNING_KEY_PASSPHRASE). null = QR desligado. */
export function currentSigningKey(): SigningKey | null {
  if (cached !== undefined) return cached;
  const file = process.env.QR_SIGNING_KEY_FILE || join(process.cwd(), "keys", "qr-signing.pem");
  try {
    cached = signingKeyFromPem(readFileSync(file, "utf8"), process.env.QR_SIGNING_KEY_PASSPHRASE);
  } catch (err: any) {
    if (err?.code !== "ENOENT") throw err; // ficheiro ilegível ou palavra-passe errada: falhar alto
    cached = null;
  }
  return cached;
}
export function resetSigningKeyCache() { cached = undefined; }

/**
 * Publica a chave actual em signing_keys (arranque da API) e reforma as outras: deixam de
 * assinar mas continuam na lista, para os QR já impressos.
 */
export async function registerSigningKey(key: SigningKey, executor: DB = db) {
  await executor.transaction(async (tx) => {
    await tx.insert(signingKeys).values({ kid: key.kid, publicJwk: key.publicKey.export({ format: "jwk" }) as any })
      .onConflictDoNothing();
    await tx.update(signingKeys).set({ retiredAt: new Date() })
      .where(and(ne(signingKeys.kid, key.kid), isNull(signingKeys.retiredAt)));
  });
}

export interface TrustedKey { kid: string; publicKey: KeyObject; notBefore: Date; retiredAt: Date | null; compromisedAt: Date | null }

export async function loadTrustList(executor: DB = db): Promise<Map<string, TrustedKey>> {
  const rows = await executor.select().from(signingKeys);
  return new Map(rows.map((r) => [r.kid, {
    kid: r.kid, publicKey: createPublicKey({ key: r.publicJwk as any, format: "jwk" }),
    notBefore: r.notBefore, retiredAt: r.retiredAt, compromisedAt: r.compromisedAt,
  }]));
}

/** GET /public/keys: o que os verificadores (página, PWA, desktop) guardam para verificar sem rede. */
export async function publicKeyList(executor: DB = db) {
  const rows = await executor.select().from(signingKeys).orderBy(signingKeys.notBefore);
  return rows.map((r) => ({
    kid: r.kid, alg: r.alg, jwk: r.publicJwk, notBefore: r.notBefore.toISOString(),
    retiredAt: r.retiredAt?.toISOString() ?? null, compromisedAt: r.compromisedAt?.toISOString() ?? null,
  }));
}

/* ───────────────────────────── Emitir e verificar ───────────────────────────── */

export interface IssuedQr {
  /** Texto do QR ("DID1:…"). */
  payload: string;
  /** Endereço que o QR leva: a câmara de qualquer telemóvel abre a página de verificação. */
  url: string;
  kid: string;
  /** SHA-256 do COSE assinado: o registo que distingue os QR verdadeiros se a chave for comprometida. */
  sigSha256: string;
}

export const verifyBaseUrl = () => (process.env.QR_VERIFY_BASE_URL || "https://docid.milvendas.ao/v").replace(/\/+$/, "");

/**
 * Endereço que o QR leva. O base45 tem espaço e "%", que um endereço não aguenta em bruto: o
 * navegador troca o espaço por "%20" e deixa o "%", e a página deixava de saber qual era qual.
 * Codificados aqui ("%" → "%25", espaço → "%20"), a página recupera o texto exacto com
 * decodeURIComponent. O resto do alfabeto base45 é válido num fragmento.
 */
export const qrUrl = (payload: string) => `${verifyBaseUrl()}#${payload.replace(/%/g, "%25").replace(/ /g, "%20")}`;

export function issueQr(claims: QrClaims, key: SigningKey): IssuedQr {
  const cose = signSign1(toCbor(claims), key.kidBytes, key.privateKey);
  const payload = QR_PREFIX + encodeBase45(deflateSync(cose, { level: 9 }));
  // Depois do "#": o navegador não envia os dados ao servidor nem ficam nos registos de acesso.
  return { payload, url: qrUrl(payload), kid: key.kid, sigSha256: createHash("sha256").update(cose).digest("hex") };
}

export type QrCheck =
  | { ok: true; claims: DecodedClaims; kid: string; sigSha256: string; key: "active" | "retired" | "compromised" }
  | { ok: false; reason: "format" | "unknown_key" | "bad_signature" | "bad_claims" };

/** Verifica um QR (o texto "DID1:…" ou o endereço inteiro). Nunca lança: devolve o motivo. */
export function checkQr(input: string, trust: Map<string, TrustedKey>): QrCheck {
  let text = input.trim();
  // O endereço inteiro (com o QR codificado depois do #) ou só o texto do QR.
  const hash = text.indexOf("#");
  if (hash >= 0) {
    try { text = decodeURIComponent(text.slice(hash + 1)); } catch { return { ok: false, reason: "format" }; }
  }
  const i = text.indexOf(QR_PREFIX);
  if (i < 0 || text.length > MAX_TEXT) return { ok: false, reason: "format" };
  let cose: Buffer;
  try {
    cose = inflateSync(decodeBase45(text.slice(i + QR_PREFIX.length)), { maxOutputLength: MAX_INFLATED });
  } catch {
    return { ok: false, reason: "format" };
  }
  let parts;
  try { parts = parseSign1(cose); } catch { return { ok: false, reason: "format" }; }
  const key = parts.kid ? trust.get(b64url(parts.kid)) : undefined;
  if (!key) return { ok: false, reason: "unknown_key" };
  if (!verifySign1(parts, key.publicKey)) return { ok: false, reason: "bad_signature" };
  let claims: DecodedClaims;
  try { claims = fromCbor(parts.payload); } catch { return { ok: false, reason: "bad_claims" }; }
  return {
    ok: true, claims, kid: key.kid, sigSha256: createHash("sha256").update(cose).digest("hex"),
    key: key.compromisedAt ? "compromised" : key.retiredAt ? "retired" : "active",
  };
}

