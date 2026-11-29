/**
 * Base45 (RFC 9285): o alfabeto que o modo alfanumérico do QR guarda com mais eficiência.
 * Usado no QR de autenticidade, como no certificado digital da UE.
 */
const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:";
const INDEX = new Map([...ALPHABET].map((c, i) => [c, i]));

export function encodeBase45(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 2) {
    if (i + 1 < bytes.length) {
      let n = bytes[i] * 256 + bytes[i + 1];
      const c = n % 45; n = (n - c) / 45;
      const d = n % 45; const e = (n - d) / 45;
      out += ALPHABET[c] + ALPHABET[d] + ALPHABET[e];
    } else {
      const n = bytes[i];
      out += ALPHABET[n % 45] + ALPHABET[Math.floor(n / 45)];
    }
  }
  return out;
}

export function decodeBase45(text: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < text.length; i += 3) {
    const chunk = text.slice(i, i + 3);
    const v = [...chunk].map((ch) => {
      const x = INDEX.get(ch);
      if (x === undefined) throw new Error(`base45: carácter inválido "${ch}"`);
      return x;
    });
    if (v.length === 3) {
      const n = v[0] + v[1] * 45 + v[2] * 2025;
      if (n > 0xffff) throw new Error("base45: valor fora do intervalo");
      out.push(n >> 8, n & 0xff);
    } else if (v.length === 2) {
      const n = v[0] + v[1] * 45;
      if (n > 0xff) throw new Error("base45: valor fora do intervalo");
      out.push(n);
    } else {
      throw new Error("base45: comprimento inválido");
    }
  }
  return Uint8Array.from(out);
}
