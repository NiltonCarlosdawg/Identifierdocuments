/**
 * CBOR (RFC 8949), só o necessário para o QR de autenticidade (COSE_Sign1): inteiros, textos,
 * bytes, listas, mapas, tags, true/false/null. A descodificação aceita também floats e
 * comprimentos indefinidos, para ler QR de terceiros (os vectores do certificado da UE).
 *
 * Mapas com chaves numéricas usam `Map` (a ordem de inserção é a ordem gravada). A codificação
 * é determinística: o mesmo valor dá sempre os mesmos bytes.
 */
export class Tagged {
  constructor(public readonly tag: number, public readonly value: CborValue) {}
}

export type CborValue =
  | number | bigint | string | boolean | null | undefined
  | Uint8Array | CborValue[] | Map<CborValue, CborValue> | Tagged
  | { [k: string]: CborValue };

function head(major: number, n: number | bigint, out: number[]) {
  const v = BigInt(n);
  if (v < 24n) out.push((major << 5) | Number(v));
  else if (v < 0x100n) out.push((major << 5) | 24, Number(v));
  else if (v < 0x10000n) out.push((major << 5) | 25, Number(v >> 8n), Number(v & 0xffn));
  else if (v < 0x100000000n) {
    out.push((major << 5) | 26);
    for (let s = 24n; s >= 0n; s -= 8n) out.push(Number((v >> s) & 0xffn));
  } else {
    out.push((major << 5) | 27);
    for (let s = 56n; s >= 0n; s -= 8n) out.push(Number((v >> s) & 0xffn));
  }
}

function enc(v: CborValue, out: number[]): void {
  if (v === null || v === undefined) { out.push(0xf6); return; }
  if (v === false) { out.push(0xf4); return; }
  if (v === true) { out.push(0xf5); return; }
  if (typeof v === "number" || typeof v === "bigint") {
    if (typeof v === "number" && !Number.isSafeInteger(v)) throw new Error("cbor: só inteiros");
    const b = BigInt(v);
    if (b >= 0n) head(0, b, out); else head(1, -1n - b, out);
    return;
  }
  if (typeof v === "string") {
    const bytes = new TextEncoder().encode(v);
    head(3, bytes.length, out); for (const x of bytes) out.push(x);
    return;
  }
  if (v instanceof Uint8Array) {
    head(2, v.length, out); for (const x of v) out.push(x);
    return;
  }
  if (Array.isArray(v)) {
    head(4, v.length, out); for (const x of v) enc(x, out);
    return;
  }
  if (v instanceof Map) {
    head(5, v.size, out);
    for (const [k, x] of v) { enc(k, out); enc(x, out); }
    return;
  }
  if (v instanceof Tagged) {
    head(6, v.tag, out); enc(v.value, out);
    return;
  }
  const entries = Object.entries(v);
  head(5, entries.length, out);
  for (const [k, x] of entries) { enc(k, out); enc(x, out); }
}

export function encodeCbor(v: CborValue): Uint8Array {
  const out: number[] = [];
  enc(v, out);
  return Uint8Array.from(out);
}

function f16(h: number): number {
  const exp = (h >> 10) & 0x1f, mant = h & 0x3ff, sign = h & 0x8000 ? -1 : 1;
  if (exp === 0) return sign * 2 ** -14 * (mant / 1024);
  if (exp === 31) return mant ? NaN : sign * Infinity;
  return sign * 2 ** (exp - 15) * (1 + mant / 1024);
}

const BREAK = Symbol("break");

/** Descodifica um item CBOR. Mapas viram `Map`; inteiros acima de 2^53 viram `bigint`. */
export function decodeCbor(bytes: Uint8Array): CborValue {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 0;
  const need = (n: number) => { if (pos + n > bytes.length) throw new Error("cbor: dados truncados"); };
  const arg = (info: number): number | bigint | null => {
    if (info < 24) return info;
    if (info === 24) { need(1); return bytes[pos++]; }
    if (info === 25) { need(2); const v = view.getUint16(pos); pos += 2; return v; }
    if (info === 26) { need(4); const v = view.getUint32(pos); pos += 4; return v; }
    if (info === 27) {
      need(8); const v = view.getBigUint64(pos); pos += 8;
      return v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v;
    }
    if (info === 31) return null; // comprimento indefinido
    throw new Error("cbor: informação adicional inválida");
  };
  const item = (): CborValue | typeof BREAK => {
    need(1);
    const ib = bytes[pos++], major = ib >> 5, info = ib & 0x1f;
    if (major === 7) {
      if (info === 20) return false;
      if (info === 21) return true;
      if (info === 22) return null;
      if (info === 23) return undefined;
      if (info === 25) { need(2); const v = f16(view.getUint16(pos)); pos += 2; return v; }
      if (info === 26) { need(4); const v = view.getFloat32(pos); pos += 4; return v; }
      if (info === 27) { need(8); const v = view.getFloat64(pos); pos += 8; return v; }
      if (info === 31) return BREAK;
      throw new Error("cbor: valor simples não suportado");
    }
    const n = arg(info);
    switch (major) {
      case 0: return n as number | bigint;
      case 1: return typeof n === "bigint" ? -1n - n : -1 - (n as number);
      case 2: case 3: {
        let data: Uint8Array;
        if (n === null) { // pedaços de comprimento definido até ao BREAK
          const parts: Uint8Array[] = [];
          for (;;) { const p = item(); if (p === BREAK) break; parts.push(typeof p === "string" ? new TextEncoder().encode(p) : p as Uint8Array); }
          data = Uint8Array.from(parts.flatMap((p) => [...p]));
        } else {
          need(Number(n)); data = bytes.slice(pos, pos + Number(n)); pos += Number(n);
        }
        return major === 2 ? data : new TextDecoder("utf-8", { fatal: true }).decode(data);
      }
      case 4: {
        const list: CborValue[] = [];
        if (n === null) { for (;;) { const x = item(); if (x === BREAK) break; list.push(x); } }
        else for (let i = 0; i < Number(n); i++) { const x = item(); if (x === BREAK) throw new Error("cbor: BREAK inesperado"); list.push(x); }
        return list;
      }
      case 5: {
        const map = new Map<CborValue, CborValue>();
        for (let i = 0; n === null || i < Number(n); i++) {
          const k = item(); if (k === BREAK) { if (n === null) break; throw new Error("cbor: BREAK inesperado"); }
          const x = item(); if (x === BREAK) throw new Error("cbor: BREAK inesperado");
          map.set(k, x);
        }
        return map;
      }
      case 6: {
        const x = item(); if (x === BREAK) throw new Error("cbor: BREAK inesperado");
        return new Tagged(Number(n), x);
      }
    }
    throw new Error("cbor: tipo desconhecido");
  };
  const v = item();
  if (v === BREAK) throw new Error("cbor: BREAK inesperado");
  if (pos !== bytes.length) throw new Error("cbor: bytes a mais no fim");
  return v;
}
