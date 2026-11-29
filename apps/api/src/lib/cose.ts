/**
 * COSE_Sign1 (RFC 9052) com ES256 (ECDSA P-256 + SHA-256), como no certificado digital da UE.
 *
 *   COSE_Sign1 = tag 18 [ protected: bstr(map), unprotected: map, payload: bstr, signature: bstr ]
 *   assina-se  Sig_structure = ["Signature1", protected, external_aad = h'', payload]
 *
 * A assinatura é r||s (64 bytes), como manda o COSE, e não DER.
 */
import { createPrivateKey, createPublicKey, sign, verify, type KeyObject } from "node:crypto";
import { decodeCbor, encodeCbor, Tagged, type CborValue } from "./cbor";

export const COSE_SIGN1_TAG = 18;
const HDR_ALG = 1, HDR_KID = 4, ALG_ES256 = -7;

function sigStructure(protectedBytes: Uint8Array, payload: Uint8Array): Uint8Array {
  return encodeCbor(["Signature1", protectedBytes, new Uint8Array(0), payload]);
}

export function signSign1(payload: Uint8Array, kid: Uint8Array, privateKey: KeyObject): Uint8Array {
  const protectedBytes = encodeCbor(new Map<CborValue, CborValue>([[HDR_ALG, ALG_ES256], [HDR_KID, kid]]));
  const signature = sign("sha256", sigStructure(protectedBytes, payload), { key: privateKey, dsaEncoding: "ieee-p1363" });
  return encodeCbor(new Tagged(COSE_SIGN1_TAG, [protectedBytes, new Map(), payload, new Uint8Array(signature)]));
}

export interface Sign1Parts {
  alg: number | null;
  kid: Uint8Array | null;
  payload: Uint8Array;
  protectedBytes: Uint8Array;
  signature: Uint8Array;
}

/** Lê a estrutura sem verificar a assinatura (para saber o kid e escolher a chave). */
export function parseSign1(bytes: Uint8Array): Sign1Parts {
  let v = decodeCbor(bytes);
  if (v instanceof Tagged) {
    if (v.tag !== COSE_SIGN1_TAG) throw new Error("COSE: tag inesperada");
    v = v.value;
  }
  if (!Array.isArray(v) || v.length !== 4) throw new Error("COSE: não é um COSE_Sign1");
  const [p, u, payload, signature] = v;
  if (!(p instanceof Uint8Array) || !(payload instanceof Uint8Array) || !(signature instanceof Uint8Array)) {
    throw new Error("COSE: campos com o tipo errado");
  }
  const prot = p.length ? decodeCbor(p) : new Map();
  if (!(prot instanceof Map)) throw new Error("COSE: cabeçalho protegido inválido");
  const unprot = u instanceof Map ? u : new Map();
  // O kid pode vir no cabeçalho protegido (o nosso) ou no não protegido (alguns QR da UE).
  const kid = (prot.get(HDR_KID) ?? unprot.get(HDR_KID) ?? null) as Uint8Array | null;
  const alg = (prot.get(HDR_ALG) ?? null) as number | null;
  return { alg, kid: kid instanceof Uint8Array ? kid : null, payload, protectedBytes: p, signature };
}

/** Verifica a assinatura ES256. Devolve false (nunca lança) para assinaturas que não batem. */
export function verifySign1(parts: Sign1Parts, publicKey: KeyObject): boolean {
  if (parts.alg !== ALG_ES256 || parts.signature.length !== 64) return false;
  try {
    return verify("sha256", sigStructure(parts.protectedBytes, parts.payload),
      { key: publicKey, dsaEncoding: "ieee-p1363" }, parts.signature);
  } catch {
    return false;
  }
}

export { createPrivateKey, createPublicKey };
