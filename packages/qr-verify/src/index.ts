/**
 * Verificação do QR de autenticidade do DocID SEM REDE, no navegador ou no desktop (WebCrypto).
 * O mesmo formato que a API emite (apps/api/src/services/qr.service.ts):
 *
 *   texto do QR = "DID1:" + base45( zlib( COSE_Sign1( CBOR(campos) ) ) )
 *
 * Com as chaves públicas (GET /public/keys) e a lista de revogados (GET /public/revocations)
 * guardadas, confirma a assinatura e se o documento foi revogado até à data dessa lista. O estado
 * actual (substituído, sem documento, versão) só a API o sabe: com rede, pergunte-lhe também.
 * Sem dependências.
 */

export const QR_PREFIX = "DID1:";
export const MAX_INFLATED = 4096;
const MAX_TEXT = 1200;
const DAY = 86_400_000;

/* ───────────────────────────── base45 (RFC 9285) ───────────────────────────── */

const B45 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:";
export function decodeBase45(text: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < text.length; i += 3) {
    const v = [...text.slice(i, i + 3)].map((ch) => {
      const x = B45.indexOf(ch);
      if (x < 0) throw new Error("base45: carácter inválido");
      return x;
    });
    if (v.length === 3) {
      const n = v[0] + v[1] * 45 + v[2] * 2025;
      if (n > 0xffff) throw new Error("base45: fora do intervalo");
      out.push(n >> 8, n & 0xff);
    } else if (v.length === 2) {
      const n = v[0] + v[1] * 45;
      if (n > 0xff) throw new Error("base45: fora do intervalo");
      out.push(n);
    } else throw new Error("base45: comprimento inválido");
  }
  return Uint8Array.from(out);
}

/* ───────────────────────────── CBOR (só o necessário) ───────────────────────────── */

type Cbor = number | string | boolean | null | undefined | Uint8Array | Cbor[] | Map<Cbor, Cbor> | { tag: number; value: Cbor };

function decodeCbor(bytes: Uint8Array): Cbor {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 0;
  const need = (n: number) => { if (pos + n > bytes.length) throw new Error("cbor: truncado"); };
  const arg = (info: number): number => {
    if (info < 24) return info;
    if (info === 24) { need(1); return bytes[pos++]; }
    if (info === 25) { need(2); const v = view.getUint16(pos); pos += 2; return v; }
    if (info === 26) { need(4); const v = view.getUint32(pos); pos += 4; return v; }
    if (info === 27) { need(8); const v = Number(view.getBigUint64(pos)); pos += 8; return v; }
    throw new Error("cbor: não suportado");
  };
  const item = (): Cbor => {
    need(1);
    const ib = bytes[pos++], major = ib >> 5, info = ib & 0x1f;
    if (major === 7) {
      if (info === 20) return false;
      if (info === 21) return true;
      if (info === 22) return null;
      throw new Error("cbor: simples não suportado");
    }
    const n = arg(info);
    if (major === 0) return n;
    if (major === 1) return -1 - n;
    if (major === 2 || major === 3) {
      need(n); const data = bytes.slice(pos, pos + n); pos += n;
      return major === 2 ? data : new TextDecoder("utf-8", { fatal: true }).decode(data);
    }
    if (major === 4) return Array.from({ length: n }, () => item());
    if (major === 5) { const m = new Map<Cbor, Cbor>(); for (let i = 0; i < n; i++) { const k = item(); m.set(k, item()); } return m; }
    if (major === 6) return { tag: n, value: item() };
    throw new Error("cbor: tipo desconhecido");
  };
  const v = item();
  if (pos !== bytes.length) throw new Error("cbor: bytes a mais");
  return v;
}

/** Codifica o Sig_structure ["Signature1", protected, h'', payload] (só texto, bytes e listas). */
function encodeSigStructure(protectedBytes: Uint8Array, payload: Uint8Array): Uint8Array {
  const out: number[] = [];
  const head = (major: number, n: number) => {
    if (n < 24) out.push((major << 5) | n);
    else if (n < 0x100) out.push((major << 5) | 24, n);
    else if (n < 0x10000) out.push((major << 5) | 25, n >> 8, n & 0xff);
    else out.push((major << 5) | 26, (n >>> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff);
  };
  const bstr = (b: Uint8Array) => { head(2, b.length); out.push(...b); };
  head(4, 4);
  const ctx = new TextEncoder().encode("Signature1");
  head(3, ctx.length); out.push(...ctx);
  bstr(protectedBytes); bstr(new Uint8Array(0)); bstr(payload);
  return Uint8Array.from(out);
}

/* ───────────────────────────── utilitários ───────────────────────────── */

/** Descomprime zlib com o DecompressionStream do navegador, parando nos 4 KB (contra bombas). */
export async function browserInflate(data: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") throw new Error("DecompressionStream indisponível: passe opts.inflate");
  const reader = new Blob([new Uint8Array(data)]).stream().pipeThrough(new DecompressionStream("deflate")).getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_INFLATED) { await reader.cancel(); throw new Error("descomprimido demasiado grande"); }
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

const b64url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const hex = (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
export const sha256Hex = async (text: string) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));

