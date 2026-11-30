/**
 * Verificação sem rede no telemóvel (semana 6): as chaves públicas e a lista de revogados ficam
 * guardadas no aparelho (localStorage) e a assinatura confere-se aqui, com o mesmo código do
 * desktop (packages/qr-verify, WebCrypto). Actualizadas sempre que a página abre com rede.
 */
import { revocationsStale, verifyOffline, type OfflineResult, type PublicKeyEntry } from "@verano/qr-verify";

const API = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, "") || "https://didall.milvendas.ao";
const KEY = "docid.v.trust";

export interface Trust { keys: PublicKeyEntry[]; revoked: string[]; revocationsAsOf: string | null; fetchedAt: string }

export function loadTrust(): Trust | null {
  try { const raw = localStorage.getItem(KEY); return raw ? JSON.parse(raw) as Trust : null; } catch { return null; }
}

/** Vai buscar as chaves e os revogados; sem rede, fica o que estava guardado. */
export async function refreshTrust(): Promise<Trust | null> {
  try {
    const [k, r] = await Promise.all([fetch(`${API}/public/keys`), fetch(`${API}/public/revocations`)]);
    if (!k.ok || !r.ok) throw new Error();
    const keys = (await k.json()).data as PublicKeyEntry[];
    const rev = (await r.json()).data as { generatedAt: string; revoked: string[] };
    const t: Trust = { keys, revoked: rev.revoked, revocationsAsOf: rev.generatedAt, fetchedAt: new Date().toISOString() };
    localStorage.setItem(KEY, JSON.stringify(t));
    return t;
  } catch {
    return loadTrust();
  }
}

export interface LocalVerification { result: OfflineResult; stale: boolean; hasTrust: boolean }

export async function verifyLocal(qr: string): Promise<LocalVerification> {
  const t = loadTrust();
  const result = await verifyOffline(qr, { keys: t?.keys ?? [], revoked: t?.revoked ?? [], revocationsAsOf: t?.revocationsAsOf ?? null });
  return { result, stale: revocationsStale(t?.revocationsAsOf), hasTrust: !!t };
}
