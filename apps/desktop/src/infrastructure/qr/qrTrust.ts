/**
 * Chaves públicas e lista de revogados dos QR de autenticidade, guardadas no aparelho para
 * verificar sem rede (packages/qr-verify). Actualizadas sempre que há rede: no arranque e antes
 * de cada verificação.
 */
import type { PublicKeyEntry } from "@verano/qr-verify";
import { api } from "../di/container";

const KEY = "docid.qr.trust";

export interface TrustStore {
  keys: PublicKeyEntry[];
  revoked: string[];
  revocationsAsOf: string | null;
  fetchedAt: string;
}

export function loadTrust(): TrustStore | null {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as TrustStore) : null;
  } catch { return null; }
}

/** Vai buscar as chaves e os revogados. Sem rede, devolve o que estiver guardado. */
export async function refreshTrust(): Promise<TrustStore | null> {
  try {
    const [keys, rev] = await Promise.all([
      api.get<{ data: PublicKeyEntry[] }>("/public/keys"),
      api.get<{ data: { generatedAt: string; revoked: string[] } }>("/public/revocations"),
    ]);
    const store: TrustStore = {
      keys: keys.data, revoked: rev.data.revoked, revocationsAsOf: rev.data.generatedAt, fetchedAt: new Date().toISOString(),
    };
    localStorage.setItem(KEY, JSON.stringify(store));
    return store;
  } catch {
    return loadTrust();
  }
}