/** Extrai o texto "DID1:…" do endereço inteiro (com o QR codificado depois do #) ou do texto. */
export function extractQrText(input: string): string | null {
  let text = input.trim();
  const hash = text.indexOf("#");
  if (hash >= 0) {
    try { text = decodeURIComponent(text.slice(hash + 1)); } catch { return null; }
  }
  const i = text.indexOf(QR_PREFIX);
  return i < 0 || text.length > MAX_TEXT ? null : text.slice(i);
}

/* ───────────────────────────── verificação ───────────────────────────── */

/** Dias a partir dos quais a lista de revogados guardada já não serve sem aviso (semana 5). */
export const REVOCATIONS_MAX_AGE_DAYS = 7;

/**
 * A lista de revogados guardada é antiga? Sem rede, um documento revogado depois dessa data
 * continua a parecer válido: o verificador tem de o dizer.
 */
export function revocationsStale(asOf: string | null | undefined, now = new Date(), maxDays = REVOCATIONS_MAX_AGE_DAYS): boolean {
  if (!asOf) return true;
  const t = Date.parse(asOf);
  return !Number.isFinite(t) || now.getTime() - t > maxDays * DAY;
}

export interface PublicKeyEntry {
  kid: string;
  jwk: JsonWebKey;
  retiredAt?: string | null;
  compromisedAt?: string | null;
}

export interface OfflineClaims {
  identifier: string;
  orgShortId: string;
  orgName: string;
  category: string;
  issueDate: string;
  issuedAt: string;
  title?: string;
}

export type OfflineResult =
  /** Assinatura válida e não consta da lista de revogados (até `revocationsAsOf`). */
  | { status: "valid"; claims: OfflineClaims; kid: string; revocationsAsOf: string | null }
  | { status: "revoked"; claims: OfflineClaims; kid: string; revocationsAsOf: string | null }
  /** A chave que assinou foi comprometida: sem rede não dá para confirmar. */
  | { status: "compromised_key"; claims: OfflineClaims; kid: string }
  /** Chave que este aparelho ainda não conhece: é preciso rede para actualizar as chaves. */
  | { status: "unknown_key" }
  | { status: "invalid" };

export async function verifyOffline(
  input: string,
  store: { keys: PublicKeyEntry[]; revoked?: string[]; revocationsAsOf?: string | null },
  /** Fora do navegador (testes), outra descompressão zlib com o mesmo limite de 4 KB. */
  opts: { inflate?: (data: Uint8Array) => Promise<Uint8Array> } = {},
): Promise<OfflineResult> {
  const text = extractQrText(input);
  if (!text) return { status: "invalid" };
  try {
    const cose = await (opts.inflate ?? browserInflate)(decodeBase45(text.slice(QR_PREFIX.length)));
    let v = decodeCbor(cose);
    if (v && typeof v === "object" && "tag" in v && !(v instanceof Map) && !(v instanceof Uint8Array) && !Array.isArray(v)) {
      if (v.tag !== 18) return { status: "invalid" };
      v = v.value;
    }
    if (!Array.isArray(v) || v.length !== 4) return { status: "invalid" };
    const [p, , payload, signature] = v;
    if (!(p instanceof Uint8Array) || !(payload instanceof Uint8Array) || !(signature instanceof Uint8Array)) return { status: "invalid" };
    const prot = decodeCbor(p);
    if (!(prot instanceof Map) || prot.get(1) !== -7 || signature.length !== 64) return { status: "invalid" };
    const kidBytes = prot.get(4);
    if (!(kidBytes instanceof Uint8Array)) return { status: "invalid" };
    const kid = b64url(kidBytes);
    const entry = store.keys.find((k) => k.kid === kid);
    if (!entry) return { status: "unknown_key" };

    const key = await crypto.subtle.importKey("jwk", entry.jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    const ok = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, new Uint8Array(signature), new Uint8Array(encodeSigStructure(p, payload)));
    if (!ok) return { status: "invalid" };

    const m = decodeCbor(payload);
    if (!(m instanceof Map)) return { status: "invalid" };
    const str = (k: number) => { const x = m.get(k); if (typeof x !== "string" || !x) throw new Error(); return x; };
    const int = (k: number) => { const x = m.get(k); if (typeof x !== "number") throw new Error(); return x; };
    const org = m.get(2);
    if (!(org instanceof Uint8Array) || org.length !== 8) return { status: "invalid" };
    const title = m.get(7);
    const claims: OfflineClaims = {
      identifier: str(1), orgShortId: hex(org), orgName: str(3), category: str(4),
      issueDate: new Date(int(5) * DAY).toISOString().slice(0, 10),
      issuedAt: new Date(int(6) * 1000).toISOString(),
      ...(typeof title === "string" && title ? { title } : {}),
    };
    if (entry.compromisedAt) return { status: "compromised_key", claims, kid };
    const revoked = (store.revoked ?? []).includes(await sha256Hex(claims.identifier));
    return { status: revoked ? "revoked" : "valid", claims, kid, revocationsAsOf: store.revocationsAsOf ?? null };
  } catch {
    return { status: "invalid" };
  }
}
